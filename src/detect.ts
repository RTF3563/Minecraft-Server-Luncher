/**
 * 서버팩 폴더 살펴보기: 로더(Forge / NeoForge / Fabric / Quilt / Paper류 / 바닐라)와 마크 버전, 실행 방법을 알아냄
 * 폴더만 읽고 아무것도 바꾸지 않음
 */
import * as fs from "fs";
import * as path from "path";
import AdmZip from "adm-zip";

export type Loader = "forge" | "neoforge" | "fabric" | "quilt" | "paper" | "vanilla" | "unknown";

export type LaunchTarget =
  /** java ... -jar <jar> nogui */
  | { kind: "jar"; jar: string }
  /** java ... @<argsFile> nogui (Forge 1.17+ / NeoForge) */
  | { kind: "args"; argsFile: string };

export interface Detection {
  loader: Loader;
  /** Paper류의 실제 이름 (paper, purpur ...) */
  variant?: string;
  loaderVersion?: string;
  minecraft?: string;
  /** 서버 jar의 version.json에 적힌 Java (있으면 이것이 가장 정확) */
  javaFromJar?: number;
  target?: LaunchTarget;
  /** 폴더 맨 위의 시작 파일 (.bat / .cmd), 많이 쓰는 이름 먼저 */
  scripts: string[];
  /** 폴더가 없거나 읽을 수 없음 */
  missing?: boolean;
}

// ---- 버전 비교 / Java 고르기 ----

/** "1.20.1" · "26.3" · "1.21-pre1" 비교 (숫자 부분만) */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.\-+_]/).map((x) => parseInt(x, 10));
  const pb = b.split(/[.\-+_]/).map((x) => parseInt(x, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = Number.isNaN(pa[i]) ? 0 : pa[i] ?? 0;
    const y = Number.isNaN(pb[i]) ? 0 : pb[i] ?? 0;
    if (x !== y) return x - y;
  }
  return 0;
}

/**
 * 마크 버전 → 필요한 Java
 * ~1.16.5: 8 / 1.17~1.20.4: 17 / 1.20.5~1.21.x: 21 / 26.x~: 25
 */
export function javaForMinecraft(mc: string | undefined): number | undefined {
  if (!mc || !/^\d/.test(mc)) return undefined;
  const first = parseInt(mc, 10);
  if (first >= 26) return 25;
  if (first !== 1) return 21;
  if (compareVersions(mc, "1.17") < 0) return 8;
  if (compareVersions(mc, "1.20.5") < 0) return 17;
  return 21;
}

/** 감지 결과로 고를 Java (jar에 적힌 값이 있으면 그것) */
export function requiredJava(d: Detection): number | undefined {
  return d.javaFromJar ?? javaForMinecraft(d.minecraft);
}

/** NeoForge 버전 → 마크 버전: 21.1.77 → 1.21.1, 21.0.1 → 1.21, 20.4.80-beta → 1.20.4, 26.1.0.3 → 26.1 */
export function neoforgeToMinecraft(v: string): string | undefined {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(v);
  if (!m) return undefined;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a >= 25) {
    const c = Number(m[3] ?? 0);
    return c > 0 ? `${a}.${b}.${c}` : `${a}.${b}`;
  }
  return b > 0 ? `1.${a}.${b}` : `1.${a}`;
}

// ---- 폴더 읽기 도우미 ----

function list(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}
function isFile(p: string) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
function isDir(p: string) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
/** 하위 폴더 중 버전이 가장 높은 것 */
function newestDir(dir: string, filter: (name: string) => boolean = () => true): string | undefined {
  return list(dir)
    .filter((n) => filter(n) && isDir(path.join(dir, n)))
    .sort(compareVersions)
    .pop();
}

type JarVersion = { id?: string; java?: number } | null;
/** jar 읽기는 무거워서 (파일 크기·수정 시각이 같으면) 다시 읽지 않음 */
const jarCache = new Map<string, { key: string; value: JarVersion }>();

/** jar 안의 version.json (바닐라 1.14+ · Paper 등) */
export function readJarVersion(jar: string): JarVersion {
  let key = "";
  try {
    const st = fs.statSync(jar);
    key = `${st.size}:${st.mtimeMs}`;
  } catch {
    return null;
  }
  const hit = jarCache.get(jar);
  if (hit && hit.key === key) return hit.value;
  const value = readJarVersionUncached(jar);
  jarCache.set(jar, { key, value });
  return value;
}

