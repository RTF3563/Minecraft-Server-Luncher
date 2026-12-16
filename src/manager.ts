/**
 * 서버 프로세스 관리 (Electron과 분리 → 자동 테스트 가능)
 * MMCraft Server의 manager.ts를 본뜸: 팩 업데이트·공지·킥은 빼고 시작 / 정지 / 명령 / 크래시 재시작만
 * - 크래시·알 수 없는 종료 → 5초 뒤 재시작, 10분 안에 3번이면 멈추고 알림
 * - 정지 버튼 · stop 명령 · 게임 안 /stop → 재시작 안 함
 */
import { EventEmitter } from "events";
import { ChildProcess, spawn as nodeSpawn, SpawnOptions } from "child_process";
import { AppError, Cause } from "./errors";
import { diagnoseLog, explainError, explainSpawn, rawMessage } from "./diagnose";
import { Command } from "./launch";

export type Phase = "stopped" | "preparing" | "starting" | "running" | "stopping" | "restarting";
export type Level = "info" | "warn" | "error" | "success";

/** 화면에서 번역할 알림 (key는 renderer/i18n.js의 "n." 항목) */
export interface Notice {
  level: Level;
  key: string;
  vars?: Record<string, string | number>;
  /** 원인·해결 안내 (key는 renderer/i18n.js의 "c." 항목) */
  hint?: Cause;
}

export interface LaunchSpec extends Command {
  serverId: string;
  notices?: Notice[];
  /** 크래시 원인 안내에 씀 (포트가 이미 쓰이는 중 등) */
  port?: number;
}

export type ProgressFn = (label: string, done: number, total: number) => void;

export interface ManagerDeps {
  /**
   * Java 확인·받기, 켜기 전 월드 백업(직접 시작할 때만), 실행 명령 만들기
   * auto = 크래시 뒤 자동 재시작 (백업 안 함: 멀쩡한 백업이 밀려나지 않게)
   */
  prepare(serverId: string, progress: ProgressFn, auto: boolean, notify: (n: Notice) => void): Promise<LaunchSpec>;
  spawn?: (command: string, args: string[], opts: SpawnOptions) => ChildProcess;
  /** 하위 프로세스까지 강제 종료 (기본: Windows taskkill /T /F) */
  killTree?: (child: ChildProcess) => void;
}

export interface Timings {
  stopTimeoutMs: number;
  /** 시작 파일 실행일 때 (시작 파일 안 재시작 반복에 걸리면 강제 종료) */
  scriptStopTimeoutMs: number;
  restartDelayMs: number;
  /** crashWindowMs 안에 maxCrashes번 비정상 종료하면 자동 재시작 멈춤 */
  crashWindowMs: number;
  maxCrashes: number;
  /** 자동 재시작에서 준비가 실패했을 때 다시 시도 */
  retryDelayMs: number;
  maxRetries: number;
}

export const DEFAULT_TIMINGS: Timings = {
  stopTimeoutMs: 120_000,
  scriptStopTimeoutMs: 60_000,
  restartDelayMs: 5_000,
  crashWindowMs: 10 * 60_000,
  maxCrashes: 3,
  retryDelayMs: 30_000,
  maxRetries: 3,
};

export interface Snapshot {
  phase: Phase;
  /** 켜져 있거나 마지막으로 켰던 서버 */
  serverId?: string;
  players: string[];
  startedAt?: number;
  /** 연속 크래시로 자동 재시작을 멈춤 */
  halted: boolean;
  pid?: number;
}

