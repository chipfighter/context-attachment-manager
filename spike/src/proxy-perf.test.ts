// Purpose: verify proxy performance and safety bounds: async bounded zlib, pass-through POST skip,
// lazy Claude fallback materialization, and real HTTP round-trips.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { rewriteClaudeBody } from "../../plugin/src/adapters/claude/engine.ts";
import { newThinkingRecord } from "../../plugin/src/adapters/protocols/anthropic-messages/thinking.ts";
import { decodeBodyAsync, encodeBodyAsync, parseBodyAsync } from "../../plugin/src/core/engine/transport.ts";
import { requestLimit } from "../../plugin/src/core/engine/request-body.ts";
import { codexRequestReader } from "../../plugin/src/adapters/codex/request-reader.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { pngA, usualRequest, usualSession } from "./claude-fixtures.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { assistant, line, red, sampleSessions, THREAD, turn, upload } from "./testfixtures.ts";

test("request limits have bounded settings and separate defaults for streamed and buffered requests", () => {
  const previous = process.env.CAM_MAX_BODY_MIB;
  try {
    for (const input of ["", "0", "-1", "1.5", "Infinity", "513", "1e2", "384 MiB"]) {
      process.env.CAM_MAX_BODY_MIB = input;
      assert.equal(requestLimit(true), 256 * 1024 ** 2);
      assert.equal(requestLimit(false), 128 * 1024 ** 2);
    }
    for (const input of ["1", "384", "512"]) {
      process.env.CAM_MAX_BODY_MIB = input;
      assert.equal(requestLimit(true), Number(input) * 1024 ** 2);
      assert.equal(requestLimit(false), Number(input) * 1024 ** 2);
    }
  } finally {
    if (previous === undefined) delete process.env.CAM_MAX_BODY_MIB;
    else process.env.CAM_MAX_BODY_MIB = previous;
  }
});

test("the streaming reader preserves Unicode and escaped JSON across one-byte chunks", () => {
  const { sessionsDir } = sampleSessions();
  const reader = codexRequestReader(sessionsDir, THREAD, null);
  const original = {
    input: [JSON.parse(upload("msg_1", "t1", [["old.png", red]])).payload],
    metadata: { text: '📷 被转义的 "image_url" 和反斜杠 \\', other: "image_url", image_url: "https://example.invalid" },
  };
  const source = JSON.stringify(original, null, 2).replaceAll("/", "\\/");
  for (const byte of Buffer.from(source)) reader.write(Buffer.from([byte]));
  const result = reader.finish();
  assert.ok(!result.text.includes(red.toString("base64").slice(0, 100)));
  assert.deepEqual(JSON.parse(JSON.stringify(result.json)), original);
});

async function bounded<T>(value: Promise<T>, ms = 8000): Promise<T> {
  let timer: NodeJS.Timeout;
  try { return await Promise.race([value, new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error("synthetic request timed out")), ms); })]); }
  finally { clearTimeout(timer!); }
}

