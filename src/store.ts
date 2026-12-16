/** 등록한 서버 목록 + 런처 설정 (settings.json 한 파일) */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";

export type JavaChoice = { mode: "auto" } | { mode: "path"; path: string };

export interface ServerConfig {
  id: string;
  name: string;
  dir: string;
  memoryMb: number;
  java: JavaChoice;
  /** auto = 런처가 java를 직접 실행 / script = 폴더의 시작 파일(.bat) 그대로 실행 */
  launch: "auto" | "script";
  script?: string;
  /** 추가 Java 옵션 (자동 실행일 때만) */
  jvmArgs: string;
  /** 켜기 전 월드 백업: 최근 몇 개를 남길지 */
  backupKeep: number;
  /** 백업을 둘 폴더 (없으면 서버 폴더\backups) */
  backupDir?: string;
}

export const BACKUP_KEEP_DEFAULT = 5;
export const BACKUP_KEEP_MAX = 20;

export interface AppSettings {
  /** auto = 컴퓨터 언어를 따름 */
  language: "auto" | "ko" | "en";
  servers: ServerConfig[];
  selected?: string;
  /** 런처 업데이트로 잠깐 껐던 서버 → 다시 켜지면 시작 */
  resumeServer?: string;
}

export function defaultMemoryMb(totalMb = Math.floor(os.totalmem() / 1024 / 1024)) {
  return Math.max(2048, Math.min(8192, Math.floor(totalMb / 2 / 512) * 512));
}

export function newServer(dir: string, name?: string): ServerConfig {
  return {
    id: crypto.randomUUID(),
    name: (name ?? path.basename(path.resolve(dir))) || "Server",
    dir: path.resolve(dir),
    memoryMb: defaultMemoryMb(),
    java: { mode: "auto" },
    launch: "auto",
    jvmArgs: "",
    backupKeep: BACKUP_KEEP_DEFAULT,
  };
}

function clean(s: any): ServerConfig | null {
  if (!s || typeof s.id !== "string" || typeof s.dir !== "string") return null;
  const mem = Number(s.memoryMb);
  const keep = Math.round(Number(s.backupKeep));
  return {
    id: s.id,
    name: typeof s.name === "string" && s.name.trim() ? s.name.trim().slice(0, 64) : path.basename(s.dir),
    dir: s.dir,
    memoryMb: Number.isFinite(mem) && mem >= 512 ? Math.round(mem) : defaultMemoryMb(),
    java: s.java?.mode === "path" && typeof s.java.path === "string" ? { mode: "path", path: s.java.path } : { mode: "auto" },
    launch: s.launch === "script" ? "script" : "auto",
    script: typeof s.script === "string" ? s.script : undefined,
    jvmArgs: typeof s.jvmArgs === "string" ? s.jvmArgs : "",
    backupKeep: Number.isFinite(keep) && keep >= 1 ? Math.min(BACKUP_KEEP_MAX, keep) : BACKUP_KEEP_DEFAULT,
    backupDir: typeof s.backupDir === "string" && s.backupDir.trim() ? s.backupDir : undefined,
  };
}

export class Store {
  data: AppSettings;
  constructor(private file: string) {
    this.data = this.load();
  }

  private load(): AppSettings {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return {
        language: ["ko", "en"].includes(raw.language) ? raw.language : "auto",
        servers: (Array.isArray(raw.servers) ? raw.servers : []).map(clean).filter(Boolean) as ServerConfig[],
        selected: typeof raw.selected === "string" ? raw.selected : undefined,
        resumeServer: typeof raw.resumeServer === "string" ? raw.resumeServer : undefined,
      };
    } catch {
      return { language: "auto", servers: [] };
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  get(id: string | undefined) {
    return this.data.servers.find((s) => s.id === id);
  }

  /** 같은 폴더는 한 번만 등록 */
  add(dir: string): { server: ServerConfig; existed: boolean } {
    const abs = path.resolve(dir);
    const same = this.data.servers.find((s) => path.resolve(s.dir).toLowerCase() === abs.toLowerCase());
    if (same) return { server: same, existed: true };
    const server = newServer(abs);
    this.data.servers.push(server);
    this.save();
    return { server, existed: false };
  }

  update(id: string, patch: Partial<ServerConfig>): ServerConfig {
    const i = this.data.servers.findIndex((s) => s.id === id);
    if (i < 0) throw new Error("no server");
    const next = clean({ ...this.data.servers[i], ...patch, id, dir: this.data.servers[i].dir });
    if (!next) throw new Error("bad server");
    this.data.servers[i] = next;
    this.save();
    return next;
  }

  /** 목록에서만 뺌 (폴더·월드는 그대로) */
  remove(id: string) {
    this.data.servers = this.data.servers.filter((s) => s.id !== id);
    if (this.data.selected === id) this.data.selected = this.data.servers[0]?.id;
    this.save();
  }

  set(patch: Partial<Omit<AppSettings, "servers">>) {
    this.data = { ...this.data, ...patch };
    this.save();
  }
}
