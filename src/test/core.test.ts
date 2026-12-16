import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import AdmZip from "adm-zip";
import { compareVersions, detectServer, javaForMinecraft, neoforgeToMinecraft, requiredJava, userJvmArgs } from "../detect";
import { findJavas, parseMajor, pickJava } from "../java";
import { autoCommand, scriptCommand } from "../launch";
import { newServer, Store } from "../store";
import { acceptEula, backupWorlds, eulaAccepted, fmtBytes, listBackups, worldFolders } from "../world";
import { AppError } from "../errors";
import { diagnoseLog, explainError, explainSpawn, inOneDrive } from "../diagnose";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "furnace-"));
function put(dir: string, rel: string, content = "") {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}
function jarWithVersion(file: string, id: string, java?: number) {
  const z = new AdmZip();
  z.addFile("version.json", Buffer.from(JSON.stringify({ id, name: id, java_version: java })));
  z.writeZip(file);
}

test("마크 버전 → Java", () => {
  assert.equal(javaForMinecraft("1.12.2"), 8);
  assert.equal(javaForMinecraft("1.16.5"), 8);
  assert.equal(javaForMinecraft("1.17.1"), 17);
  assert.equal(javaForMinecraft("1.20.1"), 17);
  assert.equal(javaForMinecraft("1.20.4"), 17);
  assert.equal(javaForMinecraft("1.20.5"), 21);
  assert.equal(javaForMinecraft("1.21.1"), 21);
  assert.equal(javaForMinecraft("1.21.10"), 21);
  assert.equal(javaForMinecraft("26.3"), 25);
  assert.equal(javaForMinecraft(undefined), undefined);
  assert.ok(compareVersions("1.21.10", "1.21.9") > 0);
});

test("NeoForge 버전 → 마크 버전", () => {
  assert.equal(neoforgeToMinecraft("21.1.77"), "1.21.1");
  assert.equal(neoforgeToMinecraft("21.0.167"), "1.21");
  assert.equal(neoforgeToMinecraft("20.4.80-beta"), "1.20.4");
  assert.equal(neoforgeToMinecraft("26.1.0.3"), "26.1");
  assert.equal(neoforgeToMinecraft("26.1.2.7-beta"), "26.1.2");
});

test("감지: NeoForge (libraries의 win_args.txt, 마크 버전은 net/minecraft/server)", () => {
  const d = tmp();
  put(d, "libraries/net/neoforged/neoforge/21.1.65/win_args.txt", "-p ...");
  put(d, "libraries/net/neoforged/neoforge/21.1.77/win_args.txt", "-p ...");
  put(d, "libraries/net/minecraft/server/1.21.1-20240808.144430/server-1.21.1-20240808.144430-srg.jar");
  put(d, "run.bat", "java @user_jvm_args.txt @libraries/... %*");
  put(d, "user_jvm_args.txt", "# -Xmx4G\n-Xmx6G -XX:+AlwaysPreTouch\n");
  const r = detectServer(d);
  assert.equal(r.loader, "neoforge");
  assert.equal(r.loaderVersion, "21.1.77");
  assert.equal(r.minecraft, "1.21.1");
  assert.equal(requiredJava(r), 21);
  assert.deepEqual(r.target, { kind: "args", argsFile: "libraries/net/neoforged/neoforge/21.1.77/win_args.txt" });
  assert.deepEqual(r.scripts, ["run.bat"]);
  assert.deepEqual(userJvmArgs(d), ["-XX:+AlwaysPreTouch"], "메모리 줄은 빼고");
});