test("async zlib bounds decoded sizes across identity, gzip, br, and zstd and handles concurrent batches", async () => {
  const payload = Buffer.from(JSON.stringify({ ok: true, text: "hello".repeat(200) }), "utf8");
  const limit = 128;
  for (const encoding of ["identity", "gzip", "br", "zstd"] as const) {
    const encoded = await encodeBodyAsync(payload, encoding);
    const decoded = await decodeBodyAsync(encoded, encoding, payload.length + 16);
    assert.deepEqual(decoded, payload, `${encoding} round-trip`);
    assert.equal(await decodeBodyAsync(encoded, encoding, limit), null, `${encoding} rejects oversized payload`);
    const parsed = await parseBodyAsync(encoded, encoding, limit);
    assert.deepEqual(parsed, { decoded: null, parsed: null }, `${encoding} parseBodyAsync rejects oversized payload`);
  }
  // 10 concurrent compressed round-trips exercise the concurrency limiter (4 slots).
  const results = await Promise.all(Array.from({ length: 10 }, async (_, index) => {
    const raw = Buffer.from(JSON.stringify({ index, pad: "x".repeat(4096) }), "utf8");
    const enc = index % 3 === 0 ? "gzip" : index % 3 === 1 ? "br" : "zstd";
    const compressed = await encodeBodyAsync(raw, enc);
    const { parsed } = await parseBodyAsync(compressed, enc);
    return parsed?.json.index;
  }));
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("rewriteClaudeBody keeps fallback attempts lazy until materialized", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cam-claude-lazy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "claude");
  const dir = join(root, "selection");
  const sessionId = "11111111-2222-4333-8444-555555555555";
  const project = join(home, "projects", "test");
  mkdirSync(project, { recursive: true });
  const { t: history } = usualSession();
  writeFileSync(join(project, `${sessionId}.jsonl`), `${history.records.map((r) => JSON.stringify(r)).join("\n")}\n`);
  writeSelection({ threadId: sessionId, unchecked: {}, auto: true, autoSince: "2026-01-01T00:00:00.000Z", pinned: {} }, dir);

  const original = zlib.gzipSync(Buffer.from(JSON.stringify({
    model: "claude-sonnet-4-6",
    tools: [{ name: "cam_view_image", description: "fetch" }],
    messages: usualRequest(),
  }), "utf8"));
  const thinking = newThinkingRecord();

  // With deferEncode = true (engine path): zero attempts are materialized upfront.
  const deferred = rewriteClaudeBody(original, "gzip", sessionId, dir, home, {}, thinking, [], "en", new Set(), undefined, true);
  assert.ok(deferred.attempts.length >= 3, `expected >=3 attempts, got ${deferred.attempts.length}`);
  assert.ok(deferred.attempts.every((attempt) => !attempt.materialized()), "all attempts must start unmaterialized");
  const firstBuilt = deferred.attempts[0].materialize(true);
  assert.ok(firstBuilt.raw instanceof Buffer && firstBuilt.raw.length > 0);
  assert.equal(deferred.attempts[0].materialized(), true);
  assert.ok(deferred.attempts.slice(1).every((attempt) => !attempt.materialized()), "fallback attempts stay unmaterialized");

  // Default path (deferEncode = false): only attempt 0 is materialized; fallbacks stay lazy until accessed.
  const eagerFirst = rewriteClaudeBody(original, "gzip", sessionId, dir, home, {}, newThinkingRecord(), [], "en");
  assert.ok(eagerFirst.attempts.length >= 3);
  assert.equal(eagerFirst.attempts[0].materialized(), true);
  assert.ok(eagerFirst.attempts.slice(1).every((attempt) => !attempt.materialized()));
  const secondBody = eagerFirst.attempts[1].body;
  assert.equal(eagerFirst.attempts[1].materialized(), true);
  assert.equal(eagerFirst.attempts[2].materialized(), false);
  const secondJson = JSON.parse(zlib.gunzipSync(secondBody).toString("utf8"));
  const thinkingBlocks = secondJson.messages.flatMap((m: { content?: Array<{ type?: string }> }) => Array.isArray(m.content) ? m.content.filter((b) => b?.type === "thinking") : []);
  assert.equal(thinkingBlocks.length, 0, "fallback attempt strips incompatible thinking blocks");
});

