"use strict";
const $ = (id) => document.getElementById(id);
const MAX_LINES = 2000;

const ui = {
  version: "",
  language: "auto",
  totalMemoryMb: 8192,
  servers: [],
  selected: null,
  snap: { phase: "stopped", players: [], halted: false },
  lines: [],
  consoleServer: null,
  javas: [],
  progress: null, // { label, done, total }
  launcherUpdate: null,
  history: [],
  historyPos: -1,
};

const sel = () => ui.servers.find((s) => s.id === ui.selected) || null;
const byId = (id) => ui.servers.find((s) => s.id === id) || null;
const ALIVE = ["starting", "running", "stopping"];
const isActive = () => ui.snap.phase !== "stopped";

let toastTimer;
function toast(msg, ms = 7000) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => (el.hidden = true), ms);
}
function showError(r) {
  const main = has(r.error) ? t(r.error, r.vars || {}) : r.error;
  const hint = hintText(r.hint);
  toast(hint ? `${main}\n↳ ${hint}` : main, hint ? 0 : 10000);
}
async function call(fn, ...args) {
  const r = await fn(...args);
  if (!r.ok) showError(r);
  return r;
}

// ---- 글자 도우미 ----
function loaderName(det) {
  if (det.loader === "paper" && det.variant) return det.variant[0].toUpperCase() + det.variant.slice(1);
  return t(`loader.${det.loader}`);
}
function kindText(s) {
  if (s.det.missing) return t("kind.missing");
  const parts = [loaderName(s.det) + (s.det.loaderVersion ? ` ${s.det.loaderVersion}` : "")];
  if (s.det.minecraft) parts.push(`Minecraft ${s.det.minecraft}`);
  return parts.join(" · ");
}
const gb = (mb) => `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)}GB`;
function fmtDuration(ms) {
  const s = Math.floor(ms / 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
function javaWhere(j) {
  return t(j.managed ? "info.javaManaged" : "info.javaSystem");
}

// ---- 콘솔 ----
const consoleEl = $("console");
function lineClass(line) {
  if (line.startsWith("> ")) return "me";
  if (/\/(ERROR|FATAL)\]|Exception|^\s+at /.test(line)) return "error";
  if (/\/WARN\]/.test(line)) return "warn";
  if (/(\]:|\))\s[A-Za-z0-9_.]{1,16} joined the game\s*$/.test(line)) return "join";
  if (/(\]:|\))\s[A-Za-z0-9_.]{1,16} left the game\s*$/.test(line)) return "leave";
  return "";
}
function domLines(items) {
  const atBottom = consoleEl.scrollHeight - consoleEl.scrollTop - consoleEl.clientHeight < 40;
  consoleEl.querySelector(".placeholder")?.remove();
  const frag = document.createDocumentFragment();
  for (const it of items) {
    const div = document.createElement("div");
    div.textContent = it.text;
    const c = it.cls ?? lineClass(it.text);
    if (c) div.className = c;
    frag.appendChild(div);
  }
  consoleEl.appendChild(frag);
  while (consoleEl.childElementCount > MAX_LINES) consoleEl.firstElementChild.remove();
  if (atBottom) consoleEl.scrollTop = consoleEl.scrollHeight;
}
function pushLines(items) {
  ui.lines.push(...items);
  if (ui.lines.length > MAX_LINES) ui.lines.splice(0, ui.lines.length - MAX_LINES);
  if (ui.consoleServer === ui.selected) domLines(items);
}
/** 고른 서버의 콘솔을 다시 그림 (다른 서버 로그면 비워 둠) */
function redrawConsole() {
  consoleEl.innerHTML = "";
  if (ui.consoleServer === ui.selected && ui.lines.length) {
    domLines(ui.lines);
    consoleEl.scrollTop = consoleEl.scrollHeight;
    return;
  }
  const div = document.createElement("div");
  div.className = "placeholder muted";
  div.textContent = t("console.empty");
  consoleEl.appendChild(div);
}
function showNotice(n) {
  const main = t(n.key, n.vars || {});
  const hint = hintText(n.hint);
  const items = [{ text: `[Furnace] ${main}`, cls: `fur ${n.level}` }];
  if (hint) items.push({ text: `  ↳ ${hint}`, cls: "fur hint" });
  pushLines(items);
  // 원인 안내가 붙은 알림은 읽을 수 있게 닫을 때까지 둠
  if (n.level === "error" || n.level === "warn") toast(hint ? `${main}\n↳ ${hint}` : main, n.level === "error" || hint ? 0 : 8000);
}

