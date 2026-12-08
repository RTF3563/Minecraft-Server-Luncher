/** 서버 폴더 안 파일들: server.properties · eula.txt · 월드 백업 */
import * as fs from "fs";
import * as path from "path";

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

export const backupsDir = (dir: string) => path.join(dir, "backups");

export type CopyProgress = (done: number, total: number) => void;

async function countFiles(dir: string): Promise<number> {
  let n = 0;
  for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
    n += e.isDirectory() ? await countFiles(path.join(dir, e.name)) : 1;
  }
  return n;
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

/** 월드를 backups/<시각>/ 로 복사, 최근 keep개만 남김. 월드가 없으면 null */
export async function backupWorlds(dir: string, keep = 5, onProgress?: CopyProgress): Promise<string | null> {
  const worlds = [];
  for (const w of worldFolders(dir)) {
    try {
      if ((await fs.promises.readdir(w)).length > 0) worlds.push(w);
    } catch {}
  }
  if (worlds.length === 0) return null;
  let total = 0;
  for (const w of worlds) total += await countFiles(w);
  let done = 0;
  const tick = () => {
    done++;
    if (done % 50 === 0 || done === total) onProgress?.(done, total);
  };
  onProgress?.(0, total);
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const target = path.join(backupsDir(dir), stamp);
  const tmp = target + ".part";
  try {
    for (const w of worlds) await copyTree(w, path.join(tmp, path.basename(w)), tick);
    await fs.promises.rename(tmp, target);
  } catch (e) {
    await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  await pruneBackups(dir, keep);
  return target;
}

export async function listBackups(dir: string): Promise<string[]> {
  try {
    const all = await fs.promises.readdir(backupsDir(dir), { withFileTypes: true });
    return all.filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}-/.test(e.name) && !e.name.endsWith(".part")).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

async function pruneBackups(dir: string, keep: number) {
  const all = await listBackups(dir);
  for (const old of all.slice(0, Math.max(0, all.length - keep))) {
    await fs.promises.rm(path.join(backupsDir(dir), old), { recursive: true, force: true });
  }
}
