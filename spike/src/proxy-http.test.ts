// Real loopback HTTP tests for the engine's cancellation and broken-response handling.
// The child fixture replaces only the outbound TLS handshake; no remote service or model is contacted.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { buffer } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { setHandoff } from "../../plugin/src/core/handoff/store.ts";
import { readRequestStats } from "../../plugin/src/core/request-stats.ts";
import { registerRoute } from "../../plugin/src/core/routes.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { readUsage } from "../../plugin/src/core/usage.ts";
import { callTool, toolsFor } from "../../plugin/src/mcp-codex.ts";
import { usualRequest, usualSession } from "./claude-fixtures.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { blue, line, red, startThread, THREAD, turn, upload } from "./testfixtures.ts";
import { png } from "./testkit.ts";

async function bounded<T>(promise: Promise<T>, message: string, ms = 2000): Promise<T> {
  let timer: NodeJS.Timeout;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]);
  } finally { clearTimeout(timer!); }
}

async function fixture(t: TestContext, handler: http.RequestListener, connectDelay = 0, engineArgs: string[] = [],
  maxBodyMiB = process.env.CAM_MAX_BODY_MIB) {
  const root = mkdtempSync(join(tmpdir(), "cam-http-lifecycle-"));
  const upstream = http.createServer(handler);
  const sockets = new Set<net.Socket>();
  upstream.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = (upstream.address() as { port: number }).port;
  const port = await engineTestPort("http");
  const child = spawn(process.execPath, [fileURLToPath(new URL("./proxy-http-fixture.ts", import.meta.url))], {
    env: { ...process.env, CAM_MAX_BODY_MIB: maxBodyMiB, CAM_DATA_DIR: root, CODEX_HOME: root, CODEX_SQLITE_HOME: root, CLAUDE_CONFIG_DIR: root, CAM_TEST_PROXY_PORT: String(port), CAM_TEST_UPSTREAM_PORT: String(upstreamPort), CAM_TEST_CONNECT_DELAY: String(connectDelay), CAM_TEST_ENGINE_ARGS: engineArgs.join(" "), NO_PROXY: "*", no_proxy: "*" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  t.after(async () => {
    child.kill();
    await bounded(exited, "synthetic engine did not exit");
    for (const socket of sockets) socket.destroy(); // closeAllConnections excludes upgraded sockets.
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });
  await bounded(new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`synthetic engine exited (${code}): ${output}`)));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes(`http://127.0.0.1:${port}/`)) resolve();
    });
  }), "synthetic engine did not start", 10000);
  return { port, upstream, root };
}

function request(port: number) {
  const body = JSON.stringify({ input: [] });
  const client = http.request({ hostname: "127.0.0.1", port, path: "/backend-api/codex/responses", method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } });
  // A cancelled stream is allowed to surface as a reset. Individual tests assert its observable lifecycle.
  client.on("error", () => {});
  client.end(body);
  return client;
}

async function selectionRecovery(t: TestContext, workers: boolean) {
  const sent: string[] = [];
  const { port, root } = await fixture(t, async (req, res) => {
    const wire = await buffer(req);
    assert.equal(Number(req.headers["content-length"]), wire.length);
    sent.push(gunzipSync(wire).toString());
    res.end("{}");
  }, 0, workers ? [] : ["--test-no-workers"], "6");
  const picture = upload("msg_1", "t", [["a.png", red], ["b.png", blue]]);
  startThread(join(root, "sessions"), THREAD, { source: "cli" }, 0, turn("t") + picture);
  const dir = join(root, "selection");
  const request = (source: string) => bounded(new Promise<number>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: "/backend-api/codex/responses", method: "POST",
      headers: { "x-codex-turn-metadata": JSON.stringify({ thread_id: THREAD, turn_id: "t" }),
        "content-type": "application/json", "content-encoding": "gzip" } }, res => {
      res.resume();
      res.once("end", () => resolve(res.statusCode!));
    });
    req.once("error", reject);
    req.end(gzipSync(source));
  }), "Codex request did not finish", 8000);
  const body = JSON.stringify({ input: [JSON.parse(picture).payload] });
  for (const damaged of ["{", JSON.stringify({ threadId: THREAD, auto: "false", unchecked: {} }),
    JSON.stringify({ threadId: THREAD, auto: false, unchecked: { "msg_1#0": null } }),
    JSON.stringify({ threadId: THREAD, auto: true, unchecked: {}, pinned: { "msg_1#0": {} } })]) {
    writeFileSync(join(dir, THREAD + ".json"), damaged);
    assert.equal(await request(body), 503);
    assert.equal(sent.length, 0);
  }
  writeSelection({ threadId: THREAD, auto: false, unchecked: { "msg_1#0": { id: "IMG-001", at: "2026-09-24T10:00:00Z" } } }, dir);
  assert.equal(await request(body + "{"), 503);
  assert.equal(sent.length, 0);
  assert.equal(await request(body.slice(0, -1) + ',"seed":9007199254740993}'), 200);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /"seed":9007199254740993/);
  assert.match(sent[0], /IMG-001/);
  assert(!sent[0].includes(red.toString("base64")));
  assert(sent[0].includes(blue.toString("base64")));
  const large = body.slice(0, -1) + ',"extra":"' + "a".repeat(5 * 1024 * 1024) + '"}';
  assert.equal(await request(large), 200);
  assert.equal(sent.length, 2);
  assert(!sent[1].includes(red.toString("base64")));
  assert.equal(JSON.parse(sent[1]).extra.length, 5 * 1024 * 1024);
  assert.equal(await request(large + " ".repeat(1024 ** 2)), 413);
  assert.equal(sent.length, 2);
  const stats = readRequestStats(THREAD, join(root, "state", "requests"))?.lastHttp;
  assert.ok(stats);
  assert.equal(typeof stats.workerMs === "number", workers);
  assert.equal(!!stats.workerStartFailed, !workers);
  assert.equal(stats.rewrite.decodedBefore, Buffer.byteLength(large));
  assert.equal(stats.rewrite.decodedAfter, Buffer.byteLength(sent[1]));
  return Buffer.from(sent[1]);
}