async function startTestEngine(t: TestContext, onUpstream: (req: http.IncomingMessage, raw: Buffer, res: http.ServerResponse) => void, env: NodeJS.ProcessEnv = {}) {
  const root = mkdtempSync(join(tmpdir(), "cam-proxy-perf-"));
  const seen: { url?: string; headers: http.IncomingHttpHeaders; raw: Buffer }[] = [];
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      seen.push({ url: req.url, headers: req.headers, raw });
      onUpstream(req, raw, res);
    });
  });
  let stopEngine: (() => Promise<void>) | undefined;
  t.after(async () => {
    // The engine can still write into this directory until its process has closed.
    try {
      await stopEngine?.();
    } finally {
      const upstreamClosed = new Promise<void>((ok) => upstream.close(() => ok()));
      upstream.closeAllConnections();
      await upstreamClosed;
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  const listening = once(upstream, "listening");
  upstream.listen(0, "127.0.0.1");
  await listening;
  const upstreamPort = (upstream.address() as net.AddressInfo).port;
  const port = await engineTestPort("perf");
  const logPath = join(root, "engine.log");
  const fd = openSync(logPath, "a");
  const child = (() => {
    try {
      return spawn(process.execPath, [fileURLToPath(new URL("./proxy-http-fixture.ts", import.meta.url))], {
        env: { ...process.env, ...env, CAM_DATA_DIR: root, CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"), LOCALAPPDATA: join(root, "empty-appdata"), CAM_TEST_PROXY_PORT: String(port), CAM_TEST_UPSTREAM_PORT: String(upstreamPort), NO_PROXY: "*", no_proxy: "*" },
        stdio: ["ignore", fd, fd],
      });
    } finally { closeSync(fd); }
  })();
  const closed = once(child, "close");
  closed.catch(() => {});
  stopEngine = async () => {
    child.kill();
    await bounded(closed);
  };
  let health = null;
  const deadline = Date.now() + 8000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    health = await engineHealth(port, 300);
    if (health?.pid === child.pid) break;
    await sleep(30);
  }
  assert.ok(health && health.pid === child.pid, readFileSync(logPath, "utf8"));
  const sendRaw = (path: string, headers: Record<string, string>, data: Buffer, method = "POST") => bounded(new Promise<{ status: number; body: Buffer }>((ok, fail) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port: path.startsWith("/__cam/routes/") ? port + 1 : port,
      path,
      method,
      agent: false,
      headers: headers["transfer-encoding"] ? headers : { "content-length": String(data.length), ...headers },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", fail);
      res.on("end", () => ok({ status: res.statusCode!, body: Buffer.concat(chunks) }));
    });
    req.on("error", fail);
    req.end(data);
  }));
  const register = async (platform: string, baseUrl: string) => {
    const result = await sendRaw("/__cam/routes", { "x-cam-panel": "1", "content-type": "application/json" }, Buffer.from(JSON.stringify({ platform, baseUrl })));
    assert.equal(result.status, 200, result.body.toString("utf8"));
    return new URL(JSON.parse(result.body.toString("utf8")).baseUrl).pathname;
  };
  const proxyLogs = () => {
    const dir = join(root, "proxy");
    if (!existsSync(dir)) return [];
    const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"));
    return file ? readFileSync(join(dir, file), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  };
  return { root, port, upstreamPort, seen, sendRaw, register, proxyLogs };
}