test("감지: Forge 1.20.1 · NeoForge 1.20.1 · Forge shim · 옛 Forge", () => {
  const a = tmp();
  put(a, "libraries/net/minecraftforge/forge/1.20.1-47.3.0/win_args.txt");
  const ra = detectServer(a);
  assert.equal(ra.loader, "forge");
  assert.equal(ra.minecraft, "1.20.1");
  assert.equal(ra.loaderVersion, "47.3.0");
  assert.equal(requiredJava(ra), 17);

  const b = tmp();
  put(b, "libraries/net/neoforged/forge/1.20.1-47.1.106/win_args.txt");
  assert.equal(detectServer(b).loader, "neoforge");
  assert.equal(detectServer(b).minecraft, "1.20.1");

  const c = tmp();
  put(c, "forge-1.20.4-49.0.31-shim.jar");
  put(c, "forge-1.20.4-49.0.31-installer.jar");
  assert.deepEqual(detectServer(c).target, { kind: "jar", jar: "forge-1.20.4-49.0.31-shim.jar" });

  const e = tmp();
  put(e, "forge-1.12.2-14.23.5.2860.jar");
  put(e, "minecraft_server.1.12.2.jar");
  const re = detectServer(e);
  assert.equal(re.loader, "forge");
  assert.equal(re.minecraft, "1.12.2");
  assert.equal(requiredJava(re), 8);

  const f = tmp();
  put(f, "forge-1.7.10-10.13.4.1614-1.7.10-universal.jar");
  assert.equal(detectServer(f).minecraft, "1.7.10");
  assert.equal(detectServer(f).loaderVersion, "10.13.4.1614");
});

test("감지: Fabric (server.jar의 version.json에서 마크 버전·Java) · Quilt", () => {
  const d = tmp();
  put(d, "fabric-server-launch.jar");
  put(d, "fabric-server-launcher.properties", "serverJar=server.jar\n");
  jarWithVersion(path.join(d, "server.jar"), "26.3", 25);
  put(d, "libraries/net/fabricmc/fabric-loader/0.17.2/fabric-loader-0.17.2.jar");
  const r = detectServer(d);
  assert.equal(r.loader, "fabric");
  assert.equal(r.loaderVersion, "0.17.2");
  assert.equal(r.minecraft, "26.3");
  assert.equal(requiredJava(r), 25);
  assert.deepEqual(r.target, { kind: "jar", jar: "fabric-server-launch.jar" });

  const n = tmp();
  put(n, "fabric-server-mc.1.21.1-loader.0.16.5-launcher.1.0.1.jar");
  const rn = detectServer(n);
  assert.equal(rn.minecraft, "1.21.1");
  assert.equal(rn.loaderVersion, "0.16.5");

  const q = tmp();
  put(q, "quilt-server-launch.jar");
  put(q, "libraries/net/fabricmc/intermediary/1.20.1/intermediary-1.20.1.jar");
  const rq = detectServer(q);
  assert.equal(rq.loader, "quilt");
  assert.equal(rq.minecraft, "1.20.1");
});

test("감지: Paper · 바닐라 · 모름(시작 파일만) · 없는 폴더", () => {
  const p = tmp();
  put(p, "paper-1.21.4-232.jar");
  const rp = detectServer(p);
  assert.equal(rp.loader, "paper");
  assert.equal(rp.variant, "paper");
  assert.equal(rp.minecraft, "1.21.4");

  const v = tmp();
  jarWithVersion(path.join(v, "server.jar"), "1.21.1", 21);
  const rv = detectServer(v);
  assert.equal(rv.loader, "vanilla");
  assert.equal(rv.minecraft, "1.21.1");
  assert.equal(rv.javaFromJar, 21);

  const u = tmp();
  put(u, "server.jar", "not a zip");
  put(u, "startserver.bat");
  put(u, "variables.txt");
  const ru = detectServer(u);
  assert.equal(ru.loader, "unknown");
  assert.equal(ru.target, undefined);
  assert.deepEqual(ru.scripts, ["startserver.bat"]);

  assert.equal(detectServer(path.join(u, "nope")).missing, true);
});