function readJarVersionUncached(jar: string): JarVersion {
  try {
    const zip = new AdmZip(jar);
    const e = zip.getEntry("version.json");
    if (!e) return null;
    const j = JSON.parse(e.getData().toString("utf8"));
    const id = typeof j.id === "string" ? j.id : typeof j.name === "string" ? j.name : undefined;
    const java = typeof j.java_version === "number" ? j.java_version : undefined;
    // 바닐라 id는 "1.21.1" 또는 "1.21.1 / abcdef" 형태가 있음
    return { id: id?.split(/\s*\/\s*/)[0], java };
  } catch {
    return null;
  }
}

/** Forge·NeoForge 설치가 남기는 libraries/net/minecraft/server/<mc>-<날짜> */
function mcFromLibraries(dir: string): string | undefined {
  const base = path.join(dir, "libraries", "net", "minecraft", "server");
  const v = list(base)
    .map((n) => /^(\d+(?:\.\d+)+)(?:-|$)/.exec(n)?.[1])
    .filter((x): x is string => !!x)
    .sort(compareVersions)
    .pop();
  return v;
}

/** 바닐라 번들러가 풀어 둔 versions/<mc>/server-<mc>.jar */
function mcFromVersionsDir(dir: string): string | undefined {
  return newestDir(path.join(dir, "versions"), (n) => /^\d/.test(n) && isFile(path.join(dir, "versions", n, `server-${n}.jar`)));
}

/** Fabric·Quilt 서버가 쓰는 바닐라 jar (fabric-server-launcher.properties의 serverJar, 기본 server.jar) */
function vanillaJarInfo(dir: string, propsFile: string) {
  let name = "server.jar";
  try {
    const m = /^\s*serverJar\s*=\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(dir, propsFile), "utf8"));
    if (m) name = m[1];
  } catch {}
  const jar = path.resolve(dir, name);
  return isFile(jar) ? readJarVersion(jar) : null;
}