test("Codex keeps exclusions through selection recovery and sends identical streamed bytes after worker startup failure", async t => {
  const worker = await selectionRecovery(t, true);
  const local = await selectionRecovery(t, false);
  assert.equal(worker.length, local.length);
  assert.ok(worker.equals(local));
});

test("HTTP cancellation during the upstream handshake closes the pending socket", async (t) => {
  const { port, upstream } = await fixture(t, () => assert.fail("cancelled request must not reach the upstream"), 10000);
  const connected = new Promise<import("node:net").Socket>((resolve) => upstream.once("connection", resolve));
  const client = request(port);
  t.after(() => client.destroy());
  const socket = await bounded(connected, "synthetic handshake did not start");
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  client.destroy();
  await bounded(closed, "pending upstream socket stayed open after cancellation");
});

test("HTTP client cancellation closes the upstream response", async (t) => {
  let upstreamClosed!: () => void;
  const closed = new Promise<void>((resolve) => { upstreamClosed = resolve; });
  const { port } = await fixture(t, (req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: synthetic\n\n");
    res.once("close", upstreamClosed);
  });
  const client = request(port);
  t.after(() => client.destroy());
  await bounded(new Promise<void>((resolve) => {
    client.once("response", (response) => {
      response.once("data", () => { response.destroy(); client.destroy(); resolve(); });
    });
  }), "client did not receive synthetic data");
  await bounded(closed, "upstream stayed open after client cancellation");
});

test("a truncated upstream HTTP response closes the client stream", async (t) => {
  let drop!: () => void;
  const { port } = await fixture(t, (req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: incomplete\n\n");
    drop = () => res.destroy();
  });
  const client = request(port);
  t.after(() => client.destroy());
  await bounded(new Promise<void>((resolve) => {
    client.once("response", (response) => {
      response.on("error", () => {});
      response.once("close", resolve);
      response.once("data", () => drop());
    });
  }), "client hung after the upstream response broke");
});

test("a complete HTTP response keeps its status, headers, and bytes", async (t) => {
  const expected = Buffer.from([0, 255, 10, 128, 42]);
  const { port } = await fixture(t, (req, res) => {
    req.resume();
    res.writeHead(201, { "content-type": "application/octet-stream", "x-synthetic": "unchanged" });
    res.end(expected);
  });
  const client = request(port);
  const result = await bounded(new Promise<{ status: number; header: unknown; body: Buffer }>((resolve, reject) => {
    client.once("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode!, header: response.headers["x-synthetic"], body: Buffer.concat(chunks) }));
    });
  }), "complete response did not finish");
  assert.deepEqual(result, { status: 201, header: "unchanged", body: expected });
});