test("실행 명령: 자동(jar · @args) / 시작 파일", () => {
  const d = tmp();
  const s = { ...newServer(d), memoryMb: 6144, jvmArgs: "-Dfoo=1" };
  const jar = autoCommand(s, { loader: "fabric", target: { kind: "jar", jar: "fabric-server-launch.jar" }, scripts: [] }, "/j/bin/java");
  assert.equal(jar.command, "/j/bin/java");
  assert.ok(jar.args.includes("-Xmx6144M"));
  assert.ok(jar.args.includes("-Xms3072M"));
  assert.ok(jar.args.includes("-Dfoo=1"));
  assert.deepEqual(jar.args.slice(-3), ["-jar", "fabric-server-launch.jar", "nogui"]);

  const args = autoCommand(s, { loader: "neoforge", target: { kind: "args", argsFile: "libraries/x/win_args.txt" }, scripts: [] }, "/j/bin/java");
  assert.deepEqual(args.args.slice(-2), ["@libraries/x/win_args.txt", "nogui"]);

  const sc = scriptCommand(s, "run.bat", path.join("/opt", "jdk21", "bin", "java"));
  assert.equal(sc.script, true);
  assert.equal(sc.env!.JAVA_HOME, path.join("/opt", "jdk21"));
  assert.ok(String(sc.env!.PATH ?? sc.env!.Path).startsWith(path.join("/opt", "jdk21", "bin")));
});

test("Java 찾기: release 파일로 버전, 정확히 맞는 것만", () => {
  assert.equal(parseMajor("1.8.0_402"), 8);
  assert.equal(parseMajor("21.0.5"), 21);
  assert.equal(parseMajor("25"), 25);
  const rt = tmp();
  const sys = tmp();
  const bin = process.platform === "win32" ? "java.exe" : "java";
  put(rt, `java-21/bin/${bin}`);
  put(rt, "java-21/release", 'JAVA_VERSION="21.0.5"\n');
  put(sys, `Eclipse Adoptium/jdk-17.0.12+7/bin/${bin}`);
  put(sys, "Eclipse Adoptium/jdk-17.0.12+7/release", 'JAVA_VERSION="17.0.12"\n');
  put(sys, `runtime/java-runtime-alpha/windows-x64/java-runtime-alpha/bin/${bin}`);
  put(sys, "runtime/java-runtime-alpha/windows-x64/java-runtime-alpha/release", 'JAVA_VERSION="1.8.0_51"\n');
  const all = findJavas(rt, [{ dir: path.join(sys, "Eclipse Adoptium"), depth: 2 }, { dir: path.join(sys, "runtime"), depth: 4 }]);
  assert.deepEqual(all.map((j) => j.major).sort((a, b) => a - b), [8, 17, 21]);
  assert.equal(all[0].managed, true, "런처가 받은 것 먼저");
  assert.equal(pickJava(all, 17)?.major, 17);
  assert.equal(pickJava(all, 25), undefined);
});

test("서버 목록 저장: 같은 폴더는 한 번만, 설정 정리", () => {
  const dir = tmp();
  const file = path.join(dir, "settings.json");
  const st = new Store(file);
  const a = st.add(path.join(dir, "ATM10"));
  assert.equal(a.existed, false);
  assert.equal(st.add(path.join(dir, "ATM10")).existed, true);
  st.update(a.server.id, { memoryMb: 10240, launch: "script", script: "run.bat", java: { mode: "path", path: "C:/j/java.exe" } });
  const again = new Store(file);
  assert.equal(again.data.servers.length, 1);
  assert.equal(again.data.servers[0].name, "ATM10");
  assert.equal(again.data.servers[0].memoryMb, 10240);
  assert.equal(again.data.servers[0].launch, "script");
  assert.deepEqual(again.data.servers[0].java, { mode: "path", path: "C:/j/java.exe" });
  again.remove(a.server.id);
  assert.equal(new Store(file).data.servers.length, 0);
});

