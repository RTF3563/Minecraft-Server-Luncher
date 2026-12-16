/** 서버 폴더 안 파일들: server.properties · eula.txt · 월드 백업 */
import * as fs from "fs";
import * as path from "path";
import { AppError } from "./errors";
import { driveOf } from "./diagnose";

export function readProperties(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line || line.startsWith("#")) continue;
      const i = line.indexOf("=");
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  } catch {}
  return out;
}

export function serverPort(dir: string): number | undefined {
  const p = Number(readProperties(path.join(dir, "server.properties"))["server-port"]);
  return Number.isInteger(p) && p > 0 ? p : undefined;
}

/** 월드 폴더들: level-name(기본 world) + 플러그인 서버의 _nether / _the_end */
export function worldFolders(dir: string): string[] {
  const name = readProperties(path.join(dir, "server.properties"))["level-name"] || "world";
  return [name, `${name}_nether`, `${name}_the_end`].map((n) => path.join(dir, n));
}

export function eulaAccepted(dir: string): boolean {
  try {
    return /^\s*eula\s*=\s*true\s*$/im.test(fs.readFileSync(path.join(dir, "eula.txt"), "utf8"));
  } catch {
    return false;
  }
}

export function acceptEula(dir: string) {
  fs.writeFileSync(
    path.join(dir, "eula.txt"),
    `#By changing the setting below to TRUE you are indicating your agreement to our EULA (https://aka.ms/MinecraftEULA).\n#Accepted in Furnace ${new Date().toISOString()}\neula=true\n`,
  );
}

/** 서버의 백업 폴더 (설정에서 고른 곳, 없으면 서버 폴더\backups) */
export const backupsDir = (dir: string, custom?: string) => (custom ? path.resolve(custom) : path.join(dir, "backups"));

export type CopyProgress = (done: number, total: number) => void;

const STAMP_RE = /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/;