test("Codex applies the selection at the decoded limit and never forwards an oversized request", async (t) => {
  const e = await startTestEngine(t, (_req, _raw, res) => res.end("{}"), { CAM_MAX_BODY_MIB: "1", CAM_LANG: "en" });
  const day = join(e.root, "codex", "sessions", "2026", "09", "24");
  mkdirSync(day, { recursive: true });
  const item = upload("msg_1", "t1", [["a.png", red]]);
  writeFileSync(join(day, `rollout-2026-09-24T10-00-00-${THREAD}.jsonl`), line("session_meta", { id: THREAD }) + turn("t1") + item + assistant("seen", "t1"));
  const at = "2026-09-24T10:00:00Z";
  writeSelection({ threadId: THREAD, unchecked: { "msg_1#0": { id: "IMG-001", at } }, auto: false }, join(e.root, "selection"));
  const path = "/backend-api/codex/responses";
  const headers = { "content-type": "application/json", "x-codex-turn-metadata": JSON.stringify({ thread_id: THREAD, turn_id: "t2" }) };
  // Whitespace changes only the decoded length. All requests contain the same previous-turn PNG.
  const data = Buffer.alloc(1024 * 1024 + 1, 32);
  data.write(JSON.stringify({ model: "synthetic", input: [JSON.parse(item).payload] }));
  const accepted = await e.sendRaw(path, headers, data.subarray(0, -1));
  assert.equal(accepted.status, 200);
  assert.match(e.seen[0].raw.toString(), /IMG-001/);
  assert.ok(!e.seen[0].raw.includes(red.toString("base64")));
  const blocked = await e.sendRaw(path, headers, data);
  assert.equal(blocked.status, 413);
  assert.equal(e.seen.length, 1, "the original request must not reach the service");
  const message = JSON.parse(blocked.body.toString()).error.message;
  assert.match(message, /1\s*MiB/i);
  assert.match(message, /not (?:be )?(?:sent|forwarded)|did not (?:send|forward)/i);

  writeSelection({ threadId: THREAD, unchecked: {}, auto: true, autoSince: at, pinned: {} }, join(e.root, "selection"));
  const chunked = await e.sendRaw(path, { ...headers, "transfer-encoding": "chunked" }, data);
  assert.equal(chunked.status, 413, "limit also applies without Content-Length");
  for (const encoding of ["gzip", "br", "zstd"] as const) {
    const compressed = await encodeBodyAsync(data, encoding);
    assert.ok(compressed.length < 1024 * 1024);
    const reply = await e.sendRaw(`${path}/compact`, { ...headers, "content-encoding": encoding }, compressed);
    assert.equal(reply.status, 413, `${encoding} compaction must check the decoded size`);
  }
  assert.equal(e.seen.length, 1, "no Auto-select or compaction request leaked the image");
  const refused = () => e.proxyLogs().filter(entry => entry.status === 413);
  for (let i = 0; i < 40 && refused().length < 5; i++) await sleep(25);
  const logs = refused();
  assert.equal(logs.length, 5);
  for (const entry of logs) assert.equal(entry.rewrite.skipped, "body too large");
  assert.ok(!JSON.stringify(logs).includes(red.toString("base64")));

  const compressed = zlib.gzipSync(data.subarray(0, -1));
  const recovered = await e.sendRaw(path, { ...headers, "content-encoding": "gzip" }, compressed);
  assert.equal(recovered.status, 200, "the same session can continue immediately after a rejection");
  assert.equal(e.seen.length, 2);
  const forwarded = zlib.gunzipSync(e.seen[1].raw);
  assert.match(forwarded.toString(), /IMG-001/);
  assert.ok(!forwarded.includes(red.toString("base64")));
});