test("EULA · 월드 백업 (최근 5개)", async () => {
  const d = tmp();
  assert.equal(eulaAccepted(d), false);
  acceptEula(d);
  assert.equal(eulaAccepted(d), true);

  assert.equal(await backupWorlds(d), null, "월드가 없으면 백업 없음");
  put(d, "server.properties", "level-name=myworld\n");
  put(d, "myworld/level.dat", "x");
  put(d, "myworld/region/r.0.0.mca", "y");
  put(d, "myworld_nether/DIM-1/region/r.0.0.mca", "z");
  assert.deepEqual(worldFolders(d).map((f) => path.basename(f)), ["myworld", "myworld_nether", "myworld_the_end"]);
  const fake = ["2020-01-01-00-00-01", "2020-01-01-00-00-02", "2020-01-01-00-00-03", "2020-01-01-00-00-04", "2020-01-01-00-00-05"];
  for (const f of fake) fs.mkdirSync(path.join(d, "backups", f), { recursive: true });
  const where = await backupWorlds(d, { keep: 5 });
  assert.ok(where);
  assert.equal(fs.readFileSync(path.join(where!, "myworld", "region", "r.0.0.mca"), "utf8"), "y");
  assert.ok(fs.existsSync(path.join(where!, "myworld_nether", "DIM-1", "region", "r.0.0.mca")));
  const list = await listBackups(path.join(d, "backups"));
  assert.equal(list.length, 5);
  assert.ok(!list.includes("2020-01-01-00-00-01"), "가장 오래된 것부터 지움");
});

test("받은 Java 압축 풀기 → runtime/java-<버전>", async () => {
  const { installJavaArchive, findJavas: find } = await import("../java");
  const rt = tmp();
  const z = new AdmZip();
  const bin = process.platform === "win32" ? "java.exe" : "java";
  z.addFile(`jdk-21.0.5+11-jre/bin/${bin}`, Buffer.from("x"));
  z.addFile("jdk-21.0.5+11-jre/release", Buffer.from('JAVA_VERSION="21.0.5"\n'));
  z.addFile("jdk-21.0.5+11-jre/lib/modules", Buffer.from("m"));
  const archive = path.join(rt, "OpenJDK21U-jre.zip");
  z.writeZip(archive);
  const j = await installJavaArchive(rt, 21, archive);
  assert.equal(j.major, 21);
  assert.equal(j.exe, path.join(rt, "java-21", "bin", bin));
  assert.ok(fs.existsSync(path.join(rt, "java-21", "lib", "modules")));
  assert.equal(fs.readdirSync(rt).filter((f) => f.startsWith(".java")).length, 0, "임시 폴더 정리");
  assert.equal(find(rt, []).length, 1);
});

test("월드 백업: 공간이 모자라면 가장 오래된 백업부터 필요한 만큼만 지우고 새로 저장", async () => {
  const d = tmp();
  put(d, "world/level.dat", "x".repeat(1000));
  const root = path.join(d, "backups");
  const MB = 1024 ** 2;
  const old = ["2020-01-01-00-00-01", "2020-01-01-00-00-02", "2020-01-01-00-00-03"];
  for (const f of old) {
    put(d, `backups/${f}/world/level.dat`, "");
    fs.truncateSync(path.join(root, f, "world", "level.dat"), 40 * MB); // 40MB짜리 백업 (실제 디스크는 안 씀)
  }
  put(d, "backups/2020-01-01-00-00-09.part/world/level.dat", "남은 찌꺼기");

  // 가짜 드라이브: 남은 공간 30MB + 지운 백업만큼 늘어남 (필요한 공간은 64MB 남짓)
  const freeSpace = async () => 30 * MB + 40 * MB * old.filter((f) => !fs.existsSync(path.join(root, f))).length;
  let pruned: string[] = [];
  const where = await backupWorlds(d, { keep: 5, freeSpace, onPruned: (n) => (pruned = n) });
  assert.ok(where);
  assert.deepEqual(pruned, ["2020-01-01-00-00-01"], "가장 오래된 것 하나만 지우면 충분");
  const list = await listBackups(root);
  assert.equal(list.length, 3);
  assert.ok(list.includes("2020-01-01-00-00-02") && list.includes(path.basename(where!)));
  assert.ok(!fs.existsSync(path.join(root, "2020-01-01-00-00-09.part")), "실패하다 남은 .part 폴더 정리");
  assert.equal(fmtBytes(5 * 1024 ** 3), "5.0GB");
  assert.equal(fmtBytes(300 * MB), "300MB");
});

