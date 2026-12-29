// Exercise a long-lived stdio MCP against synthetic engine replies. No sockets,
// engine processes, plugin installs or user sessions are involved.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { codexRegistration } from "../../plugin/src/engine.ts";
import { red, sampleSessions, THREAD } from "./testfixtures.ts";

// Keep the real probe, version comparison, registration, and timer callbacks.
// A malformed engine version makes the comparison reject before the next tick.
const engine = "data:text/javascript," + encodeURIComponent(`
  import childProcess from "node:child_process";
  import { EventEmitter } from "node:events";
  import http from "node:http";
  import { syncBuiltinESMExports } from "node:module";
  import net from "node:net";
  import { Readable } from "node:stream";
  import { mock } from "node:test";
  import { setImmediate } from "node:timers/promises";
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let health, started;
  const clients = new Set();
  mock.method(childProcess, "spawn", (exe, args) => {
    if (!started || exe !== process.execPath || !args.at(-3).endsWith("proxy.ts") ||
        args.at(-2) !== "--port" || args.at(-1) !== process.env.CAM_ENGINE_PORT)
      throw Error("unexpected engine launch");
    const child = Object.assign(new EventEmitter(), { pid: started.pid, unref() {} });
    if (started.exit) queueMicrotask(() => child.emit("exit", 1));
    else health = started;
    return child;
  });
  syncBuiltinESMExports();
  mock.method(net, "connect", () => {
    const socket = new net.Socket();
    queueMicrotask(() => socket.emit("error", new Error("port free")));
    return socket;
  });
  const locale = Intl.DateTimeFormat;
  mock.method(Intl, "DateTimeFormat", (...args) => {
    if (health?.badLocale) throw Error("private locale details");
    return locale(...args);
  });
  mock.method(http, "request", (opts, reply) => {
    clients.add(opts.headers["x-cam-client"] + "@" + opts.port + opts.path);
    const req = new EventEmitter();
    req.end = () => {
      if (!health) return req.emit("error", new Error("port free"));
      const body = JSON.stringify({ ok: true, service: "codex-attachment-manager",
        dataDirId: opts.headers["x-cam-data-dir-id"], port: opts.port, ...health });
      reply(Object.assign(Readable.from([Buffer.from(body)]), { statusCode: health.busy ? 503 : 200 }));
    };
    return req;
  });
  process.on("message", async next => {
    health = next.health;
    started = next.started;
    clients.clear();
    mock.timers.tick(3000);
    await setImmediate();
    if (started) {
      mock.timers.tick(150);
      await setImmediate();
    }
    process.send({ launches: childProcess.spawn.mock.callCount(), clients: [...clients] });
  });
`);

const plugin = fileURLToPath(new URL("../../plugin/", import.meta.url));
const port = 17893;

function mcp(host: string, home: string, dataRoot: string, cache = plugin, disabled = false) {
  const child = spawn(process.execPath, ["--unhandled-rejections=strict", "--import", engine, join(cache, "src", "plugin-server.ts")], {
    cwd: home, windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"],
    env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: home, CAM_DATA_DIR: dataRoot,
      CAM_ENGINE_PORT: String(port), CAM_HOST: host, CAM_NO_ENGINE: disabled ? "1" : "0", CAM_ENGINE_START: "child",
      CLAUDE_CONFIG_DIR: join(home, "claude"), CAM_AUTO_UPDATE: "0", CAM_VIDEO_TRIAL: "0",
      CAM_LANG: "", LC_ALL: "C", LC_MESSAGES: "C", LANG: "C" },
  });
  let stderr = "";
  child.stderr!.on("data", chunk => { stderr += chunk; });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
  let id = 0;
  async function rpc(method: string, params?: object | null) {
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const line = await lines.next();
    assert.ok(!line.done, stderr);
    const message = JSON.parse(line.value);
    assert.equal(message.id, id);
    return message;
  }
  async function check(health: object | null, launches = 0, started?: object) {
    const reply = once(child, "message");
    child.send({ health, started });
    const clients = disabled ? [] : [`${host}@${port}/__cam/health`];
    assert.deepEqual((await Promise.race([reply, closed]))[0], { launches, clients }, stderr);
  }
  const log = () => readFileSync(join(dataRoot, "plugin-server.jsonl"), "utf8");
  const events = (name: string) => log().trim().split("\n").map(s => JSON.parse(s)).filter(e => e.event === name);
  async function close() {
    child.stdin!.end();
    await closed;
    assert.equal(child.exitCode, 0, stderr);
    assert.equal(events("stdin-closed").length, 1);
  }
  return { rpc, check, log, events, close };
}