// ---- 그리기 ----
function phaseLabel(s) {
  if (s.phase === "stopped" && s.halted) return t("phase.halted");
  return t(`phase.${s.phase}`);
}

function renderList() {
  const list = $("server-list");
  list.innerHTML = "";
  for (const s of ui.servers) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = "server-item" + (s.id === ui.selected ? " selected" : "");
    const running = isActive() && ui.snap.serverId === s.id;
    btn.disabled = isActive() && ui.snap.serverId !== s.id;
    const dot = document.createElement("span");
    dot.className = "dot" + (running ? (ui.snap.phase === "running" ? " on" : " busy") : s.det.missing ? " bad" : "");
    const text = document.createElement("span");
    text.className = "item-text";
    const name = document.createElement("span");
    name.className = "item-name";
    name.textContent = s.name;
    const kind = document.createElement("span");
    kind.className = "item-kind";
    kind.textContent = s.det.missing ? t("kind.missing") : [loaderName(s.det), s.det.minecraft].filter(Boolean).join(" · ");
    text.append(name, kind);
    btn.append(dot, text);
    btn.title = s.dir;
    btn.addEventListener("click", async () => {
      if (s.id === ui.selected) return;
      const r = await call(window.fur.select, s.id);
      if (r.ok) {
        ui.selected = s.id;
        renderAll();
      }
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
  const langName = { auto: t("lang.auto"), ko: "한국어", en: "English" }[ui.language];
  $("lang-btn").textContent = t("langBtn", { v: langName });
}

function javaFact(s) {
  if (s.java.mode === "path") return s.javaUse ? `Java ${s.javaUse.major}` : "?";
  if (s.javaUse) return `Java ${s.javaUse.major}`;
  if (s.needJava) return `Java ${s.needJava}`;
  return "-";
}

function renderStage() {
  const s = sel();
  $("empty").hidden = ui.servers.length > 0;
  $("stage").hidden = !s;
  if (!s) return;
  const mine = ui.snap.serverId === s.id;
  const snap = mine ? ui.snap : { phase: "stopped", players: [], halted: false };
  $("server-name").textContent = s.name;
  $("server-kind").textContent = kindText(s);
  $("fact-state").textContent = phaseLabel(snap);
  $("state-dot").className = "dot" + (snap.phase === "running" ? " on" : snap.phase === "stopped" ? (snap.halted ? " bad" : "") : " busy");
  $("fact-java").textContent = javaFact(s);
  $("fact-memory").textContent = s.launch === "script" ? t("fact.script") : gb(s.memoryMb);
  $("fact-port").textContent = String(s.port ?? 25565);

  // 서버 정보
  const info = $("info");
  info.innerHTML = "";
  const row = (k, v, cls) => {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    if (cls) dd.className = cls;
    info.append(dt, dd);
  };
  row(t("info.launch"), s.launch === "script" ? t("info.launchScript", { f: s.script || s.det.scripts[0] || "-" }) : t("info.launchAuto"));
  let java;
  let bad = false;
  if (s.java.mode === "path") {
    java = s.javaUse ? t("info.javaHave", { n: s.javaUse.major, where: t("info.javaCustom") }) : t("info.javaBad");
    bad = !s.javaUse;
  } else if (s.javaUse) java = t("info.javaHave", { n: s.javaUse.major, where: javaWhere(s.javaUse) });
  else if (s.needJava) java = t("info.javaWill", { n: s.needJava });
  else java = s.launch === "script" ? "-" : t("info.javaUnknown");
  row(t("info.java"), java, bad ? "bad" : "");
  row(t("info.backup"), t("info.backupText", { n: s.backupKeep, where: s.backupDir || t("info.backupDefault") }));
  if (s.oneDrive) row(t("info.warn"), t("info.oneDrive"), "warn");
  row(t("info.crash"), t("info.crashText"));
}

function renderPlayers() {
  const list = $("players");
  const s = sel();
  const mine = s && ui.snap.serverId === s.id;
  const players = mine ? ui.snap.players || [] : [];
  $("players-title").textContent = t("players.title", { n: players.length });
  list.innerHTML = "";
  if (players.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-li";
    li.textContent = mine && ui.snap.phase === "running" ? t("players.empty") : t("players.off");
    list.appendChild(li);
    return;
  }
  for (const name of players) {
    const li = document.createElement("li");
    const img = document.createElement("img");
    img.alt = "";
    img.src = `https://mc-heads.net/avatar/${encodeURIComponent(name)}/24`;
    img.onerror = () => (img.style.visibility = "hidden");
    const span = document.createElement("span");
    span.textContent = name;
    li.append(img, span);
    list.appendChild(li);
  }
}

function renderButtons() {
  const s = sel();
  const p = ui.snap.phase;
  const mine = s && ui.snap.serverId === s.id;
  $("start").disabled = !s || p !== "stopped" || s.det.missing;
  $("stop").disabled = !mine || p === "stopped" || p === "stopping";
  $("restart").disabled = !mine || !(p === "running" || p === "starting");
  $("settings-open").disabled = !s;
  const alive = mine && ALIVE.includes(p);
  $("cmd").disabled = !alive;
  $("cmd-send").disabled = !alive;
  $("add-server").disabled = false;
}

function renderProgress() {
  const fill = $("bar-fill");
  const pr = ui.progress;
  const s = sel();
  if (pr && pr.total < 0) {
    fill.style.width = "0%";
    $("progress-text").textContent = t(pr.label);
    return;
  }
  if (pr && pr.total > 0) {
    fill.style.width = `${Math.min(100, (pr.done / pr.total) * 100)}%`;
    const amount = pr.label === "label.java"
      ? `${Math.round(pr.done / 1048576)}/${Math.round(pr.total / 1048576)}MB`
      : `${pr.done}/${pr.total}`;
    $("progress-text").textContent = `${t(pr.label)} ${amount}`;
    return;
  }
  const p = ui.snap.phase;
  if (isActive() && s && ui.snap.serverId !== s.id) {
    fill.style.width = "0%";
    $("progress-text").textContent = t("progress.other", { name: byId(ui.snap.serverId)?.name ?? "?" });
    return;
  }
  fill.style.width = p === "running" ? "100%" : "0%";
  $("progress-text").textContent = p === "running" ? t("progress.running") : p === "stopped" ? t("progress.stopped") : phaseLabel(ui.snap);
}

function renderUptime() {
  const s = ui.snap;
  $("uptime").textContent = s.phase === "running" && s.startedAt && s.serverId === ui.selected ? t("uptime", { t: fmtDuration(Date.now() - s.startedAt) }) : "";
}

// ---- 서버 설정 화면 ----
function javaOptions() {
  return [{ mode: "auto" }, ...ui.javas.map((j) => ({ mode: "path", path: j.exe, j }))];
}
function renderSettings() {
  const s = sel();
  if (!s || $("settings").hidden) return;
  $("settings-title").textContent = t("settings.title", { name: s.name });
  if (document.activeElement !== $("set-name")) $("set-name").value = s.name;
  if (document.activeElement !== $("jvm")) $("jvm").value = s.jvmArgs;

  const script = s.launch === "script";
  $("launch-btn").textContent = t(script ? "settings.launchScript" : "settings.launchAuto");
  const sc = s.script && s.det.scripts.includes(s.script) ? s.script : s.det.scripts[0];
  $("script-btn").textContent = sc ? t("settings.script", { f: sc }) : t("settings.scriptNone");
  $("script-btn").disabled = !script || s.det.scripts.length < 2;
  $("launch-hint").textContent = t(script ? "settings.launchHintScript" : "settings.launchHintAuto");

  if (s.java.mode === "path") {
    const j = ui.javas.find((x) => x.exe.toLowerCase() === s.java.path.toLowerCase()) || (s.javaUse ? { major: s.javaUse.major, managed: false } : null);
    $("java-btn").textContent = j ? t("settings.javaPick", { n: j.major, where: javaWhere(j) }) : t("settings.javaPick", { n: "?", where: t("info.javaBad") });
    $("java-hint").textContent = s.java.path;
  } else {
    $("java-btn").textContent = s.needJava ? t("settings.javaAuto", { n: s.needJava }) : t("settings.javaAutoUnknown");
    $("java-hint").textContent = t(!s.needJava && script ? "settings.javaHintScript" : "settings.javaHintAuto");
  }

  const mem = $("mem");
  mem.max = String(Math.max(4096, Math.floor((ui.totalMemoryMb * 0.85) / 512) * 512));
  if (document.activeElement !== mem) mem.value = String(s.memoryMb);
  mem.disabled = script;
  $("mem-slider").classList.toggle("disabled", script);
  $("jvm").disabled = script;
  updateMem();

  const keep = $("keep");
  if (document.activeElement !== keep) keep.value = String(s.backupKeep);
  updateKeep();
  $("backup-dir").textContent = s.backupsPath;
  $("backup-dir").title = s.backupsPath;
  $("backup-reset").disabled = !s.backupDir;
  $("backup-hint").textContent = t(s.backupDir ? "settings.backupHintCustom" : "settings.backupHintDefault");

  $("set-dir").textContent = s.dir;
  $("set-dir").title = s.dir;
  const d = s.det;
  let detect;
  if (d.missing) detect = t("kind.missing");
  else if (d.target || d.loader !== "unknown") {
    detect = t("settings.detect", { loader: loaderName(d), lv: d.loaderVersion ? ` ${d.loaderVersion}` : "", mc: d.minecraft ?? "?", java: s.needJava ?? "?" });
    if (d.target) detect += ` · ${t("settings.detectTarget", { t: d.target.kind === "jar" ? d.target.jar : "@" + d.target.argsFile })}`;
  } else detect = t(script ? "settings.detectNoneScript" : "settings.detectNone");
  $("detect-text").textContent = detect;
  const locked = isActive() && ui.snap.serverId === s.id;
  $("remove-btn").disabled = locked;
}

function sliderPos(m) {
  const pos = (Number(m.value) - Number(m.min)) / (Number(m.max) - Number(m.min) || 1);
  m.parentElement.style.setProperty("--pos", String(pos));
}
function updateMem() {
  const m = $("mem");
  $("mem-out").textContent = gb(Number(m.value));
  sliderPos(m);
}
function updateKeep() {
  const m = $("keep");
  $("keep-out").textContent = t("settings.backupKeepN", { n: m.value });
  sliderPos(m);
}

function renderLauncherUpdate(u) {
  if (!u) return;
  const key = { downloading: "launcher.downloading", ready: "launcher.ready" }[u.state];
  if (!key) return;
  $("update-text").textContent = t(key, { v: u.version ? `v${u.version}` : "" });
  $("update-install").hidden = u.state !== "ready";
  $("update-banner").hidden = false;
}

function renderAll() {
  applyStatic();
  $("launcher-version").textContent = t("settings.version", { v: ui.version });
  renderList();
  renderStage();
  renderPlayers();
  renderButtons();
  renderProgress();
  renderUptime();
  renderSettings();
  renderLauncherUpdate(ui.launcherUpdate);
  redrawConsole();
}

async function updateServer(patch) {
  const s = sel();
  if (!s) return;
  await call(window.fur.updateServer, s.id, patch);
}

// ---- 동작 ----
document.querySelectorAll("[data-win]").forEach((b) => b.addEventListener("click", () => window.fur.window(b.dataset.win)));

async function addServer(dir) {
  const r = await call(window.fur.addServer, dir);
  if (r.ok && r.data) {
    if (r.data.existed) toast(t("added.existed"), 4000);
    if (!isActive()) ui.selected = r.data.id;
  }
}
$("add-server").addEventListener("click", () => addServer());
$("empty-add").addEventListener("click", () => addServer());

$("lang-btn").addEventListener("click", async () => {
  const order = ["auto", "ko", "en"];
  const next = order[(order.indexOf(ui.language) + 1) % order.length];
  const r = await call(window.fur.appSettings, { language: next });
  if (!r.ok) return;
  ui.language = r.data.language;
  setUiLang(r.data.lang);
  renderAll();
});

let eulaFor = null;
async function doStart() {
  const s = sel();
  if (!s) return;
  if (!s.eula) {
    eulaFor = s.id;
    $("eula-body").textContent = t("eula.body", { name: s.name });
    $("eula").hidden = false;
    return;
  }
  const r = await window.fur.start(s.id);
  if (!r.ok) {
    if (r.error === "n.eula") {
      s.eula = false;
      return doStart();
    }
    showError(r);
  }
}
$("start").addEventListener("click", doStart);
$("stop").addEventListener("click", () => window.fur.stop());
$("restart").addEventListener("click", () => window.fur.restart());

$("cmd-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("cmd");
  const text = input.value.trim();
  if (!text) return;
  ui.history.push(text);
  if (ui.history.length > 50) ui.history.shift();
  ui.historyPos = -1;
  input.value = "";
  await window.fur.command(text);
});
$("cmd").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  const h = ui.history;
  if (!h.length) return;
  e.preventDefault();
  if (ui.historyPos === -1) ui.historyPos = h.length;
  ui.historyPos = Math.max(0, Math.min(h.length, ui.historyPos + (e.key === "ArrowUp" ? -1 : 1)));
  $("cmd").value = h[ui.historyPos] ?? "";
});