test("월드 백업: 예전 백업을 다 지워도 모자라면 하나도 지우지 않고 이유를 알려 줌", async () => {
  const d = tmp();
  put(d, "world/level.dat", "x".repeat(1000));
  const root = path.join(d, "backups");
  for (const f of ["2020-01-01-00-00-01", "2020-01-01-00-00-02"]) put(d, `backups/${f}/world/level.dat`, "old");
  let pruned = false;
  await assert.rejects(
    backupWorlds(d, { keep: 3, freeSpace: async () => 1024, onPruned: () => (pruned = true) }),
    (e: any) => e instanceof AppError && e.key === "n.backupNoSpace" && e.hint?.key === "c.backupSpace" && !!e.vars.need,
  );
  assert.equal(pruned, false);
  assert.equal((await listBackups(root)).length, 2, "기존 백업은 그대로");
});

test("월드 백업: 다른 폴더에 두기 · 월드 안은 거절", async () => {
  const d = tmp();
  put(d, "world/level.dat", "x");
  const other = path.join(tmp(), "백업 모음");
  const where = await backupWorlds(d, { keep: 2, root: other });
  assert.ok(where && where.startsWith(other));
  assert.ok(!fs.existsSync(path.join(d, "backups")), "서버 폴더에는 만들지 않음");
  await assert.rejects(backupWorlds(d, { root: path.join(d, "world", "bk") }), (e: any) => e?.key === "n.backupInsideWorld");
});

test("설정: 백업 보관 개수·위치 저장", () => {
  const file = path.join(tmp(), "settings.json");
  const st = new Store(file);
  const { server } = st.add(tmp());
  assert.equal(server.backupKeep, 5);
  assert.equal(server.backupDir, undefined);
  st.update(server.id, { backupKeep: 99, backupDir: "D:\\Backups" });
  let again = new Store(file).get(server.id)!;
  assert.equal(again.backupKeep, 20, "최대 20개");
  assert.equal(again.backupDir, "D:\\Backups");
  st.update(server.id, { backupKeep: 0, backupDir: "" });
  again = new Store(file).get(server.id)!;
  assert.equal(again.backupKeep, 5);
  assert.equal(again.backupDir, undefined, "빈 값 = 기본 위치");
});

test("오류 원인 안내: 파일·네트워크·실행", () => {
  const nospace = Object.assign(new Error("ENOSPC: no space left on device, copyfile"), {
    code: "ENOSPC",
    path: "C:\\Users\\a\\OneDrive\\바탕 화면\\s\\world\\region\\r.0.0.mca",
    dest: "C:\\Users\\a\\OneDrive\\바탕 화면\\s\\backups\\x.part\\r.0.0.mca",
  });
  assert.equal(explainError(nospace)?.key, "c.noSpace");
  assert.equal(explainError(Object.assign(new Error("EBUSY"), { code: "EBUSY", path: "C:\\Users\\a\\OneDrive\\s\\world\\level.dat" }))?.key, "c.lockedOneDrive");
  assert.equal(explainError(Object.assign(new Error("EBUSY"), { code: "EBUSY", path: "D:\\s\\world\\level.dat" }))?.key, "c.locked");
  assert.equal(explainError(Object.assign(new Error("EPERM"), { code: "EPERM", path: "D:\\s\\x" }))?.key, "c.denied");
  assert.equal(explainError(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }))?.key, "c.offline");
  assert.equal(explainError(new Error("HTTP 404 https://x"))?.key, "c.httpBlocked");
  assert.equal(explainError(new Error("HTTP 503 https://x"))?.key, "c.httpServer");
  assert.equal(explainError(new Error("checksum mismatch: https://x"))?.key, "c.checksum");
  assert.equal(explainError(new Error("뭔지 모름")), undefined);
  assert.equal(explainSpawn(Object.assign(new Error("spawn"), { code: "ENOENT" }), "C:\\j\\java.exe")?.key, "c.spawnMissing");
  assert.ok(inOneDrive("C:\\Users\\a\\OneDrive - 회사\\서버"));
  assert.ok(!inOneDrive("D:\\Minecraft Servers\\x"));
});