// 로그 앞부분: "[12:00:00] [Server thread/INFO]: " 또는 "... (Minecraft) " — 채팅("<이름> ...")은 걸리지 않게 바로 뒤를 봄
const DONE_RE = /Done \([\d.,]+s\)!/;
const JOIN_RE = /(?:\]:|\))\s([A-Za-z0-9_.]{1,16}) joined the game\s*$/;
const LEFT_RE = /(?:\]:|\))\s([A-Za-z0-9_.]{1,16}) left the game\s*$/;
/** /stop 명령 (콘솔: "Stopping the server", 게임 안 관리자: "[Steve: Stopping the server]") */
const STOP_CMD_RE = /(?:\]:|\))\s(\[[A-Za-z0-9_.]{1,16}: )?Stopping the server\]?\s*$/;
/** 시작 파일 끝의 pause ("계속하려면 아무 키나 누르십시오 . . .") → 키를 보내 시작 파일을 끝냄 */
const PAUSE_RE = /(Press any key to continue|아무 키나 누르십시오)/i;

/** 바이트 줄 → 글자 (UTF-8이 아니면 한국어 Windows 기본(CP949)으로) */
const utf8 = new TextDecoder("utf-8", { fatal: true });
let cp949: TextDecoder | null = null;
export function decodeLine(bytes: Buffer): string {
  try {
    return utf8.decode(bytes);
  } catch {
    try {
      cp949 ??= new TextDecoder("euc-kr");
      return cp949.decode(bytes);
    } catch {
      return bytes.toString("latin1");
    }
  }
}

function defaultKillTree(child: ChildProcess) {
  if (process.platform === "win32" && child.pid) {
    nodeSpawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => child.kill());
  } else {
    child.kill("SIGKILL");
  }
}

export declare interface ServerManager {
  on(e: "phase", fn: (s: Snapshot) => void): this;
  on(e: "line", fn: (line: string) => void): this;
  on(e: "players", fn: (players: string[]) => void): this;
  on(e: "notice", fn: (n: Notice) => void): this;
  on(e: "progress", fn: (p: { label: string; done: number; total: number }) => void): this;
}

export class ServerManager extends EventEmitter {
  private child: ChildProcess | null = null;
  private phase: Phase = "stopped";
  private serverId?: string;
  private players = new Set<string>();
  private spec?: LaunchSpec;
  private startedAt?: number;
  private halted = false;
  private crashTimes: number[] = [];
  private retries = 0;
  /** 크래시 원인을 찾으려고 남겨 두는 마지막 로그 */
  private recent: string[] = [];
  /** 운영자가 켜 두길 원함 (정지 버튼·stop 명령이면 false) */
  private wanted = false;
  /** 지금 종료는 우리가(정지) 시킨 것 */
  private expectingExit = false;
  /** 서버 안에서 /stop이 실행됨 → 운영자 정지로 봄 */
  private stopCommandSeen = false;
  private exitWaiters: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly t: Timings;
  private readonly spawnFn: NonNullable<ManagerDeps["spawn"]>;
  private readonly killTree: NonNullable<ManagerDeps["killTree"]>;

  constructor(private deps: ManagerDeps, timings: Partial<Timings> = {}) {
    super();
    this.t = { ...DEFAULT_TIMINGS, ...timings };
    this.spawnFn = deps.spawn ?? nodeSpawn;
    this.killTree = deps.killTree ?? defaultKillTree;
  }

  snapshot(): Snapshot {
    return {
      phase: this.phase,
      serverId: this.serverId,
      players: [...this.players].sort((a, b) => a.localeCompare(b)),
      startedAt: this.phase === "running" ? this.startedAt : undefined,
      halted: this.halted,
      pid: this.child?.pid,
    };
  }

  get isRunning() { return this.child !== null; }
  /** 꺼져 있지 않음 (준비·재시작 대기 포함) */
  get active() { return this.phase !== "stopped"; }
  get activeServer() { return this.active ? this.serverId : undefined; }

  private setPhase(p: Phase) {
    this.phase = p;
    this.emit("phase", this.snapshot());
  }
  private notice(level: Level, key: string, vars?: Record<string, string | number>, hint?: Cause) {
    this.emit("notice", hint ? { level, key, vars, hint } : { level, key, vars });
  }
  private progress: ProgressFn = (label, done, total) => this.emit("progress", { label, done, total });

