/** Furnace: 개인용 서버팩 런처 (Electron 본체) */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from "electron";
import { autoUpdater } from "electron-updater";
import { AppError } from "./errors";
import { explainError, inOneDrive, rawMessage } from "./diagnose";
import { Detection, detectServer, requiredJava } from "./detect";
import { downloadJava, findJavas, inspectJavaExe, JavaInstall, pickJava } from "./java";
import { autoCommand, scriptCommand } from "./launch";
import { LaunchSpec, Notice, ProgressFn, ServerManager } from "./manager";
import { ServerConfig, Store } from "./store";
import { acceptEula, backupsDir, backupWorlds, eulaAccepted, serverPort, worldFolders } from "./world";

const APP_ID = "com.rtf3563.furnace";
app.setName("Furnace");
if (process.platform === "win32") app.setAppUserModelId(APP_ID); // Windows 알림에 필요

const LAUNCHER_CHECK_MS = 60 * 60_000;
const CONSOLE_KEEP = 2000;

const dataDir = () => app.getPath("userData");
const runtimeDir = () => path.join(dataDir(), "runtime");
let store: Store;
let win: BrowserWindow | null = null;
let allowQuit = false;
let launcherUpdate: string | null = null;
let consoleLines: string[] = [];
let consoleServer: string | undefined;
let lang: "ko" | "en" = "ko";

// ---- 본체 쪽 글자 (Windows 알림) ----
const T: Record<string, { ko: string; en: string }> = {
  crashLoopTitle: { ko: "{name} 서버가 멈췄습니다", en: "{name} stopped" },
  crashLoopBody: {
    ko: "10분 안에 3번 비정상 종료되어 자동 재시작을 멈췄습니다. 콘솔 로그를 확인하세요.",
    en: "It crashed 3 times within 10 minutes, so automatic restart was stopped. Check the console log.",
  },
  addTitle: { ko: "서버팩 폴더 고르기", en: "Choose a server pack folder" },
  javaTitle: { ko: "java.exe 고르기", en: "Choose java.exe" },
  backupTitle: { ko: "월드 백업을 둘 폴더 고르기", en: "Choose a folder for world backups" },
};
const msg = (k: string, vars: Record<string, string | number> = {}) =>
  (T[k]?.[lang] ?? k).replace(/\{(\w+)\}/g, (m, x) => (x in vars ? String(vars[x]) : m));

function resolveLang(): "ko" | "en" {
  const l = store.data.language;
  if (l === "ko" || l === "en") return l;
  return app.getLocale().toLowerCase().startsWith("ko") ? "ko" : "en";
}

// ---- 기록 파일 ----
const launcherLog = () => path.join(dataDir(), "logs", "launcher.log");
function logLine(text: string) {
  try {
    fs.mkdirSync(path.dirname(launcherLog()), { recursive: true });
    fs.appendFileSync(launcherLog(), `[${new Date().toISOString()}] ${text}\n`);
  } catch {}
}
function rotateLog() {
  try {
    const f = launcherLog();
    if (fs.existsSync(f) && fs.statSync(f).size > 2 * 1024 * 1024) fs.renameSync(f, f + ".old");
  } catch {}
}

// ---- 창으로 보내기 ----
const send = (channel: string, data?: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
};
let pendingLines: string[] = [];
let lineTimer: NodeJS.Timeout | null = null;
function flushLines() {
  if (lineTimer) clearTimeout(lineTimer);
  lineTimer = null;
  if (pendingLines.length) send("lines", pendingLines);
  pendingLines = [];
}
function pushLine(line: string) {
  consoleLines.push(line);
  if (consoleLines.length > CONSOLE_KEEP) consoleLines.splice(0, consoleLines.length - CONSOLE_KEEP);
  pendingLines.push(line);
  // 줄이 많이 쏟아져도 화면이 버벅이지 않게 묶어서 보냄
  lineTimer ??= setTimeout(flushLines, 80);
}

// ---- 서버 보기 (화면에 보낼 정보) ----
interface ServerView extends ServerConfig {
  det: Detection;
  needJava?: number;
  /** 지금 설정으로 쓸 Java (없으면 시작할 때 받음) */
  javaUse?: { major: number; exe: string; managed: boolean } | null;
  eula: boolean;
  port?: number;
  /** 지금 설정으로 백업이 들어갈 폴더 */
  backupsPath: string;
  /** 서버 폴더가 OneDrive 안에 있음 (동기화가 파일을 잡고 공간을 씀) */
  oneDrive: boolean;
}

