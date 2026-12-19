/**
 * 오류 → "원인·해결" 안내 (화면 글자는 renderer/i18n.js의 "c." 항목)
 * - explainError: 파일·네트워크 오류 코드 (ENOSPC, EBUSY, ENOTFOUND …)
 * - explainSpawn: 서버 프로그램을 실행하지 못했을 때
 * - diagnoseLog: 서버가 갑자기 꺼졌을 때 마지막 로그에서 흔한 원인 찾기
 */
import * as path from "path";
import { AppError, Cause } from "./errors";

/** OneDrive 안의 경로 (OneDrive, OneDrive - 회사이름) */
export const inOneDrive = (p?: string) => !!p && /(^|[\\/])OneDrive( - [^\\/]+)?([\\/]|$)/i.test(p);

const codeOf = (e: any): string => String(e?.code ?? e?.cause?.code ?? "");

/** 화면·기록에 남길 원래 메시지 (fetch 실패는 안쪽 원인 코드까지) */
export function rawMessage(e: any): string {
  const msg = e?.message ?? String(e);
  const inner = e?.cause?.code ?? e?.cause?.message;
  return inner && !msg.includes(inner) ? `${msg} (${inner})` : msg;
}

/** "C:\\" → "C:" (드라이브 이름) */
export function driveOf(p: string): string {
  const root = path.parse(path.resolve(p)).root;
  return root.replace(/[\\/]+$/, "") || root || p;
}

function fileVar(p?: string) {
  return p ? path.basename(p) || p : "?";
}

/** 파일·네트워크 오류의 원인·해결. 모르는 오류면 undefined */
export function explainError(e: any): Cause | undefined {
  if (!e) return undefined;
  if (e instanceof AppError) return e.hint;
  const code = codeOf(e);
  const src: string | undefined = e.path;
  const dest: string | undefined = e.dest;
  const where = dest ?? src;
  const msg = String(e.message ?? "");
  const od = inOneDrive(src) || inOneDrive(dest);

  switch (code) {
    case "ENOSPC":
      return { key: "c.noSpace", vars: { drive: where ? driveOf(where) : "?" } };
    case "EBUSY":
      return { key: od ? "c.lockedOneDrive" : "c.locked", vars: { file: fileVar(src) } };
    case "EPERM":
    case "EACCES":
      return { key: od ? "c.lockedOneDrive" : "c.denied", vars: { file: fileVar(where) } };
    case "ENOENT":
      return { key: "c.notFound", vars: { file: where ?? "?" } };
    case "ENAMETOOLONG":
      return { key: "c.pathTooLong" };
    case "EMFILE":
    case "ENFILE":
      return { key: "c.tooManyFiles" };
    case "EIO":
    case "UNKNOWN":
      return { key: od ? "c.cloudFile" : "c.diskIo" };
    case "ENOTFOUND":
    case "EAI_AGAIN":
    case "ENETUNREACH":
    case "EHOSTUNREACH":
    case "ECONNREFUSED":
    case "ECONNRESET":
    case "ETIMEDOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
    case "UND_ERR_SOCKET":
    case "UND_ERR_HEADERS_TIMEOUT":
    case "UND_ERR_BODY_TIMEOUT":
      return { key: "c.offline" };
    case "CERT_HAS_EXPIRED":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "SELF_SIGNED_CERT_IN_CHAIN":
      return { key: "c.certificate" };
  }
  if (/checksum mismatch/i.test(msg)) return { key: "c.checksum" };
  const http = /HTTP (\d{3})/.exec(msg);
  if (http) return { key: Number(http[1]) >= 500 || http[1] === "429" ? "c.httpServer" : "c.httpBlocked", vars: { status: http[1] } };
  if (/fetch failed/i.test(msg)) return { key: "c.offline" };
  return undefined;
}

/** 서버 프로그램(java.exe·cmd.exe)을 실행하지 못했을 때 */
export function explainSpawn(e: any, command: string): Cause | undefined {
  const code = codeOf(e);
  if (code === "ENOENT") return { key: "c.spawnMissing", vars: { file: command } };
  if (code === "EACCES" || code === "EPERM" || code === "UNKNOWN") return { key: "c.spawnBlocked", vars: { file: path.basename(command) } };
  return explainError(e);
}

export interface LogContext {
  port?: number;
}

/** 로더·마크가 쓰는 모드 이름이 아닌 것만 */
const NOT_MOD = new Set(["minecraft", "neoforge", "forge", "fml", "fabricloader", "java", "mixin", "mixinextras"]);

function firstAfter(lines: string[], from: number, re: RegExp, within = 40): RegExpExecArray | null {
  for (let i = from; i < Math.min(lines.length, from + within); i++) {
    const m = re.exec(lines[i]);
    if (m) return m;
  }
  return null;
}

const clip = (s: string, n = 160) => {
  const t = s.replace(/^\s*(\[[^\]]*\]\s*)*(:\s*)?/, "").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

interface Rule {
  re: RegExp;
  make: (m: RegExpExecArray, lines: string[], i: number, ctx: LogContext) => Cause;
}