test("only a successfully delivered Claude rewrite contributes usage, once, at its final decoded size", async t => {
  const original = Buffer.from(JSON.stringify({
    tools: [{ name: "Read", input_schema: { type: "object" } }], messages: usualRequest(),
  }));
  const attempts: Buffer[] = [];
  let mode = "";
  const { port, root } = await fixture(t, async (req, res) => {
    const sent = gunzipSync(await buffer(req));
    attempts.push(sent);
    if (mode === "error") res.writeHead(500).end("failed");
    else if (mode === "truncated") {
      res.writeHead(200, { "content-length": "500" });
      res.write("partial");
      setTimeout(() => res.destroy(), 30);
    } else if (mode === "fallback" ? !sent.equals(original) : attempts.length === 1) {
      res.writeHead(400).end("invalid thinking signature");
    } else res.writeHead(200).end("{}");
  });
  const { t: transcript, p1 } = usualSession();
  const dir = join(root, "projects", "synthetic");
  mkdirSync(dir, { recursive: true });
  let sequence = 0;
  const run = async (scenario: string) => {
    attempts.length = 0;
    mode = scenario;
    const session = "11111111-2222-4333-8444-55555555555" + ++sequence;
    writeFileSync(join(dir, session + ".jsonl"), transcript.records.map(r => JSON.stringify(r)).join("\n") + "\n");
    writeSelection({ threadId: session, auto: false, unchecked: { [p1 + "#1"]: { id: "IMG-002", at: new Date().toISOString() } } }, join(root, "claude", "selection"));
    return bounded(new Promise<number>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port, path: "/v1/messages", method: "POST",
        headers: { "x-claude-code-session-id": session, "content-encoding": "gzip", "content-type": "application/json" } }, res => {
        res.once("error", () => resolve(-1));
        res.once("end", () => resolve(res.statusCode!));
        res.resume();
      });
      req.once("error", reject);
      req.end(gzipSync(original));
    }), scenario + " did not settle", 5000);
  };
  assert.equal(await run("error"), 500);
  assert.equal(await run("truncated"), -1);
  assert.equal(await run("fallback"), 200);
  assert(attempts.length > 1);
  assert.deepEqual(attempts.at(-1), original);
  assert.equal(readUsage(root).totals.requests, 0);
  assert.equal(await run("retry"), 200);
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[1].length, attempts[0].length);
  // Wait for the engine process to finish handling its last response.
  await fetch("http://127.0.0.1:" + port + "/__cam/health").then(res => res.text());
  const { requests, images, omitted, bytesReduced } = readUsage(root).totals;
  assert.deepEqual([requests, images, omitted, bytesReduced], [1, 4, 1, original.length - attempts[1].length]);
});

// 2026-10-19: Node leaves an upgraded socket without an 'error' listener of its own. Codex resetting the connection
// the engine had just declined with 426 threw there and stopped the engine (four probe engines at once).
test("a declined WebSocket upgrade that the client resets leaves the engine running", async (t) => {
  const { port, root } = await fixture(t, () => assert.fail("a declined upgrade must not reach the upstream"), 0, ["--force-http"]);
  startThread(join(root, "sessions"), THREAD, { source: "cli" });
  writeSelection({ threadId: THREAD, auto: true, autoSince: new Date().toISOString(), unchecked: {} }, join(root, "selection"));
  const identity = "X-Codex-Turn-Metadata: " + JSON.stringify({ thread_id: THREAD, turn_id: "t1" });
  for (let i = 0; i < 5; i++) {
    const socket = net.connect(port, "127.0.0.1");
    socket.on("error", () => {});
    const answer = await bounded(new Promise<string>((resolve) => {
      socket.once("data", (chunk) => { resolve(String(chunk)); socket.resetAndDestroy(); });
      socket.write(["GET /backend-api/codex/responses HTTP/1.1", `Host: 127.0.0.1:${port}`, ...(i ? [identity] : []),
        "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "", ""].join("\r\n"));
    }), `upgrade ${i + 1} got no answer`);
    assert.match(answer, /^HTTP\/1\.1 426 /);
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  const status = await bounded(new Promise<number>((resolve, reject) => {
    http.get({ hostname: "127.0.0.1", port, path: "/__cam/health" }, (response) => { response.resume(); resolve(response.statusCode ?? 0); }).on("error", reject);
  }), "the engine did not answer after the resets");
  assert.equal(status, 200);
});

test("the normal engine refuses conflicting thread identities before a managed upgrade", async t => {
  const { port, root } = await fixture(t, () => assert.fail("upgrade unexpectedly reached upstream"));
  startThread(join(root, "sessions"), THREAD, { source: "cli" });
  writeSelection({ threadId: THREAD, auto: true, autoSince: new Date().toISOString(), unchecked: {} }, join(root, "selection"));
  const status = await bounded(new Promise<number>((resolve, reject) => {
    const req = http.get({ hostname: "127.0.0.1", port, path: "/backend-api/codex/responses", headers: {
      "x-codex-turn-metadata": JSON.stringify({ thread_id: THREAD, turn_id: "t" }),
      "thread-id": THREAD.slice(0,-1)+"e",
      connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13",
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    } }, res => { res.resume(); resolve(res.statusCode!); });
    req.once("error", reject);
    req.once("upgrade", (_, socket) => { socket.destroy(); resolve(101); });
  }), "default engine did not decline the automatic task");
  assert.equal(status, 426);
});

function dialUpgrade(port: number, thread?: string) {
  return http.get({ hostname: "127.0.0.1", port, path: "/backend-api/codex/responses", agent: false, headers: {
    ...(thread && { "x-codex-turn-metadata": JSON.stringify({ thread_id: thread, turn_id: "t" }) }),
    connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
  } });
}

test("a failed managed WS dial asks only that thread for HTTP without submitting a request", async t => {
  let posts = 0, upgrades = 0;
  const { port, upstream, root } = await fixture(t, (req, res) => {
    assert.equal(req.method, "POST");
    posts++;
    req.resume();
    res.end("{}");
  });
  const other = THREAD.slice(0, -1) + "e";
  for (const threadId of [THREAD, other]) {
    startThread(join(root, "sessions"), threadId, { source: "cli" });
    writeSelection({ threadId, auto: true, autoSince: new Date().toISOString(), unchecked: {} }, join(root, "selection"));
  }
  const status = (thread?: string) => bounded(new Promise<number>((resolve, reject) => {
    const req = dialUpgrade(port, thread);
    req.once("error", reject);
    req.once("response", res => { res.resume(); resolve(res.statusCode!); });
  }), "WS upgrade hung");
  const address = upstream.address() as net.AddressInfo;
  await new Promise<void>(resolve => upstream.close(() => resolve()));
  assert.equal(await status(THREAD), 426);
  assert.equal(await status(), 502, "transparent tunnels keep their original dial failure");

  upstream.on("upgrade", (_, socket) => {
    upgrades++;
    socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  });
  await new Promise<void>(resolve => upstream.listen(address.port, address.address, resolve));
  assert.equal(await status(THREAD), 426);
  assert.equal(upgrades, 0);
  assert.equal(await status(other), 401);
  assert.equal(await status(other), 401, "real responses do not trigger a cooldown");
  assert.equal(upgrades, 2);
  assert.equal(posts, 0);
  const result = await bounded(new Promise<number>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: "/backend-api/codex/responses", agent: false, method: "POST",
      headers: { "x-codex-turn-metadata": JSON.stringify({ thread_id: THREAD, turn_id: "t" }), "content-type": "application/json" } },
      res => { res.resume(); resolve(res.statusCode!); });
    req.once("error", reject);
    req.end(JSON.stringify({ input: [] }));
  }), "HTTP retry hung", 5000);
  assert.equal(result, 200);
  assert.equal(posts, 1);
});