function viewOf(s: ServerConfig, javas: JavaInstall[]): ServerView {
  const det = detectServer(s.dir);
  const needJava = requiredJava(det);
  let javaUse: ServerView["javaUse"] = null;
  if (s.java.mode === "path") {
    const j = inspectJavaExe(s.java.path);
    javaUse = j ? { major: j.major, exe: s.java.path, managed: false } : null;
  } else if (needJava) {
    const j = pickJava(javas, needJava);
    javaUse = j ? { major: j.major, exe: j.exe, managed: j.managed } : null;
  }
  return {
    ...s, det, needJava, javaUse, eula: eulaAccepted(s.dir), port: serverPort(s.dir),
    backupsPath: backupsDir(s.dir, s.backupDir), oneDrive: inOneDrive(s.dir),
  };
}
function views(): ServerView[] {
  const javas = findJavas(runtimeDir());
  return store.data.servers.map((s) => viewOf(s, javas));
}
function sendServers() {
  send("servers", { servers: views(), selected: store.data.selected });
}

// ---- 서버 준비 (Java · 백업 · 명령) ----
async function prepare(serverId: string, progress: ProgressFn, auto: boolean, notify: (n: Notice) => void): Promise<LaunchSpec> {
  const s = store.get(serverId);
  if (!s) throw new AppError("n.noServer");
  if (!fs.existsSync(s.dir)) throw new AppError("n.dirMissing", { dir: s.dir });
  if (!eulaAccepted(s.dir)) throw new AppError("n.eula");
  const det = detectServer(s.dir);
  const notices: Notice[] = [];

  // Java
  let javaExe: string | undefined;
  if (s.java.mode === "path") {
    if (!fs.existsSync(s.java.path)) throw new AppError("n.javaPathMissing", { path: s.java.path });
    javaExe = s.java.path;
  } else {
    let need = requiredJava(det);
    if (!need && s.launch === "auto") {
      need = 21;
      notices.push({ level: "warn", key: "n.javaGuess", vars: { major: need } });
    }
    if (need) {
      const found = pickJava(findJavas(runtimeDir()), need);
      if (found) javaExe = found.exe;
      else {
        notify({ level: "info", key: "n.javaDownloaded", vars: { major: need } });
        progress("label.java", 0, -1);
        javaExe = (await downloadJava(runtimeDir(), need, (d, t) => progress("label.java", d, t))).exe;
        sendServers();
      }
    }
  }

  // 실행 명령
  let cmd;
  if (s.launch === "script") {
    const script = s.script && fs.existsSync(path.join(s.dir, s.script)) ? s.script : det.scripts[0];
    if (!script) throw new AppError("n.noScript");
    cmd = scriptCommand(s, script, javaExe);
  } else {
    if (!det.target) throw new AppError(det.scripts.length ? "n.detectFailScript" : "n.detectFail");
    cmd = autoCommand(s, det, javaExe!);
  }

  // 켜기 전 월드 백업 (직접 시작할 때만)
  if (!auto) {
    progress("label.backup", 0, -1);
    try {
      const where = await backupWorlds(s.dir, {
        keep: s.backupKeep,
        root: s.backupDir,
        onProgress: (d, t) => progress("label.backup", d, t),
        onPruned: (names) => notices.push({ level: "warn", key: "n.backupPruned", vars: { n: names.length, names: names.join(", ") } }),
      });
      notices.push(where ? { level: "info", key: "n.backupDone", vars: { path: where } } : { level: "info", key: "n.noWorld" });
    } catch (e: any) {
      if (e instanceof AppError) throw e;
      throw new AppError("n.backupFail", { msg: rawMessage(e) }, explainError(e));
    }
  }

  logLine(`start ${s.name} (${det.loader} ${det.loaderVersion ?? ""}, mc ${det.minecraft ?? "?"}): ${cmd.command} ${cmd.args.join(" ")}`);
  return { ...cmd, serverId, notices, port: serverPort(s.dir) ?? 25565 };
}

const manager = new ServerManager({ prepare });

