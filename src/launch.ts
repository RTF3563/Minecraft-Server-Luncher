/** 서버 실행 명령 만들기 */
import * as path from "path";
import { Detection, userJvmArgs } from "./detect";
import { ServerConfig } from "./store";

/** Aikar 방식 G1 설정 (MMCraft와 같음) */
export const JVM_FLAGS = [
  "-XX:+UseG1GC",
  "-XX:+ParallelRefProcEnabled",
  "-XX:MaxGCPauseMillis=200",
  "-XX:+UnlockExperimentalVMOptions",
  "-XX:+DisableExplicitGC",
  "-XX:G1NewSizePercent=30",
  "-XX:G1MaxNewSizePercent=40",
  "-XX:G1HeapRegionSize=8M",
  "-XX:G1ReservePercent=20",
  "-XX:InitiatingHeapOccupancyPercent=15",
];

export interface Command {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** cmd.exe에 인자를 그대로 넘김 (시작 파일 실행) */
  verbatim?: boolean;
  /** 시작 파일 실행: 하위 프로세스(java)까지 같이 종료해야 함 */
  script: boolean;
}

export const splitArgs = (s: string) => s.split(/\s+/).filter(Boolean);

/** 자동 실행: java를 직접 실행 */
export function autoCommand(server: ServerConfig, det: Detection, javaExe: string): Command {
  if (!det.target) throw new Error("no target");
  const mem = server.memoryMb;
  const args = [
    `-Xmx${mem}M`,
    `-Xms${Math.min(mem, Math.max(1024, Math.floor(mem / 2)))}M`,
    ...JVM_FLAGS,
    // 한국어 Windows에서도 콘솔 로그가 깨지지 않게
    "-Dfile.encoding=UTF-8",
    "-Dstdout.encoding=UTF-8",
    "-Dstderr.encoding=UTF-8",
    ...userJvmArgs(server.dir),
    ...splitArgs(server.jvmArgs),
  ];
  if (det.target.kind === "jar") args.push("-jar", det.target.jar);
  else args.push(`@${det.target.argsFile}`);
  args.push("nogui");
  return { command: javaExe, args, cwd: server.dir, script: false };
}

/** 시작 파일 그대로 실행. 고른 Java가 있으면 JAVA_HOME·PATH 앞에 넣어 줌 (java를 부르는 대부분의 시작 파일이 이것을 씀) */
export function scriptCommand(server: ServerConfig, script: string, javaExe?: string): Command {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (javaExe) {
    const bin = path.dirname(javaExe);
    env.JAVA_HOME = path.dirname(bin);
    const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
    env[key] = `${bin}${path.delimiter}${env[key] ?? ""}`;
  }
  if (process.platform === "win32") {
    return {
      command: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", `"call "${script}""`],
      cwd: server.dir,
      env,
      verbatim: true,
      script: true,
    };
  }
  // 테스트(리눅스)용
  return { command: "sh", args: [script], cwd: server.dir, env, script: true };
}
