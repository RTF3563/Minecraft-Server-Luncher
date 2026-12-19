import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { decodeLine, LaunchSpec, Notice, ServerManager } from "../manager";

// ---- 서버 관리 (가짜 서버 프로세스) ----
const FAKE = path.join(__dirname, "..", "..", "src", "test", "fake-server.js");

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "furnace-m-"));
  const log = path.join(dir, "cmds.txt");
  let mode = "normal";
  let failPrepare = false;
  const calls: string[] = [];
  const m = new ServerManager(
    {
      prepare: async (id, _p, auto): Promise<LaunchSpec> => {
        calls.push(`prepare:${id}:${auto ? "auto" : "manual"}`);
        if (failPrepare) throw new Error("no java");
        return { command: process.execPath, args: [FAKE], cwd: dir, serverId: id, script: false, port: 25570 };
      },
      spawn: (cmd, args, opts) => require("child_process").spawn(cmd, args, { ...opts, env: { ...process.env, FAKE_LOG: log, FAKE_MODE: mode } }),
    },
    { restartDelayMs: 50, crashWindowMs: 60_000, maxCrashes: 3, stopTimeoutMs: 5000, retryDelayMs: 50, maxRetries: 2 },
  );
  const notices: Notice[] = [];
  const lines: string[] = [];
  m.on("notice", (n) => notices.push(n));
  m.on("line", (l) => lines.push(l));
  return {
    m, notices, lines, calls,
    commands: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []),
    setMode: (x: string) => (mode = x),
    setFail: (x: boolean) => (failPrepare = x),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function until(fn: () => boolean, ms = 8000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error("시간 초과");
    await new Promise((r) => setTimeout(r, 20));
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("시작 · 접속자 · 명령어 · 정지하면 재시작 안 함 · 한 번에 한 서버", async () => {
  const h = harness();
  try {
    assert.equal(await h.m.start("a"), true);
    assert.equal(await h.m.start("b"), false, "켜져 있으면 다른 서버를 못 켬");
    await until(() => h.m.snapshot().phase === "running");
    assert.equal(h.m.snapshot().serverId, "a");
    h.m.command("join Steve");
    h.m.command("/join Alex");
    h.m.command("chat Bob"); // 채팅 "<Bob> Bob joined the game"은 접속으로 안 봄
    h.m.command("korean");
    await until(() => h.lines.some((l) => l.includes("안녕하세요")));
    await until(() => h.m.snapshot().players.length === 2);
    assert.deepEqual(h.m.snapshot().players, ["Alex", "Steve"]);
    await h.m.stop();
    assert.equal(h.m.snapshot().phase, "stopped");
    assert.deepEqual(h.m.snapshot().players, []);
    await wait(200);
    assert.equal(h.m.snapshot().phase, "stopped", "직접 정지 → 재시작 안 함");
    assert.ok(h.commands().includes("stop"));
    assert.deepEqual(h.calls, ["prepare:a:manual"]);
  } finally {
    await h.m.shutdown();
    h.cleanup();
  }
});

test("명령어 stop · 게임 안 /stop도 운영자 정지로 봄", async () => {
  const h = harness();
  try {
    await h.m.start("a");
    await until(() => h.m.snapshot().phase === "running");
    h.m.command("stop");
    await until(() => h.m.snapshot().phase === "stopped");
    await wait(200);
    assert.equal(h.m.snapshot().phase, "stopped");

    await h.m.start("a");
    await until(() => h.m.snapshot().phase === "running");
    h.m.command("opstop");
    await until(() => h.m.snapshot().phase === "stopped");
    await wait(200);
    assert.equal(h.m.snapshot().phase, "stopped");
    assert.ok(!h.notices.some((n) => n.key === "n.crashed"));
  } finally {
    await h.m.shutdown();
    h.cleanup();
  }
});

test("크래시 → 자동 재시작(백업 없이), 3번이면 멈추고 알림", async () => {
  const h = harness();
  try {
    h.setMode("crash-after-start");
    await h.m.start("a");
    await until(() => h.notices.some((n) => n.key === "n.crashLoop"));
    assert.equal(h.notices.filter((n) => n.key === "n.crashed").length, 2, "2번 재시작 후 3번째에 멈춤");
    assert.equal(h.m.snapshot().phase, "stopped");
    assert.equal(h.m.snapshot().halted, true);
    assert.deepEqual(h.calls, ["prepare:a:manual", "prepare:a:auto", "prepare:a:auto"], "재시작은 auto (백업 안 함)");

    // 고쳐진 뒤 직접 시작하면 다시 정상
    h.setMode("normal");
    await h.m.start("a");
    await until(() => h.m.snapshot().phase === "running");
    assert.equal(h.m.snapshot().halted, false);
  } finally {
    await h.m.shutdown();
    h.cleanup();
  }
});

test("재시작 버튼 · 준비 실패", async () => {
  const h = harness();
  try {
    await h.m.start("a");
    await until(() => h.m.snapshot().phase === "running");
    const pid = h.m.snapshot().pid;
    await h.m.restart();
    await until(() => h.m.snapshot().phase === "running");
    assert.notEqual(h.m.snapshot().pid, pid);
    assert.ok(!h.notices.some((n) => n.key === "n.crashed"));
    await h.m.stop();

    h.setFail(true);
    await h.m.start("a");
    assert.equal(h.m.snapshot().phase, "stopped", "직접 시작이 실패하면 다시 시도하지 않음");
    assert.ok(h.notices.some((n) => n.key === "n.prepareFail"));
  } finally {
    await h.m.shutdown();
    h.cleanup();
  }
});

test("시작 파일 끝의 pause에 키를 보내 끝냄", async () => {
  const h = harness();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "furnace-p-"));
  const script = path.join(dir, "pause.js");
  // 서버가 끝난 뒤 pause처럼 줄바꿈 없이 기다리다가 키가 오면 종료
  fs.writeFileSync(script, `
    process.stdout.write("[12:00:00] [Server thread/INFO]: Done (1.0s)! For help, type \\"help\\"\\n");
    let stopped = false;
    process.stdin.on("data", (d) => {
      if (!stopped && d.toString().startsWith("stop")) {
        stopped = true;
        process.stdout.write("[12:00:01] [Server thread/INFO]: Stopping the server\\n");
        setTimeout(() => process.stdout.write("계속하려면 아무 키나 누르십시오 . . . "), 30);
      } else if (stopped) process.exit(0);
    });
  `);
  const m = new ServerManager({
    prepare: async (id) => ({ command: process.execPath, args: [script], cwd: dir, serverId: id, script: true }),
  });
  try {
    await m.start("s");
    await until(() => m.snapshot().phase === "running");
    await m.stop();
    assert.equal(m.snapshot().phase, "stopped");
  } finally {
    await m.shutdown();
    h.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("콘솔 글자: UTF-8 · CP949", () => {
  assert.equal(decodeLine(Buffer.from("안녕", "utf8")), "안녕");
  assert.equal(decodeLine(Buffer.from([0xbe, 0xc8, 0xb3, 0xe7])), "안녕");
});

test("크래시 알림에 원인 추측을 같이 붙임 (포트가 이미 쓰이는 중)", async () => {
  const h = harness();
  try {
    h.setMode("bind-fail");
    await h.m.start("a");
    await until(() => h.notices.some((n) => n.key === "n.crashLoop"));
    const crashed = h.notices.find((n) => n.key === "n.crashed");
    assert.equal(crashed?.hint?.key, "c.portInUse");
    assert.equal(crashed?.hint?.vars?.port, 25570);
    assert.equal(h.notices.find((n) => n.key === "n.crashLoop")?.hint?.key, "c.portInUse");
  } finally {
    await h.m.shutdown();
    h.cleanup();
  }
});

test("준비 실패: 원인을 모르는 오류는 원래 메시지만", async () => {
  const h = harness();
  try {
    h.setFail(true);
    await h.m.start("a");
    await until(() => h.m.snapshot().phase === "stopped");
    const n = h.notices.find((x) => x.key === "n.prepareFail");
    assert.equal(n?.vars?.msg, "no java");
    assert.equal(n?.hint, undefined);
  } finally {
    await h.m.shutdown();
    h.cleanup();
  }
});