const SCRIPT_ORDER = ["run.bat", "start.bat", "startserver.bat", "start-server.bat", "launch.bat", "serverstart.bat"];
function scriptsIn(files: string[]): string[] {
  const rank = (f: string) => {
    const i = SCRIPT_ORDER.indexOf(f.toLowerCase());
    return i < 0 ? SCRIPT_ORDER.length : i;
  };
  return files.filter((f) => /\.(bat|cmd)$/i.test(f)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

const rel = (dir: string, p: string) => path.relative(dir, p).split(path.sep).join("/");

// ---- 감지 ----

export function detectServer(dir: string): Detection {
  if (!isDir(dir)) return { loader: "unknown", scripts: [], missing: true };
  const files = list(dir).filter((f) => isFile(path.join(dir, f)));
  const jars = files.filter((f) => f.toLowerCase().endsWith(".jar"));
  const scripts = scriptsIn(files);
  const libs = path.join(dir, "libraries");

  // 1) NeoForge (1.20.2+): libraries/net/neoforged/neoforge/<버전>/win_args.txt
  {
    const base = path.join(libs, "net", "neoforged", "neoforge");
    const v = newestDir(base, (n) => isFile(path.join(base, n, "win_args.txt")));
    if (v) {
      return {
        loader: "neoforge", loaderVersion: v, minecraft: mcFromLibraries(dir) ?? neoforgeToMinecraft(v),
        target: { kind: "args", argsFile: rel(dir, path.join(base, v, "win_args.txt")) }, scripts,
      };
    }
  }

  // 2) Forge 1.17+ (NeoForge 1.20.1 포함): libraries/net/<minecraftforge|neoforged>/forge/<mc>-<버전>/win_args.txt
  for (const [group, loader] of [["neoforged", "neoforge"], ["minecraftforge", "forge"]] as const) {
    const base = path.join(libs, "net", group, "forge");
    const v = newestDir(base, (n) => isFile(path.join(base, n, "win_args.txt")));
    if (v) {
      const [mc, ...rest] = v.split("-");
      return {
        loader, loaderVersion: rest.join("-") || v, minecraft: mc,
        target: { kind: "args", argsFile: rel(dir, path.join(base, v, "win_args.txt")) }, scripts,
      };
    }
  }

  // 3) Forge 실행 jar: 1.20.3+ shim / 1.16.5 이하 forge-<mc>-<버전>.jar · -universal.jar
  {
    const forgeJar = jars
      .map((f) => ({ f, m: /^forge-(\d+(?:\.\d+)+)-([\w.]+?)(?:-\d+(?:\.\d+)+)?(-shim|-universal)?\.jar$/i.exec(f) }))
      .filter((x) => x.m && !/installer/i.test(x.f))
      .sort((a, b) => compareVersions(a.m![2], b.m![2]))
      .pop();
    if (forgeJar) {
      return {
        loader: "forge", loaderVersion: forgeJar.m![2], minecraft: forgeJar.m![1],
        target: { kind: "jar", jar: forgeJar.f }, scripts,
      };
    }
  }

  // 4) Fabric · Quilt
  for (const loader of ["fabric", "quilt"] as const) {
    const named = jars.find((f) => new RegExp(`^${loader}-server-mc\\.(.+?)-loader\\.`, "i").test(f));
    const launch = named ?? jars.find((f) => f.toLowerCase() === `${loader}-server-launch.jar`);
    if (!launch) continue;
    const loaderBase = loader === "fabric"
      ? path.join(libs, "net", "fabricmc", "fabric-loader")
      : path.join(libs, "org", "quiltmc", "quilt-loader");
    const fromName = named ? /-server-mc\.(.+?)-loader\.([^-]+)/i.exec(named) : null;
    const loaderVersion = fromName?.[2] ?? newestDir(loaderBase);
    const vanilla = vanillaJarInfo(dir, `${loader}-server-launcher.properties`);
    const intermediary = newestDir(path.join(libs, "net", "fabricmc", "intermediary"));
    const minecraft = fromName?.[1] ?? vanilla?.id ?? intermediary ?? mcFromVersionsDir(dir);
    return { loader, loaderVersion, minecraft, javaFromJar: vanilla?.java, target: { kind: "jar", jar: launch }, scripts };
  }

  // 5) Paper류 (플러그인 서버)
  {
    const PAPER = /^(paper|purpur|pufferfish|folia|leaf|spigot|craftbukkit)-(\d+(?:\.\d+)+)(?:-[\w.]+)?\.jar$/i;
    const pj = jars.find((f) => PAPER.test(f));
    if (pj) {
      const m = PAPER.exec(pj)!;
      const info = readJarVersion(path.join(dir, pj));
      return { loader: "paper", variant: m[1].toLowerCase(), minecraft: info?.id ?? m[2], javaFromJar: info?.java, target: { kind: "jar", jar: pj }, scripts };
    }
  }

  // 6) 바닐라 (또는 version.json이 든 다른 서버 jar)
  {
    const order = (f: string) => (f.toLowerCase() === "server.jar" ? 0 : /^minecraft_server/i.test(f) ? 1 : 2);
    for (const jar of [...jars].sort((a, b) => order(a) - order(b))) {
      const info = readJarVersion(path.join(dir, jar));
      const fromName = /^minecraft_server\.(\d+(?:\.\d+)+)\.jar$/i.exec(jar)?.[1];
      if (info?.id || fromName) {
        return { loader: "vanilla", minecraft: info?.id ?? fromName, javaFromJar: info?.java, target: { kind: "jar", jar }, scripts };
      }
    }
  }

  // 7) 모름 → 시작 파일 그대로 실행을 권함
  return { loader: "unknown", minecraft: mcFromLibraries(dir) ?? mcFromVersionsDir(dir), scripts };
}

/** 폴더 안 user_jvm_args.txt의 추가 옵션 (주석·메모리 줄은 뺌: 메모리는 런처 슬라이더가 정함) */
export function userJvmArgs(dir: string): string[] {
  let text = "";
  try {
    text = fs.readFileSync(path.join(dir, "user_jvm_args.txt"), "utf8");
  } catch {
    return [];
  }
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .flatMap((l) => l.split(/\s+/))
    .filter((a) => !/^-Xm[xs]/i.test(a));
}