manager.on("line", pushLine);
manager.on("phase", (s) => send("phase", s));
manager.on("players", (p) => send("players", p));
manager.on("progress", (p) => send("progress", p));
manager.on("notice", (n) => {
  logLine(`${n.level} ${n.key} ${JSON.stringify(n.vars ?? {})}${n.hint ? ` → ${n.hint.key} ${JSON.stringify(n.hint.vars ?? {})}` : ""}`);
  flushLines(); // 콘솔 줄과 알림 순서가 뒤바뀌지 않게
  send("notice", n);
  if (n.key === "n.crashLoop") {
    win?.flashFrame(true);
    const name = store.get(manager.snapshot().serverId)?.name ?? "Minecraft";
    if (Notification.isSupported()) new Notification({ title: msg("crashLoopTitle", { name }), body: msg("crashLoopBody") }).show();
  }
});

// ---- 런처 자체 업데이트 (GitHub Releases) ----
function setupLauncherUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true; // 닫을 때 설치
  autoUpdater.on("update-available", (i) => send("launcher-update", { state: "downloading", version: i.version }));
  autoUpdater.on("update-downloaded", (i) => {
    launcherUpdate = i.version;
    send("launcher-update", { state: "ready", version: i.version });
  });
  autoUpdater.on("error", (e) => logLine(`launcher update error: ${e?.message ?? e}`));
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, LAUNCHER_CHECK_MS);
}

// ---- 창 ----
function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 760,
    minWidth: 1000,
    minHeight: 620,
    frame: false,
    backgroundColor: "#0f1115",
    title: "Furnace",
    icon: path.join(__dirname, "renderer", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  win.on("close", (e) => {
    if (allowQuit || !manager.active) return;
    e.preventDefault();
    send("confirm-close");
  });
  // Windows 종료·로그오프: 월드가 저장되도록 정지 명령부터
  win.on("session-end", () => {
    allowQuit = true;
    manager.shutdown();
  });
  win.on("focus", () => win?.flashFrame(false));
}

function wrap<T>(fn: (...a: any[]) => Promise<T> | T) {
  return async (_e: unknown, ...args: any[]) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e: any) {
      if (e instanceof AppError) return { ok: false, error: e.key, vars: e.vars, hint: e.hint };
      return { ok: false, error: rawMessage(e), hint: explainError(e) };
    }
  };
}

/** 켜져 있는 서버는 바꾸지 못하는 것들 */
function assertIdle(id?: string) {
  if (manager.active && (!id || manager.activeServer === id)) throw new AppError("err.running");
}