test("a large Codex history drops old screenshots, preserves pinned and new images and never sends a failed rewrite", async t => {
  const e = await startTestEngine(t, (_req, _raw, res) => res.end("{}"), { CAM_MAX_BODY_MIB: "16" });
  const day = join(e.root, "codex", "sessions", "2026", "09", "24");
  mkdirSync(day, { recursive: true });
  const old = Buffer.concat([red, Buffer.alloc(320 * 1024, 255)]);
  const records = Array.from({ length: 12 }, (_, i) => upload("m" + i, "t1", [["screen.png", old]]));
  const at = "2026-09-24T10:00:00Z";
  writeFileSync(join(day, `rollout-2026-09-24T10-00-00-${THREAD}.jsonl`), line("session_meta", { id: THREAD }) + turn("t1") + records.join("") + assistant("done", "t1"));
  writeSelection({ threadId: THREAD, unchecked: {}, auto: true, autoSince: at, pinned: { "m1#0": { id: "IMG-002", at } } }, join(e.root, "selection"));
  const headers = { "content-type": "application/json", "x-codex-turn-metadata": JSON.stringify({ thread_id: THREAD, turn_id: "t2" }) };
  const path = "/backend-api/codex/responses";
  const latest = JSON.parse(upload("m12", "t2", [["new.png", red]])).payload;
  const input = [...records.map(record => JSON.parse(record).payload), latest];
  const text = '🧪 "image_url": "data:image/png;base64,abc" ' + "\\".repeat(5);
  const source = JSON.stringify({ input, metadata: { text } });
  for (const encoding of ["identity", "zstd"]) {
    const body = Buffer.from(source.replace("data:image/png", "data:image\\/png"));
    const result = await e.sendRaw(path, { ...headers, "content-encoding": encoding }, await encodeBodyAsync(body, encoding));
    assert.equal(result.status, 200);
    const sent = await decodeBodyAsync(e.seen.at(-1)!.raw, encoding);
    assert.ok(sent && sent.length < 600 * 1024);
    const json = JSON.parse(sent.toString());
    assert.equal(json.metadata.text, text);
    const urls = json.input.flatMap((item: any) => item.content?.filter((p: any) => p.type === "input_image").map((p: any) => p.image_url) ?? []);
    assert.deepEqual(urls, [input[1].content[1].image_url, latest.content[1].image_url]);
    assert.match(sent.toString(), /IMG-001/);
    const requestLog = () => e.proxyLogs().find(entry => entry.path === path && entry.contentEncoding === encoding);
    for (let i = 0; i < 40 && !requestLog(); i++) await sleep(25);
    const log = requestLog();
    assert.ok(log, `missing ${encoding} request log`);
    assert.equal(log.decodedBytes, body.length);
    assert.equal(log.imageBytes, input.reduce((n, item) => n + item.content[1].image_url.length, 0));
    assert.equal(log.rewrite.replaced.length, 11);
    assert.equal(log.rewrite.decodedBefore, body.length);
    assert.equal(log.rewrite.encodedBefore, log.requestBytes);
  }
  const numbered = Buffer.from(source.slice(0, -1) + ',"id":9007199254740993}');
  assert.equal((await e.sendRaw(path, headers, numbered)).status, 200);
  assert.match(e.seen.at(-1)!.raw.toString(), /"id":9007199254740993/);
  assert(e.seen.at(-1)!.raw.length < 600 * 1024);
  const invalid = Buffer.from(source.slice(0, -1) + ',"id":1e999}');
  assert.equal((await e.sendRaw(path, headers, invalid)).status, 400);
  assert.equal(e.seen.length, 3);
});

test("Claude and core model requests respect the decoded limit, side requests still pass through", async (t) => {
  const e = await startTestEngine(t, (_req, _raw, res) => res.end("{}"), { CAM_MAX_BODY_MIB: "1", CAM_LANG: "zh" });
  const claude = await e.register("claude", `http://127.0.0.1:${e.upstreamPort}`);
  const core = await e.register("workbuddy", `http://127.0.0.1:${e.upstreamPort}/v1`);
  const session = "33333333-3333-4444-8555-666666666666";
  writeSelection({ threadId: session, unchecked: {}, auto: true, autoSince: "2026-01-01T00:00:00.000Z" }, join(e.root, "claude", "selection"));
  const headers = { "content-type": "application/json", "content-encoding": "gzip" };
  const original = Buffer.from(JSON.stringify({ messages: [{ role: "user", content: "x".repeat(1024 * 1024) }] }));
  const data = zlib.gzipSync(original);
  const reply = await e.sendRaw(`${claude}/v1/messages`, { ...headers, "x-claude-code-session-id": session }, data);
  assert.equal(reply.status, 413);
  const message = JSON.parse(reply.body.toString()).error.message;
  assert.match(message, /1\s*MiB/i);
  assert.match(message, /未.*发送/);
  const path = `${core}/chat/completions`;
  assert.equal((await e.sendRaw(path, headers, data)).status, 413);
  assert.equal((await e.sendRaw(path, { ...headers, "content-encoding": "GZip" }, data)).status, 413);
  assert.equal((await e.sendRaw(path, { ...headers, "content-encoding": "gzip, br" }, data)).status, 400);
  assert.equal(e.seen.length, 0);
  assert.equal((await e.sendRaw(path, { ...headers, "x-agent-type": "auxiliary" }, data)).status, 200);
  assert.equal(e.seen.length, 1);
  assert.deepEqual(e.seen[0].raw, data);
  const telemetry = await e.sendRaw(`${core}/telemetry`, { "content-type": "application/json" }, original);
  assert.equal(telemetry.status, 200);
  assert.deepEqual(e.seen[1].raw, original);
});

