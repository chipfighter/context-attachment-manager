import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import test, { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

const home = mkdtempSync(join(tmpdir(), "cam-http-timing-"));
after(() => rmSync(home, { recursive: true, force: true }));
const root = join(home, "cam");
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, LOCALAPPDATA: home, CAM_DATA_DIR: root,
  CODEX_HOME: join(home, "codex"), CLAUDE_CONFIG_DIR: join(home, "claude"), GEMINI_HOME: join(home, "gemini"),
  NO_PROXY: "*", CAM_NO_ENGINE: "1", CAM_MAX_BODY_MIB: "8",
});
const { HttpRewriters } = await import("../plugin/src/adapters/codex/http-pool.ts");
const { registerRoute } = await import("../plugin/src/core/routes.ts");
const { writeSelection } = await import("../plugin/src/core/selection.ts");
const { BodyTooLarge } = await import("../plugin/src/core/engine/request-body.ts");
const thread = randomUUID();
writeSelection({ threadId: thread, unchecked: {}, auto: true, autoSince: new Date().toISOString() });

test("a full transfer window pauses the uploader without double counting or changing bytes", async t => {
  const pool = new HttpRewriters();
  t.after(() => pool.close());
  const body = Buffer.from(JSON.stringify({ input: [], text: "x".repeat(1024 ** 2) }));
  const counts = [];
  const { value, timing, status } = await pool.prepare(Readable.from([body]), {
    thread, turn: null, fork: null, sessions: join(home, "sessions"), dir: join(root, "selection"),
    path: "/responses", limit: 8 * 1024 ** 2, historyLimit: 0, native: false, resumeGroups: false,
  }, new AbortController().signal, n => counts.push(n));
  status();
  assert.deepEqual(counts, [body.length]);
  assert.deepEqual(Buffer.from(value.body), body);
  assert.equal(timing.pauses, 1);
  assert.equal(timing.inflateMs, 0);
  assert.ok(timing.parseMs > 0);
  assert.ok(timing.readMs >= timing.readTailMs);
  for (const n of Object.values(timing)) assert.ok(Number.isFinite(n) && n >= 0);
});