  /** 시작 버튼 (한 번에 한 서버만) */
  async start(serverId: string) {
    if (this.phase !== "stopped") return false;
    this.serverId = serverId;
    this.wanted = true;
    this.halted = false;
    this.crashTimes = [];
    this.retries = 0;
    await this.launch(false);
    return true;
  }

  /** 정지 버튼 (재시작 안 함) */
  async stop() {
    this.wanted = false;
    this.clearTimer();
    if (this.phase === "restarting") return this.setPhase("stopped");
    if (!this.child) return;
    await this.stopProcess();
  }

  /** 재시작 버튼 */
  async restart() {
    const id = this.serverId;
    if (!id) return;
    this.clearTimer();
    if (this.child) {
      this.wanted = false;
      await this.stopProcess();
    }
    if (this.phase === "restarting") this.setPhase("stopped");
    if (this.phase === "stopped") await this.start(id);
  }

  /** 명령어 입력창 */
  command(text: string) {
    const cmd = text.trim().replace(/^\//, "");
    if (!cmd || !this.child?.stdin?.writable) return false;
    if (/^stop\s*$/i.test(cmd)) this.wanted = false; // 직접 stop = 정지 버튼과 같음
    this.child.stdin.write(cmd + "\n");
    return true;
  }

  /** 런처를 닫을 때 */
  async shutdown() {
    this.wanted = false;
    this.clearTimer();
    if (this.child) await this.stopProcess();
    else if (this.phase === "restarting") this.setPhase("stopped");
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async launch(auto: boolean) {
    this.setPhase("preparing");
    let spec: LaunchSpec;
    try {
      spec = await this.deps.prepare(this.serverId!, this.progress, auto, (n) => this.emit("notice", n));
    } catch (e: any) {
      this.progress("", 0, 0);
      if (e instanceof AppError) this.notice("error", e.key, e.vars, e.hint);
      else this.notice("error", "n.prepareFail", { msg: rawMessage(e) }, explainError(e));
      if (auto && this.wanted && this.retries < this.t.maxRetries) {
        this.retries++;
        this.notice("warn", "n.retry", { sec: Math.round(this.t.retryDelayMs / 1000), n: this.retries, max: this.t.maxRetries });
        this.setPhase("restarting");
        this.timer = setTimeout(() => {
          this.timer = null;
          if (this.wanted && this.phase === "restarting") this.launch(true);
        }, this.t.retryDelayMs);
      } else {
        if (auto) this.haltNow();
        this.wanted = false;
        this.setPhase("stopped");
      }
      return;
    }
    this.progress("", 0, 0);
    if (!this.wanted) return this.setPhase("stopped"); // 준비 중에 정지를 누름
    this.retries = 0;
    this.spec = spec;
    for (const n of spec.notices ?? []) this.emit("notice", n);
    this.spawnServer(spec);
  }

  private spawnServer(spec: LaunchSpec) {
    this.players.clear();
    this.emit("players", []);
    this.recent = [];
    this.expectingExit = false;
    this.stopCommandSeen = false;
    this.setPhase("starting");
    let child: ChildProcess;
    try {
      child = this.spawnFn(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: spec.verbatim,
      });
    } catch (e: any) {
      this.notice("error", "n.spawnFail", { msg: rawMessage(e) }, explainSpawn(e, spec.command));
      return this.onExit(-1);
    }
    this.child = child;
    const reader = () => {
      let rest = Buffer.alloc(0);
      return (buf: Buffer) => {
        rest = Buffer.concat([rest, buf]);
        let i: number;
        while ((i = rest.indexOf(10)) >= 0) {
          let line = rest.subarray(0, i);
          rest = rest.subarray(i + 1);
          if (line.length && line[line.length - 1] === 13) line = line.subarray(0, line.length - 1);
          this.onLine(decodeLine(line));
        }
        // pause는 줄바꿈 없이 기다림 → 남은 조각으로 확인
        if (spec.script && rest.length && rest.length < 300 && PAUSE_RE.test(decodeLine(rest))) {
          this.onLine(decodeLine(rest));
          rest = Buffer.alloc(0);
          if (child.stdin?.writable) child.stdin.write("\r\n");
        }
      };
    };
    child.stdout?.on("data", reader());
    child.stderr?.on("data", reader());
    child.stdin?.on("error", () => {});
    let exited = false;
    child.on("error", (e) => {
      if (exited) return;
      exited = true;
      this.notice("error", "n.spawnFail", { msg: rawMessage(e) }, explainSpawn(e, spec.command));
      this.onExit(-1);
    });
    child.on("exit", (code, signal) => {
      if (exited) return;
      exited = true;
      this.onExit(code ?? signal ?? null);
    });
  }

  private onLine(line: string) {
    this.emit("line", line);
    this.recent.push(line);
    if (this.recent.length > 600) this.recent.splice(0, this.recent.length - 400);
    if (this.phase === "starting" && DONE_RE.test(line)) {
      this.startedAt = Date.now();
      this.setPhase("running");
      this.notice("success", "n.started");
      return;
    }
    let m = JOIN_RE.exec(line);
    if (m) {
      this.players.add(m[1]);
      return this.emit("players", this.snapshot().players);
    }
    m = LEFT_RE.exec(line);
    if (m) {
      this.players.delete(m[1]);
      return this.emit("players", this.snapshot().players);
    }
    if (STOP_CMD_RE.test(line)) this.stopCommandSeen = true;
  }

  private onExit(code: number | string | null) {
    this.child = null;
    this.players.clear();
    this.emit("players", []);
    const waiters = this.exitWaiters;
    this.exitWaiters = [];
    const planned = this.expectingExit || this.stopCommandSeen || !this.wanted;
    if (this.stopCommandSeen && !this.expectingExit) this.wanted = false;
    this.expectingExit = false;
    if (waiters.length) {
      waiters.forEach((w) => w());
      return; // 정지 쪽에서 이어서 처리
    }
    if (planned) {
      this.wanted = false;
      this.notice("info", "n.stopped");
      return this.setPhase("stopped");
    }
    // 크래시 또는 알 수 없는 종료
    const now = Date.now();
    const hint = this.diagnose();
    this.crashTimes = [...this.crashTimes.filter((t) => now - t < this.t.crashWindowMs), now];
    if (this.crashTimes.length >= this.t.maxCrashes) {
      this.haltNow(hint);
      return this.setPhase("stopped");
    }
    this.notice("warn", "n.crashed", { code: code ?? "?", sec: Math.round(this.t.restartDelayMs / 1000) }, hint);
    this.setPhase("restarting");
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.wanted && this.phase === "restarting") this.launch(true);
    }, this.t.restartDelayMs);
  }

  private haltNow(hint?: Cause) {
    this.halted = true;
    this.wanted = false;
    this.notice("error", "n.crashLoop", { n: this.t.maxCrashes, min: Math.round(this.t.crashWindowMs / 60000) }, hint);
  }

  /** 마지막 로그로 크래시 원인 추측 */
  private diagnose(): Cause | undefined {
    try {
      return diagnoseLog(this.recent, { port: this.spec?.port });
    } catch {
      return undefined;
    }
  }

  /** stop 명령 → 기다림 → 오래 걸리면 강제 종료 */
  private stopProcess(): Promise<void> {
    const child = this.child;
    if (!child) return Promise.resolve();
    const done = new Promise<void>((r) => this.exitWaiters.push(r));
    if (this.phase !== "stopping") {
      this.expectingExit = true;
      this.setPhase("stopping");
      if (child.stdin?.writable) child.stdin.write("stop\n");
      else this.killTree(child);
      const limit = this.spec?.script ? this.t.scriptStopTimeoutMs : this.t.stopTimeoutMs;
      const killer = setTimeout(() => {
        if (this.child === child) {
          this.notice("warn", "n.forceKill");
          this.killTree(child);
        }
      }, limit);
      done.then(() => {
        clearTimeout(killer);
        if (this.phase === "stopping") {
          this.notice("info", "n.stopped");
          this.setPhase("stopped");
        }
      });
    }
    return done;
  }
}