test("only an unanswered managed Upgrade requests HTTP and cools the affected thread", async t => {
  const { port, upstream, root } = await fixture(t, () => assert.fail("the engine must not replay the task"));
  const other = THREAD.slice(0, -1) + "e";
  for (const threadId of [THREAD, other]) {
    startThread(join(root, "sessions"), threadId, { source: "cli" });
    writeSelection({ threadId, auto: true, autoSince: new Date().toISOString(), unchecked: {} }, join(root, "selection"));
  }
  let upgrades = 0, mode = "end";
  upstream.on("upgrade", (_, socket, head) => {
    upgrades++;
    assert.equal(head.length, 0);
    socket.on("data", () => assert.fail("no task may precede the handshake"));
    socket.on("error", () => {});
    if (mode === "reset") (socket as net.Socket).resetAndDestroy();
    else if (mode === "partial") socket.end("HTTP/1.1 401 Unauthorized\r\n");
    else if (mode === "reject") socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
    else if (mode === "end") socket.end();
  });
  const status = (thread?: string) => bounded(new Promise<number>(resolve => {
    const req = dialUpgrade(port, thread);
    req.once("error", () => resolve(0));
    req.once("response", res => { res.resume(); resolve(res.statusCode!); });
  }), "unanswered upgrade hung");
  assert.equal(await status(), 0, "a transparent tunnel cannot synthesize a 426");
  assert.equal(await status(THREAD), 426);
  assert.equal(await status(THREAD), 426);
  assert.equal(upgrades, 2);
  mode = "partial";
  assert.equal(await status(other), 0, "even a partial reply precludes a local 426");
  mode = "reject";
  assert.equal(await status(other), 403);
  mode = "hold";
  const waiting = new Promise<Duplex>(resolve => upstream.once("upgrade", (_, socket) => resolve(socket)));
  const client = dialUpgrade(port, other);
  client.on("error", () => {});
  const pending = await bounded(waiting, "managed upgrade did not reach upstream");
  const cancelled = new Promise<void>(resolve => {
    pending.once("end", () => pending.destroy()); // HTTP upgrade sockets allow a half-close.
    pending.once("close", () => resolve());
  });
  client.destroy();
  await bounded(cancelled, "cancelled handshake stayed open");
  mode = "reset";
  assert.equal(await status(other), 426);
  assert.equal(upgrades, 6, "cancelling the previous client must not start a cooldown");
  assert.equal(await status(other), 426);
  assert.equal(upgrades, 6);
});

test("cancelling a managed WS dial closes the pending socket without a cooldown", async t => {
  const { port, upstream, root } = await fixture(t, () => assert.fail("unexpected POST"), 10000);
  startThread(join(root, "sessions"), THREAD, { source: "cli" });
  writeSelection({ threadId: THREAD, auto: true, autoSince: new Date().toISOString(), unchecked: {} }, join(root, "selection"));
  for (let i = 0; i < 2; i++) {
    const connected = new Promise<net.Socket>(resolve => upstream.once("connection", resolve));
    const client = dialUpgrade(port, THREAD);
    client.on("error", () => {});
    t.after(() => client.destroy());
    const socket = await bounded(connected, "managed WS dial was suppressed");
    const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
    client.destroy();
    await bounded(closed, "cancelled WS dial stayed open");
  }
});