test("partial compressed uploads do not block other requests or forward before the HTTP body ends", async t => {
  const e = await startTestEngine(t, (_req, _raw, res) => res.end("{}"), { CAM_MAX_BODY_MIB: "1" });
  const route = await e.register("workbuddy", `http://127.0.0.1:${e.upstreamPort}/v1`);
  const path = route + "/chat/completions";
  const headers = { "content-encoding": "gzip", "content-type": "application/json" };
  const data = zlib.gzipSync(JSON.stringify({ model: "synthetic", messages: [] }));
  const open = () => {
    const req = http.request({ hostname: "127.0.0.1", port: e.port + 1, path, method: "POST", agent: false, headers });
    req.on("error", () => {});
    t.after(() => { req.destroy(); });
    return req;
  };
  const slow = Array.from({ length: 4 }, open);
  try {
    for (const req of slow) req.write(data.subarray(0, 2));
    await sleep(100);
    const other = await bounded(e.sendRaw(path, headers, data), 3000);
    assert.equal(other.status, 200);
  } finally {
    for (const req of slow) req.destroy();
  }
  const req = open();
  const response = once(req, "response");
  req.write(Buffer.concat([data, Buffer.alloc(3)]));
  await sleep(100);
  assert.equal(e.seen.length, 1);
  req.end(Buffer.alloc(2 * 1024 * 1024));
  const [res] = await bounded(response);
  res.resume();
  assert.equal(res.statusCode, 413);
  assert.equal(e.seen.length, 1);
});

test("proxy skips parsing pass-through POSTs, async-recompresses core rewrites, and forwards undecodable bodies", async (t) => {
  const e = await startTestEngine(t, (_req, _raw, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); });
  const route = await e.register("workbuddy", `http://127.0.0.1:${e.upstreamPort}/v1`);

  // 1. Pass-through side request with invalid gzip bytes is forwarded unchanged with decodedBytes: null.
  const garbage = Buffer.from("not-valid-gzip-bytes-at-all");
  const sideRes = await e.sendRaw(`${route}/chat/completions`, { "content-type": "application/json", "content-encoding": "gzip", "x-agent-type": "auxiliary" }, garbage);
  assert.equal(sideRes.status, 200);
  assert.deepEqual(e.seen[0].raw, garbage);

  // 2. Non-model POST endpoint is also skipped without decoding.
  const telemetryRes = await e.sendRaw(`${route}/telemetry`, { "content-type": "application/json", "content-encoding": "gzip" }, garbage);
  assert.equal(telemetryRes.status, 200);
  assert.deepEqual(e.seen[1].raw, garbage);

  // 3. Gzipped model request is decoded async, rewritten, and re-compressed async.
  const corePayload = Buffer.from(JSON.stringify({
    model: "synthetic-vision",
    tools: [{ type: "function", function: { name: "cam_view_image", description: "CAM image references v1" } }],
    messages: [
      { role: "user", content: [{ type: "text", text: "first" }, { type: "image_url", image_url: { url: `data:image/png;base64,${pngA}` } }] },
      { role: "assistant", content: "seen" },
      { role: "user", content: "next" },
    ],
  }), "utf8");
  const gzipped = zlib.gzipSync(corePayload);
  const coreRes = await e.sendRaw(`${route}/chat/completions`, { "content-type": "application/json", "content-encoding": "gzip" }, gzipped);
  assert.equal(coreRes.status, 200);
  assert.equal(e.seen[2].headers["content-encoding"], "gzip");
  const forwarded = JSON.parse(zlib.gunzipSync(e.seen[2].raw).toString("utf8"));
  const textPart = forwarded.messages[0].content.find((p: { type?: string; text?: string }) => p.type === "text" && p.text?.includes("IMG-001-"));
  assert.ok(textPart, "gzipped core request was rewritten with session-bound reference");

  // 4. Corrupt gzip on a rewritten endpoint falls back to forwarding raw bytes untouched without crashing.
  const corruptRes = await e.sendRaw(`${route}/chat/completions`, { "content-type": "application/json", "content-encoding": "gzip" }, garbage);
  assert.equal(corruptRes.status, 200);
  assert.deepEqual(e.seen[3].raw, garbage);

  let logs: Array<Record<string, any>> = [];
  for (let i = 0; i < 40; i++) {
    logs = e.proxyLogs().filter((entry) => entry.path === "/chat/completions" || entry.path === "/telemetry");
    if (logs.length === 4) break;
    await sleep(25);
  }
  assert.equal(logs.length, 4);
  assert.equal(logs[0].decodedBytes, null, "pass-through side POST was never decoded");
  assert.equal(logs[0].rewrite, undefined);
  assert.equal(logs[1].decodedBytes, null, "non-model POST was never decoded");
  assert.equal(logs[1].rewrite, undefined);
  assert.ok(logs[2].rewrite.encodedAfter > 0);
  assert.equal(logs[3].rewrite.skipped, "undecodable body");
});