test("Codex MCP survives rejected probes, cache removal and a new engine needing registration", { timeout: 20_000 }, async t => {
  const { sessionsDir, dataRoot } = sampleSessions();
  const home = dirname(sessionsDir), cache = join(home, "plugin-cache");
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  for (const file of ["package.json", ".codex-plugin", "src"]) cpSync(join(plugin, file), join(cache, file), { recursive: true });
  writeSelection({ threadId: THREAD, unchecked: {}, auto: true, autoAt: "2026-10-06T10:00:00Z",
    autoSince: "2026-10-06T10:00:00Z" }, join(dataRoot, "selection"));
  const { rpc, check, log, events, close } = mcp("codex", home, dataRoot, cache);
  try {
    assert.ok((await rpc("initialize")).result.serverInfo.version);
    assert.equal((await rpc("initialize", null)).error.code, -32602);
    const first = { pid: 11111, build: "first", version: "99.0.0", codexMaintenance: true };
    await check({ ...first, version: {} });
    await check({ ...first, version: {} });
    await check({ ...first, badLocale: true });
    assert.deepEqual(events("engine").map(e => e.state), ["failed", "running"]);
    for (const method of ["initialize", "tools/list"]) {
      assert.deepEqual((await rpc(method)).error, { code: -32603, message: "Internal error" });
    }
    assert.deepEqual(events("request-error").map(e => e.method), ["initialize", "tools/list"]);
    assert.doesNotMatch(log(), /private locale details/);
    await check(first);

    renameSync(cache, join(home, "removed"));
    mkdirSync(cache);
    await check(null);
    await check(null);
    assert.deepEqual(events("engine").map(e => e.state), ["failed", "running", "failed"]);
    const next = { ...first, pid: 22222, build: "new", startedAt: "2026-10-07T00:00:00Z", codexMaintenance: false };
    await check(next);
    const registration = codexRegistration(dataRoot, home, port, next.pid, next.startedAt);
    assert.equal(readFileSync(registration.file, "utf8"), registration.record);
    assert.ok((await rpc("initialize")).result.capabilities.tools);

    mkdirSync(join(dataRoot, "state", "projects", "v1"), { recursive: true });
    for (let i = 0; i < 2; i++) {
      const { result } = await rpc("tools/list");
      assert.ok(result.tools.some((tool: { name: string }) => tool.name === "cam_view_image"));
    }
    assert.deepEqual(events("tools/list").map(e => e.error), ["ERR_MODULE_NOT_FOUND"]);
    const { result: missing } = await rpc("tools/call", { name: "cam_project_list" });
    assert.equal(missing.isError, true);
    const panel = await rpc("resources/read", { uri: "ui://codex-attachment-manager/panel.html" });
    assert.equal(panel.error.code, -32002);
    assert.doesNotMatch(JSON.stringify([missing, panel]) + log(), /plugin-cache/);
    const { result } = await rpc("tools/call", { name: "cam_view_image", arguments: { ids: ["IMG-001"] },
      _meta: { callId: "test", "x-codex-turn-metadata": { thread_id: THREAD, turn_id: "t9" } } });
    assert.equal(result.content[1].data, red.toString("base64"));
    assert.deepEqual((await rpc("ping")).result, {});
  } finally {
    await close();
  }
});

for (const host of ["claude", "gemini-cli", "antigravity", "workbuddy", "opencode", "pi"]) {
  test(`${host} MCP restores a lost engine on its port without claiming Codex maintenance`, { timeout: 20_000 }, async t => {
    const home = mkdtempSync(join(tmpdir(), "cam-mcp-")), root = join(home, "data");
    t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
    const { rpc, check, events, close } = mcp(host, home, root);
    try {
      assert.ok((await rpc("initialize")).result.capabilities.tools);
      const first = { pid: 11111, build: "first", version: "99.0.0", codexMaintenance: false };
      const next = { ...first, pid: 22222, build: "next", startedAt: "2026-10-07T00:00:00Z" };
      await check(first);
      await check({ ...first, busy: true });
      await check({ ...first, dataDirId: "different" });
      await check(first);
      await check(null, 1, { pid: 12345, exit: true });
      assert.deepEqual((await rpc("ping")).result, {});
      await check(null, 2, next);
      await check(next, 2);
      assert.deepEqual(events("engine").map(e => [e.state, e.enginePid]), [
        ["running", first.pid], ["busy", null], ["failed", null], ["running", first.pid],
        ["failed", null], ["started", next.pid], ["running", next.pid],
      ]);
      assert.equal(existsSync(codexRegistration(root, home, port, next.pid, next.startedAt).file), false);
      assert.deepEqual((await rpc("tools/list")).result.tools.map((tool: { name: string }) => tool.name), ["cam_view_image"]);
    } finally {
      await close();
    }
  });
}

test("CAM_NO_ENGINE prevents both polling and launches while MCP remains usable", { timeout: 20_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), "cam-mcp-"));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  const { rpc, check, events, close } = mcp("claude", home, join(home, "data"), plugin, true);
  try {
    assert.ok((await rpc("initialize")).result.capabilities.tools);
    await check(null);
    await check(null);
    assert.deepEqual(events("engine"), []);
    assert.deepEqual((await rpc("ping")).result, {});
  } finally {
    await close();
  }
});