test("크래시 원인 추측: 마지막 로그", () => {
  const L = (s: string) => s.split("\n");
  assert.equal(diagnoseLog(L("[12:00:00] [Server thread/WARN]: **** FAILED TO BIND TO PORT!\n[12:00:00] [Server thread/WARN]: The exception was: java.net.BindException: Address already in use: bind"), { port: 25570 })?.vars?.port, 25570);
  assert.equal(diagnoseLog(L("Exception in thread \"main\" java.lang.OutOfMemoryError: Java heap space"))?.key, "c.outOfMemory");
  assert.equal(diagnoseLog(L("Error occurred during initialization of VM\nCould not reserve enough space for 16777216KB object heap"))?.key, "c.heap");
  const old = diagnoseLog(L("Exception in thread \"main\" java.lang.UnsupportedClassVersionError: net/x/Main has been compiled by a more recent version of the Java Runtime (class file version 65.0), this version of the Java Runtime only recognizes class file versions up to 61.0"));
  assert.equal(old?.key, "c.javaTooOld");
  assert.equal(old?.vars?.java, 21);
  assert.equal(diagnoseLog(L("java.lang.IllegalArgumentException: Unsupported class file major version 65"))?.vars?.java, 21);
  const client = diagnoseLog(L([
    "[main/ERROR] [net.neoforged.fml.loading.RuntimeDistCleaner/DISTXFORM]: Attempted to load class net/minecraft/client/gui/screens/Screen for invalid dist DEDICATED_SERVER",
    "\tat TRANSFORMER/fancymenu@3.2.1/de.keksuccino.fancymenu.Foo.<init>(Foo.java:10)",
  ].join("\n")));
  assert.equal(client?.key, "c.clientModNamed");
  assert.equal(client?.vars?.mod, "fancymenu");
  const deps = diagnoseLog(L("Missing or unsupported mandatory dependencies:\n\tMod ID: 'cobblemon', Requested by: 'mega_showdown', Expected range: '[1.6,)', Actual version: '[MISSING]'"));
  assert.equal(deps?.key, "c.modDepsLine");
  assert.match(String(deps?.vars?.line), /cobblemon/);
  const mixin = diagnoseLog(L("org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered\nCaused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [create.mixins.json:FooMixin from mod create] from phase [DEFAULT] in config [create.mixins.json] FAILED during APPLY"));
  assert.equal(mixin?.key, "c.mixinNamed");
  assert.equal(mixin?.vars?.mod, "create");
  const report = diagnoseLog(L("[Server thread/ERROR]: Encountered an unexpected exception\njava.lang.NullPointerException: Cannot invoke \"x\"\n#@!@# Game crashed! Crash report saved to: #@!@# C:\\s\\crash-reports\\crash-2026-12-16_23.21.08-server.txt"));
  assert.equal(report?.key, "c.exceptionLine");
  assert.match(String(report?.vars?.report), /crash-2026-12-16/);
  assert.equal(diagnoseLog(L("[Server thread/INFO]: Done (3.2s)!\n[Server thread/INFO]: Stopping server")), undefined, "모르는 종료는 추측하지 않음");
});