// Exercise the actual proxy routing, with two fresh TCP upgrades and the
// selection file shared between the fixture and the engine child process.
test("managed ChatGPT sockets reapply automatic selection on reconnect and refuse a stale delta before HTTP fallback", async t => {
  type Json = Record<string, any>;
  const path = "/backend-api/codex/responses";
  const posted: Json[] = [], sent: Json[] = [], destinations: string[] = [];
  const { port, upstream, root } = await fixture(t, async (req, res) => {
    const data = Buffer.concat(await Array.fromAsync(req));
    posted.push(JSON.parse(data.toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  const user = (text: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
  const call = (call_id: string) => ({ type: "function_call", name: "read_stage", call_id, arguments: "{}" });
  const result = (call_id: string, bytes: Buffer) => ({ type: "function_call_output", call_id,
    output: [{ type: "input_image", image_url: "data:image/png;base64," + bytes.toString("base64") }] });
  const answer = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done" }] };
  const record = (...values: Json[]) => values.map(v => line("response_item", v)).join("");
  const initial = { type: "input_image", image_url: "data:image/png;base64," + png(2, 2, () => [0, 255, 0]).toString("base64") };
  const prompt = user("First");
  const first = { ...prompt, id: "upload", content: [...prompt.content, initial] };
  const next = user("Next"), a = result("a", red), b = result("b", blue);
  const file = startThread(join(root, "sessions"), THREAD, { source: "vscode" }, 0, turn("t1") + record(first));
  const dir = join(root, "selection"), at = new Date().toISOString();
  const selection = { threadId: THREAD, auto: true, autoSince: at, unchecked: {} };
  writeSelection(selection, dir);
  const frame = (obj: Json, masked: boolean) => wsFrame(1, Buffer.from(JSON.stringify(obj)), { masked, deflate: true });
  upstream.on("upgrade", (req, socket) => {
    destinations.push(req.headers.host + req.url!);
    socket.on("error", () => {});
    socket.write(["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket",
      "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "Sec-WebSocket-Extensions: permessage-deflate", "", ""].join("\r\n"));
    const read = new WsDecoder({ masked: true, deflate: true, maxBytes: 1024 * 1024 });
    socket.on("data", chunk => {
      for (const msg of read.push(chunk)) {
        if (msg.opcode === 8) { socket.end(); return; }
        sent.push(JSON.parse(msg.data.toString("utf8")));
        const item = sent.length === 1 ? call("a") : sent.length === 3 ? call("b") : answer;
        socket.write(frame({ type: "response.completed", response: { id: "r" + sent.length, status: "completed", output: [item] } }, false));
      }
    });
  });
  const headers = (turn_id: string, thread_id = THREAD) => ({ authorization: "Bearer eyJ.synthetic.token", "chatgpt-account-id": "acct",
    "x-codex-turn-metadata": JSON.stringify({ thread_id, turn_id }) });
  const open = (turnId: string, thread = THREAD) => bounded(new Promise<Duplex | number>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, agent: false, headers: { ...headers(turnId, thread), connection: "Upgrade",
      upgrade: "websocket", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13",
      "sec-websocket-extensions": "permessage-deflate; client_max_window_bits" } });
    req.once("upgrade", (res, socket) => {
      assert.equal(res.statusCode, 101);
      socket.on("error", () => {});
      t.after(() => socket.destroy());
      resolve(socket);
    });
    req.once("response", res => { res.resume(); resolve(res.statusCode!); });
    req.once("error", reject);
    req.end();
  }), "upgrade timeout", 5000);
  async function connect(turn_id: string) {
    const socket = await open(turn_id);
    assert(typeof socket !== "number", "expected a managed upgrade, got " + socket);
    const read = new WsDecoder({ masked: false, deflate: true, maxBytes: 1024 * 1024 });
    const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
    const codes: number[] = [];
    socket.on("data", chunk => {
      for (const msg of read.push(chunk)) {
        if (msg.opcode === 8) codes.push(msg.data.readUInt16BE());
        else socket.emit("reply", JSON.parse(msg.data.toString("utf8")).response.id);
      }
    });
    const send = (input: Json[], previous_response_id?: string) => {
      socket.write(frame({ type: "response.create", input, previous_response_id, client_metadata: { thread_id: THREAD, turn_id } }, true));
    };
    const exchange = (input: Json[], previous?: string) => bounded(new Promise<string>(resolve => {
      socket.once("reply", resolve);
      send(input, previous);
    }), "missing response", 5000);
    return { send, exchange, codes, closed };
  }
  const one = await connect("t1");
  const r1 = await one.exchange([first]);
  appendFileSync(file, record(call("a"), a));
  assert.equal(await one.exchange([a], r1), "r2");
  await bounded(one.closed, "completed turn did not close", 5000);
  assert.deepEqual(one.codes, [1000]);
  assert.equal(sent[0].input[0].role, "developer");
  assert.match(sent[0].input[1].content.at(-2).text, /IMG-001/);
  assert.deepEqual(sent[0].input[1].content.at(-1), initial);
  assert.equal(sent[1].previous_response_id, "r1");
  assert.equal(sent[1].input.length, 2);
  assert.deepEqual(sent[1].input[1],{type:"message",role:"developer",content:[{type:"input_text",text:""}]});
  assert.equal(sent[1].input[0].call_id, "a");
  assert.match(sent[1].input[0].output[0].text, /IMG-002/);
  assert.deepEqual(sent[1].input[0].output[1], a.output[0]);
  appendFileSync(file, record(answer) + turn("t2") + record(next));
  const full = [first, call("a"), a, answer, next];
  const two = await connect("t2");
  const r3 = await two.exchange(full);
  assert.equal(r3, "r3");
  assert.equal(sent[2].previous_response_id, undefined);
  assert(!JSON.stringify(sent[2]).includes(initial.image_url));
  assert(!JSON.stringify(sent[2]).includes(a.output[0].image_url));
  assert.match(sent[2].input.find((item: Json) => item.id === first.id).content.at(-1).text, /IMG-001/);
  assert.match(sent[2].input.find((item: Json) => item.type === a.type).output[0].text, /IMG-002/);
  appendFileSync(file, record(call("b"), b));
  writeSelection({ ...selection, auto: false, unchecked: { "function_call_output:b#0": { id: "IMG-003", at } } }, dir);
  two.send([b], r3);
  await bounded(two.closed, "stale connection stayed open", 5000);
  assert.equal(sent.length, 3, "unchecked bytes reached the WS provider");
  assert.equal(await open("t2"), 426);
  assert.deepEqual(destinations, ["chatgpt.com" + path, "chatgpt.com" + path]);
  const status = await bounded(new Promise<number>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, agent: false, method: "POST",
      headers: { ...headers("t2"), "content-type": "application/json" } }, res => { res.resume(); resolve(res.statusCode!); });
    req.once("error", reject);
    req.end(JSON.stringify({ input: [...full, call("b"), b] }));
  }), "HTTP retry timeout", 5000);
  assert.equal(status, 200);
  assert.equal(posted.length, 1);
  assert(JSON.stringify(posted[0]).includes(initial.image_url));
  assert(JSON.stringify(posted[0]).includes(a.output[0].image_url));
  assert(!JSON.stringify(posted[0]).includes(b.output[0].image_url));
  assert.match(posted[0].input.at(-1).output[0].text, /IMG-003/);
  // Restoring automatic mode cannot bypass this thread's fallback interval.
  writeSelection(selection, dir);
  assert.equal(await open("t2"), 426);
  assert.equal(destinations.length, 2);
  // The fallback interval is local to THREAD. A valid upgrade for a second
  // task cannot carry a payload still bound to the first one.
  const other = THREAD.slice(0, -1) + "e";
  startThread(join(root, "sessions"), other, { source: "cli" }, 0, turn("t2") + record(next));
  writeSelection({ ...selection, threadId: other }, dir);
  const socket = await open("t2", other);
  assert(typeof socket !== "number");
  const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
  socket.resume();
  socket.write(frame({ type: "response.create", input: full, client_metadata: { thread_id: THREAD, turn_id: "t2" } }, true));
  await bounded(closed, "foreign request did not close the upgraded socket", 5000);
  assert.equal(destinations.length, 3);
  assert.equal(sent.length, 3, "another task's request reached the provider");
  // The first full request, its image-bearing delta, the next full request,
  // and a single HTTP replay. Neither the stale nor the foreign frame counted.
  const { requests, images, omitted } = readUsage(root).totals;
  assert.deepEqual([requests, images, omitted], [4, 7, 3]);
});