// EULA
$("eula-read").addEventListener("click", () => window.fur.open("url", "https://aka.ms/MinecraftEULA"));
$("eula-cancel").addEventListener("click", () => ($("eula").hidden = true));
$("eula-accept").addEventListener("click", async () => {
  const id = eulaFor;
  const r = await call(window.fur.acceptEula, id);
  if (!r.ok) return;
  $("eula").hidden = true;
  const s = byId(id);
  if (s) s.eula = true;
  if (id === ui.selected) doStart();
});

// 확인 대화 상자
let confirmAction = null;
function ask(title, body, ok, action) {
  $("confirm-title").textContent = title;
  $("confirm-body").textContent = body;
  $("confirm-ok").textContent = ok;
  $("confirm-ok").disabled = false;
  confirmAction = action;
  $("confirm").hidden = false;
}
$("confirm-cancel").addEventListener("click", () => ($("confirm").hidden = true));
$("confirm-ok").addEventListener("click", async () => {
  $("confirm-ok").disabled = true;
  const a = confirmAction;
  confirmAction = null;
  if (a) await a();
  $("confirm").hidden = true;
});

// 서버 설정
async function openSettings() {
  if (!sel()) return;
  $("settings").hidden = false;
  const r = await window.fur.javas();
  if (r.ok) ui.javas = r.data;
  renderSettings();
}
$("settings-open").addEventListener("click", openSettings);
$("settings-close").addEventListener("click", () => ($("settings").hidden = true));
$("set-name").addEventListener("change", () => {
  const v = $("set-name").value.trim();
  if (v) updateServer({ name: v });
});
$("launch-btn").addEventListener("click", () => {
  const s = sel();
  if (!s) return;
  if (s.launch === "auto") updateServer({ launch: "script", script: s.script || s.det.scripts[0] });
  else updateServer({ launch: "auto" });
});
$("script-btn").addEventListener("click", () => {
  const s = sel();
  const list = s?.det.scripts ?? [];
  if (list.length < 2) return;
  const cur = list.indexOf(s.script);
  updateServer({ script: list[(cur + 1) % list.length] });
});
$("java-btn").addEventListener("click", () => {
  const s = sel();
  if (!s) return;
  const opts = javaOptions();
  const cur = s.java.mode === "auto" ? 0 : opts.findIndex((o) => o.mode === "path" && o.path.toLowerCase() === s.java.path.toLowerCase());
  const next = opts[(cur + 1) % opts.length];
  updateServer({ java: next.mode === "auto" ? { mode: "auto" } : { mode: "path", path: next.path } });
});
$("java-browse").addEventListener("click", async () => {
  const r = await call(window.fur.chooseJava);
  if (r.ok && r.data) {
    if (!ui.javas.some((j) => j.exe.toLowerCase() === r.data.exe.toLowerCase())) ui.javas.push(r.data);
    updateServer({ java: { mode: "path", path: r.data.exe } });
  }
});
$("mem").addEventListener("input", updateMem);
$("mem").addEventListener("change", () => updateServer({ memoryMb: Number($("mem").value) }));
$("jvm").addEventListener("change", () => updateServer({ jvmArgs: $("jvm").value.trim() }));
$("keep").addEventListener("input", updateKeep);
$("keep").addEventListener("change", () => updateServer({ backupKeep: Number($("keep").value) }));
$("backup-choose").addEventListener("click", () => {
  const s = sel();
  if (s) call(window.fur.chooseBackupDir, s.id);
});
$("backup-reset").addEventListener("click", () => updateServer({ backupDir: "" }));
$("redetect").addEventListener("click", async () => {
  await call(window.fur.refresh);
  const r = await window.fur.javas();
  if (r.ok) ui.javas = r.data;
  renderSettings();
});
document.querySelectorAll("[data-open]").forEach((b) =>
  b.addEventListener("click", () => call(window.fur.open, b.dataset.open, ui.selected)),
);
$("remove-btn").addEventListener("click", () => {
  const s = sel();
  if (!s) return;
  ask(t("remove.title", { name: s.name }), t("remove.body"), t("remove.ok"), async () => {
    const r = await call(window.fur.removeServer, s.id);
    if (r.ok) $("settings").hidden = true;
  });
});
$("update-install").addEventListener("click", () => window.fur.installUpdate());

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    $("settings").hidden = true;
    $("eula").hidden = true;
    $("confirm").hidden = true;
    $("toast").hidden = true;
  }
});
// 알림 상자: 클릭하면 닫힘 (글자를 드래그해 복사할 때는 그대로)
$("toast").addEventListener("click", () => {
  if (!window.getSelection()?.toString()) $("toast").hidden = true;
});

