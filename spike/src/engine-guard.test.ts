// Simulated Codex installations only. Short-lived loopback engines and a
// standalone guardian, with no MCP poller and no model traffic.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { enableProxy } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { MARKETPLACE, PLUGIN } from "../../plugin/src/adapters/codex/install.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { buildOf, dataDirId, engineHealth, ensureEngine, portOpen, recoverEngine, retireEngine, type Health } from "../../plugin/src/engine.ts";
import { claimGuard, clearEngineStarts, guardOwner, reserveEngineStart } from "../../plugin/src/engine-restarts.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { capacityFixture } from "./codex-capacity-fixture.ts";

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function until<T>(check: () => Promise<T> | T, message: string, ms = 12_000) {
  const deadline = Date.now() + ms;
  do {
    const found = await check();
    if (found) return found;
    await sleep(50);
  } while (Date.now() < deadline);
  throw Error(message);
}

async function fixture(t: TestContext) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-exit-watch-"));
  const root = join(tmp.path, "data"), home = join(tmp.path, "home");
  const port = await engineTestPort("guard");
  const cache = join(home, "plugins", "cache", MARKETPLACE, PLUGIN);
  const config = join(home, "config.toml");
  const wish = join(root, "codex-engine.json");
  const marker = join(root, "state", `engine-guard-${port}.json`);
  const enabled = enableProxy(`[plugins."${PLUGIN}@${MARKETPLACE}"]\nenabled = true\n`, `http://localhost:${port}/backend-api/codex`).text;
  mkdirSync(cache, { recursive: true });
  mkdirSync(root);
  mkdirSync(join(cache, "1.0.0"));
  writeFileSync(config, enabled);
  writeFileSync(wish, '{"on":true}');
  const env = { CAM_DATA_DIR: root, CODEX_HOME: home, CODEX_SQLITE_HOME: home, CAM_ENGINE_START: "child",
    NO_PROXY: "*", no_proxy: "*", CAM_UPSTREAM_H2: "0",
    CLAUDE_CONFIG_DIR: join(tmp.path, "claude"), CAM_NO_ENGINE: "0", CAM_AUTO_UPDATE: "0" };
  const original = new Map(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  const build = buildOf();
  const health = () => engineHealth(port, 800, undefined, root);
  const owned = (h: Health | null): h is Health => !!h && h.port === port && h.dataDirId === dataDirId(root);
  const expected = (h: Health | null): h is Health => owned(h) && h.build === build;
  async function retire(h: Health) {
    assert(owned(h));
    assert(await retireEngine(port, h, "isolated-test"));
    await until(() => !alive(h.pid), "test engine did not stop");
  }
  t.after(async () => {
    try {
      writeFileSync(wish, '{"on":false}');
      const h = await health();
      if (owned(h)) await retire(h);
    } finally {
      for (const [key, value] of original) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      tmp.remove();
    }
  });
  async function armed(previous?: Health) {
    return until(async () => {
      const h = await health();
      return expected(h) && h.pid !== previous?.pid && h.crashGuard ? h : undefined;
    }, "no guarded listener");
  }
  async function start(args?: string[]) {
    const result = await ensureEngine({ port, client: "codex", extraArgs: args, automatic: true });
    assert.equal(result.state, "started");
    assert(expected(result.health));
    return result.health;
  }
  async function crash(h: Health) {
    const live = await health();
    assert(expected(live));
    assert.equal(live.pid, h.pid);
    assert.equal(live.startedAt, h.startedAt);
    assert.equal(JSON.parse(readFileSync(marker, "utf8")).pid, h.pid);
    process.kill(h.pid, "SIGKILL");
    await until(() => !alive(h.pid), "test crash did not occur");
  }
  async function withBootstrap(source: string) {
    const bootstrap = join(root, "isolated-startup.mjs");
    writeFileSync(bootstrap, source);
    const options = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = "--import=" + pathToFileURL(bootstrap).href;
    try { return await start(); }
    finally { if (options === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = options; }
  }
  return { root, home, cache, config, enabled, marker, wish, port, health, start, withBootstrap, armed, crash, retire };
}

test("an isolated Codex engine recovers twice on its original ports without MCP polling", async t => {
  const e = await fixture(t);
  const first = await e.start();
  assert.equal((await e.armed()).pid, first.pid);
  const latencies = [];
  let old = first;
  for (let i = 0; i < 2; i++) {
    const begin = Date.now();
    await e.crash(old);
    const next = await e.armed(old);
    latencies.push(Date.now() - begin);
    assert.equal(next.build, old.build);
    assert.equal(next.routingPort, first.routingPort);
    assert.equal(next.codexMaintenance, false, "no guardian may register on behalf of the plugin");
    assert.equal(readFileSync(e.config, "utf8"), e.enabled);
    assert.equal(readFileSync(e.wish, "utf8"), '{"on":true}');
    assert.equal((await engineHealth(next.routingPort!, 1000, undefined, e.root))?.pid, next.pid);
    old = next;
  }
  t.diagnostic("crash to ready guard (ms) " + latencies.join(", "));
  const joined = await ensureEngine({ port: e.port, client: "codex" });
  assert.equal(joined.health?.pid, old.pid);
  assert.equal(joined.health?.codexMaintenance, true);
  await e.retire(old);
  assert(!existsSync(e.marker));
  await sleep(600);
  assert(!await portOpen(e.port));
});

test("one failure before a replacement binds does not strand a chat without an MCP", async t => {
  const e = await fixture(t);
  const failed = join(e.root, "failed-once");
  // Only the very first replacement of this test engine exits before main.
  await e.withBootstrap(`
    import { existsSync, writeFileSync } from "node:fs";
    const failed = ${JSON.stringify(failed)};
    if (process.argv.includes("--resume-codex") && process.env.CAM_DATA_DIR === ${JSON.stringify(realpathSync.native(e.root))} && !existsSync(failed)) {
      writeFileSync(failed, "yes", { flag: "wx" });
      process.exit(70);
    }
  `);
  const old = await e.armed();
  await e.crash(old);
  const next = await e.armed(old);
  assert(existsSync(failed));
  assert.equal(next.codexMaintenance, false);
  assert.equal(readFileSync(e.config, "utf8"), e.enabled);
});

test("a new process reconstructs the exact screenshot prefix on WS to HTTP recovery", { timeout: 45000 }, async t => {
  const e = await fixture(t);
  const { ctx, input, append } = capacityFixture(e.home, 32);
  for (let i = 0; i < 13; i++) append();
  writeSelection({ threadId: ctx.threadId, auto: true, autoSince: "2026-09-24T10:00:00Z", unchecked: {} },
    join(e.root, "selection"));
  const upstream = http.createServer();
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const target = (upstream.address() as { port: number }).port;
  // Use production routing, registration, workers and IPC. Replace only
  // the outgoing TLS connection in the isolated engine and its successor.
  await e.withBootstrap(`
    import net from "node:net";
    import tls from "node:tls";
    tls.connect = (_, notify) => net.connect(${target}, "127.0.0.1", notify);
  `);
  const old = await e.armed();
  const metadata = { thread_id: ctx.threadId, turn_id: ctx.turnId };
  const settings = { model: "synthetic", prompt_cache_key: "same-chat", instructions: "Inspect.",
    tools: [{ type: "function", name: "screenshot" }] };
  const request = { host: "127.0.0.1", port: e.port, path: "/backend-api/codex/responses", agent: false as const };
  const headers = { "x-codex-turn-metadata": JSON.stringify(metadata) };
  const incoming = once(upstream, "upgrade");
  const req = http.request({ ...request, headers: { ...headers, connection: "Upgrade", upgrade: "websocket",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" } });
  const upgraded = once(req, "upgrade");
  req.end();
  const [, server] = await incoming;
  server.on("error", () => {});
  server.write(["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket",
    "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "", ""].join("\r\n"));
  const [, client] = await upgraded;
  client.on("error", () => {});
  t.after(() => { server.destroy(); client.destroy(); });
  const decoder = new WsDecoder({ masked: true, deflate: false, maxBytes: 1024 ** 2 });
  const frame = once(server, "frame");
  server.on("data", (part: Buffer) => {
    for (const packet of decoder.push(part)) server.emit("frame", JSON.parse(packet.data.toString()));
  });
  client.write(wsFrame(1, Buffer.from(JSON.stringify({ type: "response.create", ...settings,
    client_metadata: metadata, input })), { masked: true }));
  const [warm] = await frame;
  assert.equal(warm.input.length, 40);
  const completion = { id: "local", status: "completed", output: [], usage: { input_tokens: 3000,
    output_tokens: 10, input_tokens_details: { cached_tokens: 2500 } } };
  const received = once(client, "data");
  server.write(wsFrame(1, Buffer.from(JSON.stringify({ type: "response.completed", response: completion })), { masked: false }));
  await received;
  await e.crash(old);
  const next = await e.armed(old);
  assert.equal(next.codexMaintenance, false);
  let posts = 0;
  const replay = once(upstream, "request");
  upstream.on("request", () => { posts++; });
  const post = http.request({ ...request, method: "POST", headers: { ...headers, "content-type": "application/json" } });
  const reply = once(post, "response");
  post.end(JSON.stringify({ ...settings, input }));
  const [retry, response] = await replay;
  const cold = JSON.parse((await buffer(retry)).toString());
  assert.deepEqual(cold, { ...settings, input: warm.input });
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(completion));
  await buffer((await reply)[0]);
  assert.equal(posts, 1);
  const folder = join(e.root, "proxy");
  const rows = await until(() => {
    const entries = readdirSync(folder).filter(f => f.endsWith(".jsonl")).flatMap(f =>
      readFileSync(join(folder, f), "utf8").trim().split("\n").map(s => JSON.parse(s)));
    return entries.filter(row => row.event === "codex-usage").length >= 2 ? entries : undefined;
  }, "usage from both generations missing");
  const counts = rows.filter(r => r.event === "codex-usage");
  assert.equal(counts.length, 2);
  assert.equal(new Set(counts.map(r => r.engineId)).size, 2);
  for (const c of counts) assert(rows.some(r => r.threadId === ctx.threadId && r.engineId === c.engineId &&
    r.id === c.id && r.inputSeq === c.inputSeq && r.transport === c.transport));
});

test("a racing MCP keeps the draining writer and cannot grant itself Codex maintenance", async t => {
  const e = await fixture(t);
  const prior = await e.start();
  await e.retire(await e.armed());
  // Model a dead generation whose predecessor is still draining.
  const writer = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
    windowsHide: true, stdio: ["pipe", "ignore", "ignore"],
  });
  t.after(() => { writer.stdin.end(); });
  const drained = once(writer, "exit");
  assert(writer.pid);
  claimGuard(e.root, { pid: prior.pid, id: "previous", build: prior.build!, home: dataDirId(e.home),
    root: dataDirId(e.root), port: e.port, previousWriter: writer.pid });
  const results = await Promise.all(["claude", "antigravity", "claude"].map(client =>
    ensureEngine({ port: e.port, client, automatic: true })));
  const active = await e.armed(prior);
  assert.equal(results.filter(r => r.state === "started").length, 1);
  assert(results.every(r => r.health?.pid === active.pid || r.state === "busy"));
  assert.equal(active.codexMaintenance, false);
  assert.equal(guardOwner(e.root, e.port)?.previousWriter, writer.pid);
  assert.equal(readFileSync(e.config, "utf8"), e.enabled);
  writer.stdin.end();
  await drained;
  await until(() => {
    const owner = guardOwner(e.root, e.port);
    return owner?.pid === active.pid && owner.previousWriter === undefined;
  }, "a completed drain must not leave a PID that can be reused");
  await e.crash(active);
  await e.armed(active);
  assert.equal(guardOwner(e.root, e.port)?.previousWriter, undefined);
});

test("retirement disarms recovery before releasing listeners and does not relaunch", async t => {
  const e = await fixture(t);
  await e.start();
  await e.retire(await e.armed());
  assert(!existsSync(e.marker));
  assert(!existsSync(join(e.root, "state", `engine-starts-${e.port}.json`)));
  await sleep(800);
  assert(!await portOpen(e.port));
});

test("a foreground --stay engine is not watched", async t => {
  const e = await fixture(t);
  const h = await e.start(["--stay"]);
  assert(!h.crashGuard);
  assert(!existsSync(e.marker));
});

for (const reason of ["disabled", "removed", "different port", "stale generation"]) {
  test(`a crash cannot restore a ${reason} Codex route`, async t => {
    const e = await fixture(t);
    await e.start();
    const h = await e.armed();
    if (reason === "disabled") writeFileSync(e.wish, '{"on":false}');
    if (reason === "removed") renameSync(e.cache, e.cache + ".old");
    if (reason === "different port") {
      writeFileSync(e.wish, '{"on":false}');
      writeFileSync(e.config, e.enabled.replace(":" + e.port, ":" + (e.port + 4)));
      writeFileSync(e.wish, '{"on":true}');
    }
    if (reason === "stale generation") writeFileSync(e.marker, JSON.stringify({ pid: h.pid, id: "changed" }));
    const before = readFileSync(e.config, "utf8");
    await e.crash(h);
    await sleep(1250);
    assert(!await portOpen(e.port));
    assert.equal(readFileSync(e.config, "utf8"), before);
  });
}

test("a stale guardian cannot claim a port or replace a healthy engine", async t => {
  const e = await fixture(t);
  const build = buildOf()!;
  const never = () => { throw Error("an occupied port must not reach crash recovery"); };
  const other = http.createServer((_req, res) => res.writeHead(404).end());
  await new Promise<void>(resolve => other.listen(e.port, "127.0.0.1", resolve));
  try {
    const conflict = await recoverEngine(e.port, { build, eligible: never });
    assert(!conflict.health);
    const mcp = await ensureEngine({ port: e.port, client: "codex", automatic: true });
    assert.equal(mcp.bindFailure?.code, "EADDRINUSE");
    assert.equal(mcp.start, undefined);
    assert(other.listening);
  } finally { await new Promise<void>(resolve => other.close(() => resolve())); }
  assert.equal((await recoverEngine(e.port, { build, eligible: () => false })).health, null);
  assert.equal((await recoverEngine(e.port, { build: "changed", eligible: () => true })).health, null);
  assert(!await portOpen(e.port));
  const healthy = await e.start();
  await recoverEngine(e.port, { build, eligible: never });
  assert.equal((await e.health())?.pid, healthy.pid);
});

test("one crash can recover immediately, repeated failures share a bounded cooldown", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-start-window-"));
  mkdirSync(join(tmp.path, "state"));
  const launch = (at: number, build = "first", port = 30000) => reserveEngineStart(tmp.path, port, build, at);
  assert.equal(launch(100), 0);
  assert.equal(launch(200), 0);
  assert.equal(launch(205), 995);
  assert.equal(launch(1000), 200);
  assert.equal(launch(1200), 0);
  assert.equal(launch(1201), 2999);
  assert.equal(launch(1201, "first", 30002), 0);
  assert.equal(launch(1201, "second"), 0);
  assert.equal(launch(1202, "first"), 2998, "different builds retain independent backoff");
  assert.equal(launch(1203, "second"), 0);
  assert.equal(launch(1205, "second"), 998);
  assert.equal(launch(1206, "third"), 0);
  assert.equal(launch(1207, "fourth"), 9999, "one port bounds bursts across all copies");
  assert.equal(launch(65_000), 0);
  clearEngineStarts(tmp.path, 30000);
  assert.equal(launch(65_001), 0);
});