function registerIpc() {
  ipcMain.handle("window", (_e, action: "min" | "max" | "close") => {
    if (!win) return;
    if (action === "min") win.minimize();
    else if (action === "max") win.isMaximized() ? win.unmaximize() : win.maximize();
    else win.close();
  });

  ipcMain.handle("init", wrap(() => ({
    version: app.getVersion(),
    language: store.data.language,
    lang,
    totalMemoryMb: Math.floor(os.totalmem() / 1024 / 1024),
    servers: views(),
    selected: store.data.selected,
    snapshot: manager.snapshot(),
    lines: consoleLines,
    consoleServer,
    launcherUpdate,
  })));

  ipcMain.handle("add-server", wrap(async (dir?: string) => {
    if (!dir) {
      const r = await dialog.showOpenDialog(win!, { title: msg("addTitle"), properties: ["openDirectory"] });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new AppError("err.notFolder");
    const { server, existed } = store.add(dir);
    if (!manager.active) store.set({ selected: server.id });
    const det = detectServer(server.dir);
    // 자동으로 알아내지 못했는데 시작 파일이 있으면 그것으로
    if (!existed && !det.target && det.scripts.length) store.update(server.id, { launch: "script", script: det.scripts[0] });
    sendServers();
    return { id: server.id, existed };
  }));

  ipcMain.handle("remove-server", wrap((id: string) => {
    assertIdle(id);
    store.remove(id);
    sendServers();
  }));

  ipcMain.handle("update-server", wrap((id: string, patch: Partial<ServerConfig>) => {
    store.update(id, patch);
    sendServers();
  }));

  ipcMain.handle("select", wrap((id: string) => {
    if (manager.active && manager.activeServer !== id) throw new AppError("err.oneAtATime");
    store.set({ selected: id });
    sendServers();
  }));

  ipcMain.handle("refresh", wrap(() => sendServers()));

  ipcMain.handle("javas", wrap(() => findJavas(runtimeDir())));

  ipcMain.handle("choose-java", wrap(async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: msg("javaTitle"),
      properties: ["openFile"],
      filters: process.platform === "win32" ? [{ name: "java.exe", extensions: ["exe"] }] : [],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    let exe = r.filePaths[0];
    exe = exe.replace(/javaw\.exe$/i, "java.exe"); // 서버는 콘솔 프로그램으로
    const info = inspectJavaExe(exe);
    if (!info) throw new AppError("err.notJava");
    return info;
  }));

  ipcMain.handle("choose-backup-dir", wrap(async (id: string) => {
    const s = store.get(id);
    if (!s) throw new AppError("n.noServer");
    const r = await dialog.showOpenDialog(win!, {
      title: msg("backupTitle"),
      defaultPath: backupsDir(s.dir, s.backupDir),
      properties: ["openDirectory", "createDirectory"],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const dir = path.resolve(r.filePaths[0]);
    const inside = (w: string) => {
      const rel = path.relative(w, dir);
      return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    };
    if (worldFolders(s.dir).some(inside)) throw new AppError("n.backupInsideWorld", { path: dir });
    // 기본 위치를 고르면 기본으로 되돌림
    store.update(id, { backupDir: dir.toLowerCase() === backupsDir(s.dir).toLowerCase() ? "" : dir });
    sendServers();
    return dir;
  }));

  ipcMain.handle("start", wrap(async (id: string) => {
    const s = store.get(id);
    if (!s) throw new AppError("n.noServer");
    if (manager.active) throw new AppError("err.oneAtATime");
    if (!eulaAccepted(s.dir)) throw new AppError("n.eula");
    if (consoleServer !== id) {
      consoleLines = [];
      consoleServer = id;
      send("console-reset", id);
    }
    store.set({ selected: id });
    manager.start(id);
  }));
  ipcMain.handle("stop", wrap(() => manager.stop()));
  ipcMain.handle("restart", wrap(() => manager.restart()));
  ipcMain.handle("command", wrap((text: string) => {
    if (manager.command(text)) pushLine(`> ${text.trim()}`);
  }));
  ipcMain.handle("accept-eula", wrap((id: string) => {
    const s = store.get(id);
    if (!s) throw new AppError("n.noServer");
    acceptEula(s.dir);
    sendServers();
  }));

  ipcMain.handle("app-settings", wrap((patch: { language?: "auto" | "ko" | "en" }) => {
    if (patch.language) store.set({ language: patch.language });
    lang = resolveLang();
    return { language: store.data.language, lang };
  }));

  ipcMain.handle("open", wrap(async (what: string, arg?: string) => {
    if (what === "url") {
      if (arg?.startsWith("https://")) await shell.openExternal(arg);
      return;
    }
    if (what === "launcherLogs") {
      fs.mkdirSync(path.dirname(launcherLog()), { recursive: true });
      await shell.openPath(path.dirname(launcherLog()));
      return;
    }
    const s = store.get(arg);
    if (!s) throw new AppError("n.noServer");
    const target = { server: s.dir, backups: backupsDir(s.dir, s.backupDir), mods: path.join(s.dir, "mods"), logs: path.join(s.dir, "logs"), config: path.join(s.dir, "config") }[what];
    if (!target) return;
    if (!fs.existsSync(target)) {
      if (what === "backups") fs.mkdirSync(target, { recursive: true });
      else throw new AppError("err.noFolder");
    }
    await shell.openPath(target);
  }));

  ipcMain.handle("quit", wrap(async () => {
    await manager.shutdown();
    allowQuit = true;
    app.quit();
  }));

  ipcMain.handle("install-update", wrap(async () => {
    if (!launcherUpdate) return;
    const active = manager.activeServer;
    if (active) store.set({ resumeServer: active }); // 다시 켜지면 이어서 시작
    await manager.shutdown();
    allowQuit = true;
    autoUpdater.quitAndInstall(true, true);
  }));
}

// ---- 시작 ----
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    store = new Store(path.join(dataDir(), "settings.json"));
    lang = resolveLang();
    rotateLog();
    logLine(`Furnace ${app.getVersion()} started`);
    registerIpc();
    createWindow();
    if (app.isPackaged) setupLauncherUpdater();
    win!.webContents.once("did-finish-load", () => {
      // 런처 업데이트로 잠깐 껐던 서버 이어서 시작
      const resume = store.data.resumeServer;
      if (resume) {
        store.set({ resumeServer: undefined });
        const s = store.get(resume);
        if (s && eulaAccepted(s.dir)) {
          consoleServer = resume;
          manager.start(resume);
        }
      }
    });
  });

  app.on("before-quit", (e) => {
    if (allowQuit || !manager.active) return;
    e.preventDefault();
    send("confirm-close");
    win?.show();
  });
  app.on("window-all-closed", () => app.quit());
}