async function bind(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

// Both the engine and its adjacent provider port have to be available.
// An ephemeral port can be right next to an OS-reserved range.
async function freePortPair() {
  for (let n = 0; n < 16; n++) {
    const primary = http.createServer(), provider = http.createServer();
    const port = await bind(primary);
    try {
      if (port === 65535) continue;
      provider.listen(port + 1, "127.0.0.1");
      await once(provider, "listening");
      return port;
    } catch (error) {
      if (!["EACCES", "EADDRINUSE"].includes(error.code)) throw error;
    } finally {
      for (const server of [primary, provider]) if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  }
  throw Error("no adjacent loopback ports available");
}

test("the worker rejects wire overflow before EOF even if the sender stops after one extra byte", { timeout: 6000 }, async t => {
  const pool = new HttpRewriters();
  const req = new PassThrough();
  const controller = new AbortController();
  t.after(() => { controller.abort(); req.destroy(); pool.close(); });
  const result = pool.prepare(req, {
    thread, turn:null, fork:null, sessions:join(home,"sessions"), dir:join(root,"selection"),
    path:"/responses", encoding:"zstd", limit:1024**2, historyLimit:0, native:false, resumeGroups:false
  }, controller.signal, () => {});
  const check = assert.rejects(result,BodyTooLarge);
  for (let i=0; i<32; i++) req.write(Buffer.alloc(64*1024,0xff));
  req.write(Buffer.from([1]));
  await check;
  assert.equal(req.writableEnded,false);
});

test("only managed requests reaching the synthetic upstream log numeric preparation times", { timeout: 20000 }, async t => {
  const uploads = [];
  const upstream = http.createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    uploads.push(Buffer.concat(parts));
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  const target = await bind(upstream);
  t.after(() => upstream.close());
  const route = registerRoute({ platform: "codex", baseUrl: `http://127.0.0.1:${target}` });
  const core = registerRoute({ platform: "opencode", baseUrl: `http://127.0.0.1:${target}` });
  const port = await freePortPair();
  const proxy = spawn(process.execPath, [fileURLToPath(new URL("../plugin/src/proxy.ts", import.meta.url)), "--stay", "--port", String(port)],
    { windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(proxy, "exit");
  t.after(async () => { proxy.kill(); await exited; });
  for (let i = 0; ; i++) {
    assert.ok(i < 200 && proxy.exitCode === null, "synthetic proxy did not start");
    const health = await fetch(`http://127.0.0.1:${port}/__cam/health`).catch(() => null);
    if (health?.ok && (await health.json()).pid === proxy.pid) break;
    await delay(40);
  }
  const meta = { "x-codex-turn-metadata": JSON.stringify({ thread_id: thread, turn_id: randomUUID() }) };
  const body = Buffer.from(JSON.stringify({ input: [], text: "private-marker".repeat(350000) }));
  const wire = zstdCompressSync(body);
  const send = async (bytes, headers = {}, id = route.id) => {
    const url = `http://127.0.0.1:${port + 1}/__cam/routes/${id}/responses`;
    const response = await fetch(url, { method: "POST", body: bytes, headers });
    await response.text();
    return response.status;
  };
  assert.equal(await send(wire, { ...meta, "content-encoding": "zstd" }), 200);
  const fork = {thread_id:thread, turn_id:randomUUID(), forked_from_thread_id:randomUUID()};
  assert.equal(await send(wire, { "x-codex-turn-metadata":JSON.stringify(fork), "content-encoding":"zstd" }), 200);
  assert.equal(await send(Buffer.from("{}")), 200);
  assert.equal(await send(wire, { ...meta, "content-encoding": "bad" }), 400);
  assert.equal(await send(Buffer.from('{"input":[]}'), {}, core.id), 200);
  assert.equal(uploads.length, 4);
  assert.deepEqual(zstdDecompressSync(uploads[0]), body);
  assert.deepEqual(zstdDecompressSync(uploads[1]), body);
  const logs = join(root, "proxy");
  const entries = readdirSync(logs).flatMap(name => readFileSync(join(logs, name), "utf8").trim().split("\n").map(JSON.parse))
    .filter(entry => entry.transport === "http");
  assert.equal(entries.length, 5);
  const [managed, branch, plain, blocked, direct] = entries;
  assert.ok(managed.engineId);
  assert.equal(branch.engineId,managed.engineId);
  assert.equal(branch.forkedFrom,fork.forked_from_thread_id);
  assert.ok(branch.preparation.readyMs > 0);
  const timing = managed.preparation;
  assert.ok(timing.readyMs >= timing.ingressMs && timing.ingressMs >= timing.pausedMs);
  assert.ok(timing.readMs >= timing.readTailMs && timing.readMs >= timing.inflateMs);
  assert.ok(timing.parseMs > 0 && timing.inflateMs > 0 && timing.encodeMs > 0);
  assert.equal(timing.encodes, 1);
  assert.ok(timing.eofDeliveryMs >= 0 && timing.dispatchMs >= 0);
  for (const n of Object.values(timing)) assert.ok(Number.isFinite(n) && n >= 0);
  assert.equal(plain.preparation, undefined);
  assert.equal(blocked.preparation, undefined);
  assert.ok(direct.preparation.readMs >= direct.preparation.readTailMs);
  assert.equal(direct.preparation.dispatchMs, undefined);
  assert.equal(direct.preparation.encodes, 0);
  assert.equal(direct.preparation.encodeMs, 0);
  assert.ok(!JSON.stringify(entries).includes("private-marker"));
  const stats = readFileSync(join(root, "state", "requests", thread + ".json"), "utf8");
  assert.ok(!stats.includes('"preparation"'));
});