// 폴더 끌어다 놓기
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
document.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  $("drop").hidden = false;
});
document.addEventListener("dragover", (e) => {
  if (hasFiles(e)) e.preventDefault();
});
document.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $("drop").hidden = true;
});
document.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  $("drop").hidden = true;
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  const p = window.fur.pathOf(f);
  if (p) addServer(p);
});

// ---- 본체에서 오는 소식 ----
window.fur.on("phase", (s) => {
  ui.snap = s;
  if (s.serverId && isActive()) ui.consoleServer = s.serverId;
  renderStage();
  renderPlayers();
  renderButtons();
  renderProgress();
  renderUptime();
  renderList();
});
window.fur.on("lines", (lines) => pushLines(lines.map((text) => ({ text }))));
window.fur.on("console-reset", (id) => {
  ui.lines = [];
  ui.consoleServer = id;
  redrawConsole();
});
window.fur.on("players", (p) => {
  ui.snap = { ...ui.snap, players: p };
  renderPlayers();
});
window.fur.on("notice", showNotice);
window.fur.on("progress", (p) => {
  ui.progress = p.total !== 0 ? p : null;
  renderProgress();
});
window.fur.on("servers", (d) => {
  const prevSel = ui.selected;
  ui.servers = d.servers;
  ui.selected = d.selected && byId(d.selected) ? d.selected : ui.servers[0]?.id ?? null;
  renderList();
  renderStage();
  renderPlayers();
  renderButtons();
  renderProgress();
  renderSettings();
  if (prevSel !== ui.selected) redrawConsole();
});
window.fur.on("launcher-update", (u) => {
  ui.launcherUpdate = u;
  renderLauncherUpdate(u);
});
window.fur.on("confirm-close", () => {
  ask(t("close.title"), t("close.body"), t("close.ok"), () => window.fur.quit());
});

setInterval(renderUptime, 1000);

// ---- 시작 ----
(async () => {
  const r = await window.fur.init();
  if (!r.ok) return toast(r.error, 0);
  const d = r.data;
  setUiLang(d.lang);
  ui.version = d.version;
  ui.language = d.language;
  ui.totalMemoryMb = d.totalMemoryMb;
  ui.servers = d.servers;
  ui.selected = d.selected && d.servers.some((s) => s.id === d.selected) ? d.selected : d.servers[0]?.id ?? null;
  ui.snap = d.snapshot;
  ui.consoleServer = d.consoleServer ?? null;
  ui.lines = d.lines.map((text) => ({ text }));
  if (d.launcherUpdate) ui.launcherUpdate = { state: "ready", version: d.launcherUpdate };
  renderAll();
})();