// 2026-10-22: Codex logged in with an API key sends its key through the plugin's base URL; the engine passes it on
// to api.openai.com/v1, where Codex would send it without the plugin. A ChatGPT login still goes to chatgpt.com.
test("Codex's API-key requests reach api.openai.com/v1, over HTTP and WebSocket", async (t) => {
  const seen: { host?: string; url?: string; auth?: string }[] = [];
  const { port, upstream } = await fixture(t, (req, res) => {
    req.resume();
    seen.push({ host: req.headers.host, url: req.url, auth: req.headers.authorization });
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const post = (headers: Record<string, string>) => bounded(new Promise<number>((resolve, reject) => {
    const body = JSON.stringify({ input: [] });
    const client = http.request({ hostname: "127.0.0.1", port, path: "/backend-api/codex/responses", method: "POST", agent: false, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers } }, (response) => { response.resume(); response.on("end", () => resolve(response.statusCode ?? 0)); });
    client.on("error", reject);
    client.end(body);
  }), "request did not finish");
  assert.equal(await post({ authorization: "Bearer sk-test-not-a-real-key" }), 200);
  assert.equal(await post({ authorization: "Bearer eyJ.synthetic.token", "chatgpt-account-id": "acct" }), 200);
  assert.deepEqual(seen, [
    { host: "api.openai.com", url: "/v1/responses", auth: "Bearer sk-test-not-a-real-key" },
    { host: "chatgpt.com", url: "/backend-api/codex/responses", auth: "Bearer eyJ.synthetic.token" },
  ]);
  const upgraded = new Promise<{ host?: string; url?: string }>((resolve) => upstream.once("upgrade", (req, socket) => {
    socket.on("error", () => {});
    resolve({ host: req.headers.host, url: req.url });
    socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
  }));
  const socket = net.connect(port, "127.0.0.1");
  socket.on("error", () => {});
  t.after(() => socket.destroy());
  socket.write(["GET /backend-api/codex/responses HTTP/1.1", `Host: 127.0.0.1:${port}`, "Authorization: Bearer sk-test-not-a-real-key", "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "", ""].join("\r\n"));
  assert.deepEqual(await bounded(upgraded, "upgrade did not reach the upstream"), { host: "api.openai.com", url: "/v1/responses" });
});

type Item = Record<string, any>;

async function generatedReplay(t: TestContext, enabled: boolean) {
  // Scale the 464×464 PNGs and the decimal 6 MB budget by the same area factor.
  // Six fit, seven cross the limit, and four fit after a batch is retired.
  const prior = process.env.CAM_GENERATED_BUDGET_MB;
  if (enabled) process.env.CAM_GENERATED_BUDGET_MB = "0.375";
  else delete process.env.CAM_GENERATED_BUDGET_MB;
  t.after(() => {
    if (prior === undefined) delete process.env.CAM_GENERATED_BUDGET_MB;
    else process.env.CAM_GENERATED_BUDGET_MB = prior;
  });
  const sent: string[] = [];
  const { port, root, upstream } = await fixture(t, async (req, res) => {
    sent.push((await buffer(req)).toString());
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  setHandoff(root, false);
  // The in-process MCP handler must use the same isolated home as the proxy child.
  for (const key of ["CAM_DATA_DIR", "CODEX_HOME", "CODEX_SQLITE_HOME"]) {
    const old = process.env[key];
    process.env[key] = root;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const reader = toolsFor("en").find(tool => tool.name === "cam_view_image")!;
  const tools = [{ type: "function", name: reader.name, parameters: reader.inputSchema }];
  const message = (text: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
  const input: Item[] = [message("boat")];
  let n = 83;
  const channel = () => { n ^= n << 13; n ^= n >>> 17; n ^= n << 5; return n & 255; };
  const drafts: Item[][] = Array.from({ length: 10 }, (_, i) => {
    const call_id = "boat" + i;
    const image_url = "data:image/png;base64," + png(116, 116, () => [channel(), channel(), channel()]).toString("base64");
    return [
      { type: "custom_tool_call", name: "exec", call_id, input: "generatedImage(await tools.image_gen__imagegen({}))" },
      { type: "custom_tool_call_output", call_id, output: [{ type: "input_text", text: "ok" },
        { type: "input_image", image_url },
        { type: "input_text", text: "Generated images are saved to /generated_images as /generated_images/example.png" }] },
    ];
  });
  const refs = findImages(drafts.flat());
  const sessions = join(root, "sessions"), at = new Date().toISOString();
  const record = (item: Item) => line("response_item", item);
  const start = (turn_id: string) => turn(turn_id) + line("turn_context", { turn_id, disabled_plugin_ids: [] });
  const file = startThread(sessions, THREAD, {}, 0, start("t1") + record(input[0]));
  writeSelection({ threadId: THREAD, auto: true, autoSince: at, autoAt: at, unchecked: {},
    pinned: { [refs[0].key]: { id: "IMG-001", at } } }, join(root, "selection"));
  function append(...items: Item[]) {
    input.push(...items);
    appendFileSync(file, items.map(record).join(""));
  }
  const path = "/backend-api/codex/responses";
  const claim = { thread_id: THREAD, turn_id: "t1" };
  async function send(fields: Item = {}, metadata: Item = {}, endpoint = path) {
    const target = endpoint.startsWith("/__cam/") ? port + 1 : port;
    const response = await fetch("http://127.0.0.1:" + target + endpoint, { method: "POST", headers: {
      "content-type": "application/json", authorization: "Bearer eyJ.synthetic.token", "chatgpt-account-id": "acct",
      "x-codex-turn-metadata": JSON.stringify({ ...claim, ...metadata }),
    }, body: JSON.stringify({ input, tools, tool_choice: "auto", ...fields }), signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 200, await response.text());
    assert.equal(sent.length, 1);
    const wire = sent.shift()!;
    const items: Item[] = JSON.parse(wire).input;
    const kept = findImages(items).map(image => refs.findIndex(ref => ref.contentId === image.contentId) + 1);
    return { wire, items, kept };
  }
  return { root, upstream, sessions, file, claim, input, drafts, append, send, path, message, start };
}

test("local consecutive images keep every original by default", async t => {
  const f = await generatedReplay(t, false);
  f.append(...f.drafts.flat());
  assert.deepEqual((await f.send()).kept, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("local consecutive images batch full HTTP replays, retain pins and recover omitted drafts by ID", async t => {
  const f = await generatedReplay(t, true);
  f.append(...f.drafts.slice(0, 6).flat());
  let previous = await f.send();
  assert.deepEqual(previous.kept, [1, 2, 3, 4, 5, 6]);
  const batches = [[1, 5, 6, 7], [1, 5, 6, 7, 8], [1, 5, 6, 7, 8, 9], [1, 8, 9, 10]];
  for (const [i, kept] of batches.entries()) {
    const count = i + 7;
    f.append(...f.drafts[count - 1]);
    const before = readFileSync(f.file);
    const current = await f.send();
    assert.ok((await f.send()).wire === current.wire, "retry changed the replay at draft " + count);
    assert.ok(readFileSync(f.file).equals(before));
    assert.deepEqual(current.kept, kept);
    if (count === 8 || count === 9) {
      assert.ok(JSON.stringify(current.items.slice(0, previous.items.length)) === JSON.stringify(previous.items),
        "appending draft " + count + " changed the previous request prefix");
    }
    previous = current;
  }
  assert.ok(Buffer.byteLength(previous.wire) < Buffer.byteLength(JSON.stringify(f.input)) / 2);
  const omitted = f.drafts.slice(1, 7).map(([call], i) => {
    const result = previous.items.find(item => item.call_id === call.call_id && item.type === "custom_tool_call_output")!;
    assert.ok(result.output.every((p: Item) => p.type === "input_text"));
    const id = result.output.map((p: Item) => p.text).join("\n").match(/IMG-\d+/)?.[0];
    assert.equal(id, "IMG-00" + (i + 2));
    return id;
  });
  const call_id = "recall", args = { ids: omitted };
  f.append({ type: "function_call", name: "cam_view_image", call_id, arguments: JSON.stringify(args) });
  const before = readFileSync(f.file);
  const result = callTool("cam_view_image", args, { threadId: THREAD, callId: call_id,
    "x-codex-turn-metadata": f.claim }, f.sessions);
  assert.equal(result.isError, false);
  assert.ok(readFileSync(f.file).equals(before));
  const output = result.content.map((p: Item) => p.type === "text" ? { type: "input_text", text: p.text }
    : { type: "input_image", image_url: "data:" + p.mimeType + ";base64," + p.data });
  const images = output.filter((p: Item) => p.type === "input_image");
  assert.equal(images.length, omitted.length);
  for (const [i, id] of omitted.entries()) assert.ok(images[i].image_url === f.drafts[i + 1][1].output[1].image_url, id);
  f.append({ type: "function_call_output", call_id, output });
  appendFileSync(f.file, line("event_msg", { type: "task_complete", turn_id: "t1" }) + f.start("t2"));
  f.append(f.message("text only"));
  assert.deepEqual((await f.send({}, { turn_id: "t2" })).kept, [1]);
});

test("local consecutive images need a main-thread full replay and a usable reader in the live turn", async t => {
  const f = await generatedReplay(t, true);
  f.append(...f.drafts.flat());
  const all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.deepEqual((await f.send({}, {}, f.path + "/compact")).kept, all);
  assert.deepEqual((await f.send({ tools: [] })).kept, all);
  assert.deepEqual((await f.send({ tools: [{ type: "function", name: "cam_view_image" }] })).kept, all);
  assert.deepEqual((await f.send({ tool_choice: "none" })).kept, all);
  assert.deepEqual((await f.send({ previous_response_id: "prior" })).kept, all);
  const other = THREAD.slice(0, -1) + "e";
  assert.deepEqual((await f.send({}, { forked_from_thread_id: other })).kept, all);
  const baseUrl = "http://127.0.0.1:" + (f.upstream.address() as net.AddressInfo).port + "/v1";
  const route = registerRoute({ platform: "codex", baseUrl }, f.root);
  assert.deepEqual((await f.send({}, {}, "/__cam/routes/" + route.id + "/responses")).kept, all);
  assert.deepEqual((await f.send()).kept, [1, 8, 9, 10]);
  // Revoke after the last result, then retry exactly the previously accepted request.
  appendFileSync(f.file, line("turn_context", { turn_id: "t1", disabled_plugin_ids: ["codex-attachment-manager"] }));
  assert.deepEqual((await f.send()).kept, all);
  const denied = callTool("cam_view_image", { ids: ["IMG-002"] }, { threadId: THREAD, "x-codex-turn-metadata": f.claim }, f.sessions);
  assert.equal(denied.isError, true);
  assert.ok(denied.content.every((p: Item) => p.type === "text"));
});