test("Claude proxy retries only on thinkingRejected 400 and never on 200 or non-thinking 400", async (t) => {
  let mode: "ok" | "other-400" | "thinking-400" = "ok";
  let thinkingRejectCount = 0;
  const e = await startTestEngine(t, (_req, _raw, res) => {
    if (mode === "other-400") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { type: "invalid_request_error", message: "invalid model name" } }));
      return;
    }
    if (mode === "thinking-400" && thinkingRejectCount === 0) {
      thinkingRejectCount++;
      res.writeHead(400, { "content-type": "application/json", "content-encoding": "gzip" });
      res.end(zlib.gzipSync(Buffer.from(JSON.stringify({ error: { message: "Invalid signature in thinking block" } }))));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"id":"msg_ok"}');
  });

  const sessionId = "22222222-3333-4444-8555-666666666666";
  const project = join(e.root, "claude", "projects", "test");
  mkdirSync(project, { recursive: true });
  const { t: history } = usualSession();
  writeFileSync(join(project, `${sessionId}.jsonl`), `${history.records.map((r) => JSON.stringify(r)).join("\n")}\n`);
  writeSelection({ threadId: sessionId, unchecked: {}, auto: true, autoSince: "2026-01-01T00:00:00.000Z", pinned: {} }, join(e.root, "state", "claude", "selection"));

  const route = await e.register("claude", `http://127.0.0.1:${e.upstreamPort}`);
  const claudePayload = zlib.gzipSync(Buffer.from(JSON.stringify({
    model: "claude-sonnet-4-6",
    tools: [{ name: "cam_view_image", description: "fetch" }],
    messages: usualRequest(),
  }), "utf8"));
  const headers = {
    "content-type": "application/json",
    "content-encoding": "gzip",
    "anthropic-version": "2023-06-01",
    "x-claude-code-session-id": sessionId,
  };

  // 1. 200 OK -> single upstream call, no fallback sent.
  mode = "ok";
  const resOk = await e.sendRaw(`${route}/v1/messages`, headers, claudePayload);
  assert.equal(resOk.status, 200);
  assert.equal(e.seen.length, 1);

  // 2. Non-thinking 400 -> forwarded as 400, single upstream call (no retry).
  mode = "other-400";
  const resBad = await e.sendRaw(`${route}/v1/messages`, headers, claudePayload);
  assert.equal(resBad.status, 400);
  assert.equal(e.seen.length, 2);

  // 3. thinkingRejected 400 (gzipped error response) -> proxy retries with lazy attempt 1 (thinking stripped) and succeeds with 200.
  mode = "thinking-400";
  const resRetry = await e.sendRaw(`${route}/v1/messages`, headers, claudePayload);
  assert.equal(resRetry.status, 200);
  assert.equal(e.seen.length, 4, "attempt 0 got 400 thinkingRejected and attempt 1 succeeded");
  const retryBody = JSON.parse(zlib.gunzipSync(e.seen[3].raw).toString("utf8"));
  const remainingThinking = retryBody.messages.flatMap((m: { content?: Array<{ type?: string }> }) => Array.isArray(m.content) ? m.content.filter((b) => b?.type === "thinking") : []);
  assert.equal(remainingThinking.length, 0);
});