/** 12.3GB / 456MB */
export function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)}GB`;
  return `${Math.max(1, Math.round(n / 1024 ** 2))}MB`;
}

async function measure(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const sub = await measure(p);
      files += sub.files;
      bytes += sub.bytes;
    } else if (e.isFile()) {
      files++;
      bytes += await fs.promises.stat(p).then((st) => st.size, () => 0);
    }
  }
  return { files, bytes };
}

/** 그 폴더가 있는 드라이브의 남은 공간 (알 수 없으면 undefined) */
export async function freeBytes(dir: string): Promise<number | undefined> {
  let p = path.resolve(dir);
  while (!fs.existsSync(p)) {
    const up = path.dirname(p);
    if (up === p) return undefined;
    p = up;
  }
  try {
    const st = await fs.promises.statfs(p);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return undefined;
  }
}

async function copyTree(src: string, dest: string, tick: () => void) {
  await fs.promises.mkdir(dest, { recursive: true });
  for (const e of await fs.promises.readdir(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) await copyTree(s, d, tick);
    else if (e.isFile()) {
      // session.lock은 서버가 켜져 있을 때 잠겨 있음 (켜기 전 백업이라 보통 문제없지만 실패해도 건너뜀)
      await fs.promises.copyFile(s, d).catch((err) => {
        if (e.name !== "session.lock") throw err;
      });
      tick();
    }
  }
}

/** 복사 직후 Windows Defender·검색 색인이 잠깐 잡고 있으면 이름 바꾸기가 실패함 → 잠깐 기다렸다 다시 */
async function renameRetry(from: string, to: string, tries = 8) {
  for (let i = 0; ; i++) {
    try {
      return await fs.promises.rename(from, to);
    } catch (e: any) {
      if (i >= tries - 1 || !["EPERM", "EBUSY", "EACCES"].includes(e?.code)) throw e;
      await new Promise((r) => setTimeout(r, 250 * (i + 1)));
    }
  }
}

const isInside = (child: string, parent: string) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

export interface BackupOptions {
  /** 최근 몇 개를 남길지 (기본 5) */
  keep?: number;
  /** 백업을 둘 폴더 (기본 서버 폴더\backups) */
  root?: string;
  onProgress?: CopyProgress;
  /** 공간이 모자라 오래된 백업을 지웠을 때 (지운 백업 이름, 오래된 것부터) */
  onPruned?: (names: string[]) => void;
  /** 테스트용: 남은 공간 재기 */
  freeSpace?: (dir: string) => Promise<number | undefined>;
}

/** 월드를 <백업 폴더>/<시각>/ 로 복사, 최근 keep개만 남김. 월드가 없으면 null */
export async function backupWorlds(dir: string, opts: BackupOptions = {}): Promise<string | null> {
  const keep = Math.max(1, Math.floor(opts.keep ?? 5));
  const root = opts.root ? path.resolve(opts.root) : backupsDir(dir);
  const onProgress = opts.onProgress;
  const worlds = [];
  for (const w of worldFolders(dir)) {
    try {
      if ((await fs.promises.readdir(w)).length > 0) worlds.push(w);
    } catch {}
  }
  if (worlds.length === 0) return null;
  if (worlds.some((w) => isInside(root, w))) throw new AppError("n.backupInsideWorld", { path: root });

  let total = 0;
  let bytes = 0;
  for (const w of worlds) {
    const m = await measure(w);
    total += m.files;
    bytes += m.bytes;
  }

  // 남은 공간 확인: 모자라면 가장 오래된 백업부터 필요한 만큼만 지우고 새로 저장
  await fs.promises.mkdir(root, { recursive: true });
  await removeLeftovers(root);
  const measureFree = opts.freeSpace ?? freeBytes;
  const need = bytes + Math.max(64 * 1024 ** 2, Math.round(bytes * 0.02));
  let free = await measureFree(root);
  if (free !== undefined && free < need) {
    const noSpace = (f: number) => {
      const drive = driveOf(root);
      return new AppError(
        "n.backupNoSpace",
        { need: fmtBytes(need), free: fmtBytes(f), drive },
        { key: "c.backupSpace", vars: { drive, world: fmtBytes(bytes) } },
      );
    };
    // 몇 개를 지우면 되는지 먼저 계산 → 다 지워도 모자라면 하나도 지우지 않음
    const plan: string[] = [];
    let freed = 0;
    for (const name of await listBackups(root)) {
      if (free + freed >= need) break;
      plan.push(name);
      freed += (await measure(path.join(root, name)).catch(() => ({ bytes: 0 }))).bytes;
    }
    if (free + freed < need) throw noSpace(free);
    for (const name of plan) await fs.promises.rm(path.join(root, name), { recursive: true, force: true });
    if (plan.length) opts.onPruned?.(plan);
    free = await measureFree(root);
    if (free !== undefined && free < need) throw noSpace(free);
  }

  let done = 0;
  const tick = () => {
    done++;
    if (done % 50 === 0 || done === total) onProgress?.(done, total);
  };
  onProgress?.(0, total);
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const target = path.join(root, stamp);
  const tmp = target + ".part";
  try {
    for (const w of worlds) await copyTree(w, path.join(tmp, path.basename(w)), tick);
    await renameRetry(tmp, target);
  } catch (e) {
    await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  await pruneBackups(root, keep);
  return target;
}

/** 백업 폴더 안의 백업들 (오래된 것부터) */
export async function listBackups(root: string): Promise<string[]> {
  try {
    const all = await fs.promises.readdir(root, { withFileTypes: true });
    return all.filter((e) => e.isDirectory() && STAMP_RE.test(e.name)).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

/** 예전에 실패하다 남은 <시각>.part 폴더 (공간만 차지함) */
async function removeLeftovers(root: string) {
  try {
    for (const e of await fs.promises.readdir(root, { withFileTypes: true })) {
      if (e.isDirectory() && e.name.endsWith(".part") && STAMP_RE.test(e.name.slice(0, -5))) {
        await fs.promises.rm(path.join(root, e.name), { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch {}
}

async function pruneBackups(root: string, keep: number) {
  const all = await listBackups(root);
  for (const old of all.slice(0, Math.max(0, all.length - keep))) {
    await fs.promises.rm(path.join(root, old), { recursive: true, force: true });
  }
}