/** 앞쪽일수록 먼저 봄 (구체적인 원인 → 일반적인 원인) */
const RULES: Rule[] = [
  {
    re: /Could not reserve enough space for .*heap|Invalid (maximum|initial) heap size|Initial heap size set to a larger value|Too small (maximum|initial) heap/i,
    make: () => ({ key: "c.heap" }),
  },
  {
    re: /UnsupportedClassVersionError.*class file version (\d+)/,
    make: (m) => ({ key: "c.javaTooOld", vars: { java: Number(m[1]) - 44 } }),
  },
  {
    re: /Unsupported class file major version (\d+)/,
    make: (m) => ({ key: "c.javaTooNew", vars: { java: Number(m[1]) - 44 } }),
  },
  {
    re: /You need to agree to the EULA/i,
    make: () => ({ key: "c.eula" }),
  },
  {
    re: /Unable to access jarfile|Could not find or load main class|ClassNotFoundException: net\.minecraft\.server/i,
    make: () => ({ key: "c.serverFiles" }),
  },
  {
    re: /FAILED TO BIND TO PORT|BindException|Address already in use/i,
    make: (_m, _l, _i, ctx) => ({ key: "c.portInUse", vars: { port: ctx.port ?? 25565 } }),
  },
  {
    re: /There is not enough space on the disk|No space left on device/i,
    make: () => ({ key: "c.noSpaceServer" }),
  },
  {
    re: /java\.lang\.OutOfMemoryError/,
    make: () => ({ key: "c.outOfMemory" }),
  },
  {
    re: /for invalid dist DEDICATED_SERVER|Attempted to load class net\/minecraft\/client|loaded on the wrong side|Environment type SERVER is not supported|client[- ]side only mod/i,
    make: (_m, lines, i) => {
      const mod = firstAfter(lines, i, /(?:TRANSFORMER|MC-BOOTSTRAP|mod file:?)\/?([a-z0-9_\-]+)@/i, 60);
      const id = mod && !NOT_MOD.has(mod[1].toLowerCase()) ? mod[1] : null;
      return id ? { key: "c.clientModNamed", vars: { mod: id } } : { key: "c.clientMod" };
    },
  },
  {
    re: /Found duplicate mods|Duplicate mods? found|DuplicateModsFoundException/i,
    make: (_m, lines, i) => {
      const next = firstAfter(lines, i + 1, /\S.*(\.jar|Mod ID)/i, 6);
      return next ? { key: "c.duplicateModLine", vars: { line: clip(next.input) } } : { key: "c.duplicateMod" };
    },
  },
  {
    re: /Missing or unsupported mandatory dependencies|Incompatible mods? (found|set)|Mod resolution (encountered|failed)|Some of your mods are incompatible|missing dependenc/i,
    make: (_m, lines, i) => {
      const next = firstAfter(lines, i + 1, /(Mod ID:|requires|Requested by|Install |depends on|is missing|which is missing)/i, 12);
      return next ? { key: "c.modDepsLine", vars: { line: clip(next.input) } } : { key: "c.modDeps" };
    },
  },
  {
    re: /Mixin apply failed|MixinApplyError|Mixin transformation of .* failed|InvalidMixinException|InvalidInjectionException|Critical injection failure/i,
    make: (m, lines, i) => {
      const mod = /from mod ([\w\-]+)/.exec(m.input) ?? /([\w\-]+)\.mixins?\.json/.exec(m.input) ?? firstAfter(lines, i, /from mod ([\w\-]+)|([\w\-]+)\.mixins?\.json/, 10);
      const id = mod ? mod[1] ?? mod[2] : null;
      return id ? { key: "c.mixinNamed", vars: { mod: id } } : { key: "c.mixin" };
    },
  },
  {
    re: /Failed to load level|Exception reading .*level\.dat|Failed to (read|load) level\.dat|Couldn't load level data|Failed to load datapacks|Failed to parse level/i,
    make: () => ({ key: "c.worldCorrupt" }),
  },
  {
    re: /Considering it to be crashed|A single server tick took|ServerHangWatchdog/i,
    make: () => ({ key: "c.watchdog" }),
  },
  {
    re: /Encountered an unexpected exception|Exception in server tick loop|Failed to start the minecraft server|Exception stopping the server/i,
    make: (_m, lines, i) => {
      const ex = firstAfter(lines, i + 1, /\b([\w$.]+(Exception|Error)\b.*)$/, 8);
      return ex ? { key: "c.exceptionLine", vars: { line: clip(ex[1]) } } : { key: "c.exception" };
    },
  },
];

const REPORT_RE = /(?:This crash report has been saved to|Crash report saved to|Saved this crash report to)\s*:?\s*(.+?)\s*$/i;

/**
 * 서버가 갑자기 꺼졌을 때 마지막 로그로 원인 추측.
 * 크래시 리포트 파일이 있으면 vars.report로 같이 알려 줌.
 */
export function diagnoseLog(lines: string[], ctx: LogContext = {}): Cause | undefined {
  const recent = lines.slice(-400);
  let report: string | undefined;
  for (let i = recent.length - 1; i >= 0 && !report; i--) {
    const m = REPORT_RE.exec(recent[i]);
    if (m) report = m[1].replace(/^#@!@#\s*/, "");
  }
  for (const rule of RULES) {
    for (let i = 0; i < recent.length; i++) {
      const m = rule.re.exec(recent[i]);
      if (!m) continue;
      const c = rule.make(m, recent, i, ctx);
      return report ? { key: c.key, vars: { ...c.vars, report } } : c;
    }
  }
  return report ? { key: "c.crashReport", vars: { report } } : undefined;
}
