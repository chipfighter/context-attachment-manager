// Purpose: verify proxy performance and safety bounds: async bounded zlib, pass-through POST skip,
// lazy Claude fallback materialization, and real HTTP round-trips.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { pngA, usualRequest, usualSession } from "./claude-fixtures.ts";
import { engineTestPort } from "./proxy-test-ports.ts";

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

async function startTestEngine(t: TestContext, onUpstream: (req: http.IncomingMessage, raw: Buffer, res: http.ServerResponse) => void) {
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
        env: { ...process.env, CAM_DATA_DIR: root, CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"), LOCALAPPDATA: join(root, "empty-appdata"), CAM_TEST_PROXY_PORT: String(port), CAM_TEST_UPSTREAM_PORT: String(upstreamPort), NO_PROXY: "*", no_proxy: "*" },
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
      headers: { "content-length": String(data.length), ...headers },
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
    const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"));
    return file ? readFileSync(join(dir, file), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  };
  return { root, port, upstreamPort, seen, sendRaw, register, proxyLogs };
}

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
