import { contextBridge, ipcRenderer, webUtils } from "electron";

const invoke = (ch: string) => (...a: unknown[]) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld("fur", {
  init: invoke("init"),
  addServer: invoke("add-server"),
  removeServer: invoke("remove-server"),
  updateServer: invoke("update-server"),
  select: invoke("select"),
  refresh: invoke("refresh"),
  javas: invoke("javas"),
  chooseJava: invoke("choose-java"),
  chooseBackupDir: invoke("choose-backup-dir"),
  start: invoke("start"),
  stop: invoke("stop"),
  restart: invoke("restart"),
  command: invoke("command"),
  acceptEula: invoke("accept-eula"),
  appSettings: invoke("app-settings"),
  open: invoke("open"),
  window: invoke("window"),
  quit: invoke("quit"),
  installUpdate: invoke("install-update"),
  /** 끌어다 놓은 폴더의 경로 */
  pathOf: (file: File) => webUtils.getPathForFile(file),
  on: (channel: string, fn: (data: unknown) => void) => {
    const allowed = ["phase", "lines", "players", "notice", "progress", "servers", "console-reset", "launcher-update", "confirm-close"];
    if (allowed.includes(channel)) ipcRenderer.on(channel, (_e, d) => fn(d));
  },
});
