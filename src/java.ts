/**
 * Java 찾기 · 받기
 * - 런처가 받은 Java: <데이터 폴더>/runtime/java-<버전>
 * - 컴퓨터에 깔린 Java: JAVA_HOME, Program Files 아래 배포판, 마인크래프트 런처·MMCraft가 받아 둔 런타임
 * - 없으면 Eclipse Temurin(Adoptium) JRE를 받음
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import AdmZip from "adm-zip";
import { download, getJson } from "./http";
import { AppError } from "./errors";
import { explainError, rawMessage } from "./diagnose";

export interface JavaInstall {
  /** java.exe (콘솔 프로그램) */
  exe: string;
  major: number;
  version: string;
  /** 런처가 받은 것 */
  managed: boolean;
}

const WIN = process.platform === "win32";
const JAVA_BIN = WIN ? "java.exe" : "java";

/** "1.8.0_402" → 8, "21.0.5" → 21 */
export function parseMajor(version: string): number | undefined {
  const m = /^(\d+)(?:\.(\d+))?/.exec(version.trim());
  if (!m) return undefined;
  const a = Number(m[1]);
  return a === 1 && m[2] ? Number(m[2]) : a;
}

/** Java 폴더(bin/java가 든 곳)의 release 파일에서 버전 */
export function readJavaHome(home: string, managed = false): JavaInstall | null {
  const exe = path.join(home, "bin", JAVA_BIN);
  if (!fs.existsSync(exe)) return null;
  let version = "";
  try {
    version = /^JAVA_VERSION="?([^"\r\n]+)"?/m.exec(fs.readFileSync(path.join(home, "release"), "utf8"))?.[1] ?? "";
  } catch {}
  const major = parseMajor(version);
  if (!major) return null;
  return { exe, major, version, managed };
}

/** java.exe 경로 → 정보 (직접 지정할 때) */
export function inspectJavaExe(exe: string): JavaInstall | null {
  const home = path.dirname(path.dirname(exe));
  const j = readJavaHome(home);
  return j ? { ...j, exe } : null;
}

/** dir 아래 depth 단계까지 Java 폴더 찾기 */
function scan(dir: string, depth: number, out: Map<string, JavaInstall>, managed = false) {
  const j = readJavaHome(dir, managed);
  if (j) {
    out.set(path.resolve(j.exe).toLowerCase(), j);
    return;
  }
  if (depth <= 0) return;
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    const p = path.join(dir, n);
    try {
      if (fs.statSync(p).isDirectory()) scan(p, depth - 1, out, managed);
    } catch {}
  }
}

export interface JavaRoot { dir: string; depth: number }

export function systemJavaRoots(): JavaRoot[] {
  const env = process.env;
  const roots: JavaRoot[] = [];
  if (env.JAVA_HOME) roots.push({ dir: env.JAVA_HOME, depth: 0 });
  if (WIN) {
    const pf = [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432].filter(Boolean) as string[];
    const vendors = ["Java", "Eclipse Adoptium", "Eclipse Foundation", "AdoptOpenJDK", "Zulu", "Microsoft", "BellSoft", "Amazon Corretto", "Semeru", "IBM", "Temurin"];
    for (const p of pf) for (const v of vendors) roots.push({ dir: path.join(p, v), depth: 2 });
    const appdata = env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
    const local = env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    for (const dir of [
      path.join(appdata, ".mmcraft", "runtime"),
      path.join(appdata, ".mmcraft-server", "runtime"),
      path.join(appdata, ".minecraft", "runtime"),
      path.join(local, "Packages", "Microsoft.4297127D64EC6_8wekyb3d8bbwe", "LocalCache", "Local", "runtime"),
      path.join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Minecraft Launcher", "runtime"),
    ]) roots.push({ dir, depth: 4 });
  } else {
    roots.push({ dir: "/usr/lib/jvm", depth: 1 }, { dir: "/Library/Java/JavaVirtualMachines", depth: 3 });
  }
  return roots;
}

/** 쓸 수 있는 Java 전부 (런처가 받은 것 먼저) */
export function findJavas(runtimeDir: string, extraRoots: JavaRoot[] = systemJavaRoots()): JavaInstall[] {
  const found = new Map<string, JavaInstall>();
  scan(runtimeDir, 1, found, true);
  for (const r of extraRoots) scan(r.dir, r.depth, found);
  return [...found.values()].sort((a, b) => Number(b.managed) - Number(a.managed) || b.major - a.major);
}

/** 필요한 버전과 딱 맞는 Java (8과 17처럼 버전이 다르면 모드가 안 도는 경우가 많아 정확히 맞춤) */
export function pickJava(javas: JavaInstall[], major: number): JavaInstall | undefined {
  return javas.find((j) => j.major === major);
}

function adoptiumArch() {
  return process.arch === "arm64" ? "aarch64" : process.arch === "ia32" ? "x32" : "x64";
}
function adoptiumOs() {
  return WIN ? "windows" : process.platform === "darwin" ? "mac" : "linux";
}

export type JavaProgress = (done: number, total: number) => void;

/** Temurin JRE 받기 → runtime/java-<major> */
export async function downloadJava(runtimeDir: string, major: number, onProgress?: JavaProgress): Promise<JavaInstall> {
  const url = `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=${adoptiumArch()}&image_type=jre&os=${adoptiumOs()}&vendor=eclipse`;
  let assets: any[];
  try {
    assets = await getJson<any[]>(url, 2);
  } catch (e: any) {
    throw new AppError("n.javaFail", { major, msg: rawMessage(e) }, explainError(e));
  }
  const pkg = assets?.[0]?.binary?.package;
  if (!pkg?.link) throw new AppError("n.javaNone", { major });
  const archive = path.join(runtimeDir, pkg.name ?? `java-${major}.zip`);
  try {
    await download(pkg.link, archive, pkg.checksum, onProgress);
    return await installJavaArchive(runtimeDir, major, archive);
  } catch (e: any) {
    if (e instanceof AppError) throw e;
    throw new AppError("n.javaFail", { major, msg: rawMessage(e) }, explainError(e));
  } finally {
    await fs.promises.rm(archive, { force: true }).catch(() => {});
  }
}

/** 받은 압축 파일 풀기: 안의 맨 위 폴더(jdk-21.0.5+11-jre)를 runtime/java-21로 */
export async function installJavaArchive(runtimeDir: string, major: number, archive: string): Promise<JavaInstall> {
  const target = path.join(runtimeDir, `java-${major}`);
  const tmpDir = path.join(runtimeDir, `.java-${major}-${Date.now()}`);
  try {
    await fs.promises.mkdir(tmpDir, { recursive: true });
    if (/\.zip$/i.test(archive)) {
      await new AdmZip(archive).extractAllToAsync(tmpDir, true, true);
    } else {
      // 리눅스·맥: tar.gz
      const { execFileSync } = await import("child_process");
      execFileSync("tar", ["-xzf", archive, "-C", tmpDir]);
    }
    const found = new Map<string, JavaInstall>();
    scan(tmpDir, 3, found);
    const j = [...found.values()][0];
    if (!j) throw new Error("java not found in archive");
    const home = path.dirname(path.dirname(j.exe));
    await fs.promises.rm(target, { recursive: true, force: true });
    await fs.promises.rename(home, target);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
  const installed = readJavaHome(target, true);
  if (!installed) throw new AppError("n.javaFail", { major, msg: "release file missing" });
  return installed;
}
