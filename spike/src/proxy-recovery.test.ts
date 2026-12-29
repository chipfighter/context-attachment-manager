// Exercise the production proxy across client retries. Only the TLS handshake is replaced.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempDisposableSync, realpathSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { readRequestStats } from "../../plugin/src/core/request-stats.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { assistant, line, red, startThread, THREAD, turn, upload } from "./testfixtures.ts";

const path = "/backend-api/codex/responses";
const done = JSON.stringify({ object: "response", status: "completed", id: "r" });
const { NGHTTP2_INTERNAL_ERROR, NGHTTP2_ENHANCE_YOUR_CALM, NGHTTP2_CANCEL } = http2.constants;
const resets = { internal: NGHTTP2_INTERNAL_ERROR, calm: NGHTTP2_ENHANCE_YOUR_CALM,
  cancel: NGHTTP2_CANCEL, protocol: http2.constants.NGHTTP2_PROTOCOL_ERROR };
type Outcome = keyof typeof resets | 200 | 413 | 503;
type Item = Record<string, any>;
type Sent = { version: string; input: Item[]; connection?: number };
const image = red.toString("base64");

async function fixture(t: TestContext) {
  // Handoff requires a canonical home. On macOS TMPDIR can start at
  // /var, which resolves to /private/var and fails the ownership check.
  const tmp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-recovery-"));
  const root = tmp.path;
  const seen: Sent[] = [];
  let outcome: Outcome | ((stream: http2.ServerHttp2Stream) => void) = 200;
  const h1 = http.createServer();
  const h2 = http2.createServer();
  let sessions = 0;
  h2.on("session", session => {
    const connection = ++sessions;
    session.on("error", () => {});
    session.on("stream", async (stream, headers) => {
      stream.on("error", () => {});
      assert.equal(headers[":method"], "POST");
      assert.equal(headers[":authority"], "chatgpt.com");
      assert.equal(headers[":path"], path);
      seen.push({ version: "2", input: JSON.parse((await buffer(stream)).toString()).input, connection });
      if (typeof outcome === "function") return outcome(stream);
      if (typeof outcome === "string") return stream.close(resets[outcome]);
      stream.respond({ ":status": outcome, "content-type": "application/json" });
      stream.end(outcome === 200 ? done : "{}");
    });
  });
  let upgrades = 0;
  h1.on("upgrade", (_, socket) => {
    upgrades++;
    socket.end("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n");
  });
  const connections = new WeakSet();
  h1.on("request", async (request, response) => {
    assert.equal(request.method, "POST");
    assert.equal(request.headers.host, "chatgpt.com");
    assert.equal(request.url, path);
    assert(!connections.has(request.socket), "recovery reused an HTTP/1.1 connection");
    connections.add(request.socket);
    seen.push({ version: request.httpVersion, input: JSON.parse((await buffer(request)).toString()).input });
    response.writeHead(typeof outcome === "number" ? outcome : 500, { "content-type": "application/json" });
    response.end(outcome === 200 ? done : "{}");
  });
  for (const server of [h1, h2]) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  const port = await engineTestPort("h2");
  const child = spawn(process.execPath, [join(import.meta.dirname, "proxy-http-fixture.ts")], {
    cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: {
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: root, HOME: root, USERPROFILE: root,
      LOCALAPPDATA: root, APPDATA: root, TMP: root, TEMP: root, TMPDIR: root, NO_PROXY: "*",
      CAM_DATA_DIR: root, CODEX_HOME: root, CODEX_SQLITE_HOME: root, CLAUDE_CONFIG_DIR: root, GEMINI_HOME: root,
      CAM_AUTO_UPDATE: "0", CAM_TEST_PROXY_PORT: String(port), CAM_TEST_UPSTREAM_H2: "1",
      CAM_TEST_UPSTREAM_PORT: String((h2.address() as { port: number }).port),
      CAM_TEST_UPSTREAM_H1_PORT: String((h1.address() as { port: number }).port),
    },
  });
  const exit = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exit;
    await Promise.all([h1, h2].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    tmp.remove();
  });
  let output = "";
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => reject(new Error("test proxy exited: " + output)));
    child.stderr!.on("data", data => { output += data; });
    child.stdout!.on("data", data => {
      output += data;
      if (output.includes(`http://127.0.0.1:${port}/`)) resolve();
    });
  });

  let sequence = 0;
  return function thread(mode: "auto" | "manual" | "handoff" = "auto") {
    const threadId = THREAD.slice(0, -4) + String(++sequence).padStart(4, "0");
    const previous = "01a0d301-0000-7000-8000-00000000aaaa";
    const id = "01a0d301-0000-7000-8000-00000000bbbb";
    const begin = (turn_id: string) => turn(turn_id) + line("turn_context", { turn_id, disabled_plugin_ids: [] });
    const picture = upload("msg_1", previous, [["a.png", red]]);
    const reply = assistant("Reviewed.", previous);
    const prompt = line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Summarize." }],
      internal_chat_message_metadata_passthrough: { turn_id: id, content_item_kinds: ["user.text"] } });
    // A matching synthetic owner takes the main-thread path for handoff checks.
    // The ordinary requests have no authorization header and go to a worker.
    const owner = mode === "handoff" ? { creator_user_id: "offline", creator_account_id: "synthetic", cwd: root } : {};
    startThread(join(root, "sessions"), threadId, { source: "cli", ...owner }, 0, begin(previous) + picture + reply + begin(id) + prompt);
    const at = "2026-01-01T00:00:00Z";
    writeSelection(mode === "manual"
      ? { threadId, auto: false, unchecked: { "msg_1#0": { id: "IMG-001", at } } }
      : { threadId, auto: true, autoSince: at, unchecked: {} }, join(root, "selection"));
    const input = [picture, reply, prompt].map(record => JSON.parse(record).payload);
    const body = JSON.stringify({ model: "offline", stream: false, input });
    const metadata = JSON.stringify({ thread_id: threadId, turn_id: id, turn_trigger: "composer" });
    async function upgrade() {
      const before = upgrades;
      const request = http.get({ host: "127.0.0.1", port, path, agent: false, headers: {
        "x-codex-turn-metadata": metadata, connection: "Upgrade", upgrade: "websocket",
        "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      } });
      const [response] = await once(request, "response") as [http.IncomingMessage];
      await buffer(response);
      assert.equal(response.statusCode, 426);
      assert.equal(upgrades, before, "recovery must decline the upgrade locally");
    }
    const newPost = () => http.request({ host: "127.0.0.1", port, path, method: "POST", agent: false, headers: {
      "content-type": "application/json", "chatgpt-account-id": "synthetic",
      ...(mode === "handoff" ? { authorization: "Bearer offline" } : {}),
      "x-codex-turn-metadata": metadata,
    } });
    async function holdProbe() {
      const before = seen.length;
      const request = newPost();
      const receive = once(request, "response");
      const held = new Promise<http2.ServerHttp2Stream>(resolve => { outcome = resolve; });
      request.end(body);
      const stream = await held;
      assert.equal(seen.length, before + 1);
      return async () => {
        const count = seen.length;
        stream.respond({ ":status": 200, "content-type": "application/json" });
        stream.end(done);
        const [response] = await receive as [http.IncomingMessage];
        assert.equal((await buffer(response)).toString(), done);
        assert.equal(seen.length, count);
        return seen[before];
      };
    }
    async function post(result: Outcome | "abort", duringUpload?: () => Promise<void>) {
      const request = newPost();
      if (duringUpload) {
        // Ensure the proxy has accepted the headers before changing link state.
        const ready = once(request, "continue");
        request.setHeader("expect", "100-continue");
        request.flushHeaders();
        await ready;
        await duringUpload();
      }
      const before = seen.length;
      if (result === "abort") {
        request.once("error", () => {});
        const closed = new Promise<number>(resolve => {
          outcome = stream => {
            stream.once("close", () => resolve(stream.rstCode));
            request.destroy();
          };
        });
        request.end(body);
        assert.equal(await closed, NGHTTP2_CANCEL);
        assert.equal(seen.length, before + 1);
        return seen[before];
      }
      outcome = result;
      const receive = once(request, "response");
      request.end(body);
      const [response] = await receive as [http.IncomingMessage];
      const bytes = await buffer(response);
      assert.equal(seen.length, before + 1, "one upstream POST per client attempt");
      assert.equal(response.statusCode, typeof result === "number" ? result : 502);
      if (result === 200) assert.equal(bytes.toString(), done);
      return seen[before];
    }
    async function advance(ms: number) {
      const ack = once(child, "message");
      child.send(ms);
      await ack;
    }
    async function cutResponse(cancel = false) {
      const before = seen.length;
      const request = newPost();
      const pending = once(request, "response");
      const sent = new Promise<http2.ServerHttp2Stream>(resolve => {
        outcome = stream => {
          stream.respond({ ":status": 200, "content-type": "text/event-stream", "content-length": "1000" });
          stream.write("data: partial\n\n");
          resolve(stream);
        };
      });
      request.end(body);
      const [response] = await pending as [http.IncomingMessage];
      const stream = await sent;
      const read = buffer(response);
      const interrupted = assert.rejects(read);
      if (cancel) {
        const closed = new Promise<void>(resolve => stream.once("close", resolve));
        response.destroy();
        await closed;
      } else stream.close(NGHTTP2_INTERNAL_ERROR);
      await interrupted;
      assert.equal(seen.length, before + 1);
      return seen[before];
    }
    async function retireDuringResponse() {
      const before = seen.length;
      const request = newPost();
      const pending = once(request, "response");
      const sent = new Promise<http2.ServerHttp2Stream>(resolve => {
        outcome = stream => {
          stream.respond({ ":status": 200, "content-type": "text/event-stream" });
          stream.write("start\n");
          resolve(stream);
        };
      });
      request.end(body);
      const [response] = await pending as [http.IncomingMessage];
      const stream = await sent;
      const chunks = response[Symbol.asyncIterator]();
      assert.equal((await chunks.next()).value.toString(), "start\n");
      const retire = http.request({ host: "127.0.0.1", port, path: "/__cam/retire", method: "POST", agent: false });
      const retired = once(retire, "response");
      retire.end();
      const [ack] = await retired as [http.IncomingMessage];
      assert.equal(JSON.parse((await buffer(ack)).toString()).pid, child.pid);
      await advance(9 * 60_000);
      stream.write("progress\n");
      assert.equal((await chunks.next()).value.toString(), "progress\n");
      await advance(2 * 60_000);
      await sleep(600); // Allow two retirement sweeps after the old absolute deadline.
      assert.equal(child.exitCode, null);
      stream.end("end\n");
      assert.equal((await chunks.next()).value.toString(), "end\n");
      assert.ok((await chunks.next()).done);
      assert.equal(seen.length, before + 1);
      await exit;
      assert.equal(child.exitCode, 0);
    }
    function usedWorker() {
      const entry = readRequestStats(threadId, join(root, "state", "requests"))?.lastHttp;
      assert.ok(entry);
      return typeof entry.workerMs === "number";
    }
    return { post, upgrade, advance, holdProbe, cutResponse, retireDuringResponse, usedWorker };
  };
}

function automatic(sent: Sent, version = "2") {
  assert.equal(sent.version, version);
  const input = JSON.stringify(sent.input);
  assert(!input.includes(image), "previous image should be omitted");
  assert.match(input, /IMG-001/);
  assert.match(input, /cam_view_image/);
}

test("engine replacement drains a progressing response past ten minutes", { timeout: 20000 }, async t => {
  const thread = await fixture(t);
  await thread().retireDuringResponse();
});

test("Codex HTTP recovery across fresh client attempts", { timeout: 30000 }, async t => {
  const thread = await fixture(t);
  await t.test("a cut after 200 changes the next connection without replaying the request or changing selection", async () => {
    const { post, cutResponse } = thread();
    const cancelled = await cutResponse(true);
    const first = await cutResponse();
    assert.equal(first.connection, cancelled.connection);
    automatic(first);
    const second = await cutResponse();
    assert.notEqual(first.connection, second.connection);
    automatic(second);
    const next = await post(200);
    assert.equal(next.version, "1.1");
    assert.deepEqual(next.input, first.input);
    assert.equal((await thread().post(200)).connection, first.connection);
  });
  await t.test("a protocol reset bypasses only this thread's old connection and reuses a healthy replacement", async () => {
    const { post } = thread();
    const original = await post("protocol");
    automatic(original);
    const replacement = await post(200);
    automatic(replacement);
    assert.notEqual(replacement.connection, original.connection);
    assert.equal((await post(200)).connection, replacement.connection);
    assert.equal((await thread().post(200)).connection, original.connection);
  });
  await t.test("concurrent requests cannot claim another initial probe or override its result", async () => {
    const { post, holdProbe } = thread();
    const original = await post("protocol");
    const release = await holdProbe();
    let probe: Sent;
    try {
      const sibling = await post(200);
      assert.equal(sibling.version, "1.1");
      assert.deepEqual(sibling.input, original.input);
      assert.equal((await thread().post(200)).connection, original.connection);
      assert.equal((await post(503)).version, "1.1");
    } finally { probe = await release(); }
    automatic(probe);
    assert.notEqual(probe.connection, original.connection);
    assert.equal((await post(200)).connection, probe.connection);
  });
  await t.test("two protocol resets on different handshakes isolate the link without suspending selection", async () => {
    const { post, advance } = thread();
    const first = await post("protocol");
    const second = await post("protocol");
    automatic(first);
    automatic(second);
    assert.notEqual(first.connection, second.connection);
    for (const status of [413, 200, 200] as const) {
      const sent = await post(status);
      assert.equal(sent.version, "1.1");
      assert.deepEqual(sent.input, first.input);
    }
    automatic(await thread().post(200));
    await advance(31_000);
    const probe = await post(200);
    automatic(probe);
    assert.notEqual(probe.connection, first.connection);
    assert.notEqual(probe.connection, second.connection);
    assert.equal((await post(200)).connection, probe.connection);
  });
  await t.test("CANCEL without a client abort cools down the initial test and the subsequent probe", async () => {
    const { post, advance } = thread();
    automatic(await post("protocol"));
    automatic(await post("cancel"));
    assert.equal((await post(200)).version, "1.1");
    await advance(31_000);
    automatic(await post("cancel"));
    assert.equal((await post(200)).version, "1.1");
    await advance(31_000);
    assert.equal((await post(200)).version, "1.1");
    await advance(31_000);
    automatic(await post(200));
  });
  await t.test("fast recovery preserves manual exclusions", async () => {
    const { post } = thread("manual");
    for (const result of ["protocol", "protocol", 200] as const) {
      const sent = await post(result);
      assert.equal(sent.version, result === 200 ? "1.1" : "2");
      assert(!JSON.stringify(sent.input).includes(image));
      assert.match(JSON.stringify(sent.input), /IMG-001/);
    }
  });
  await t.test("three pre-header resets switch only this thread and preserve its managed input immediately", async () => {
    const { post, upgrade, advance, usedWorker } = thread();
    const first = await post("internal");
    automatic(first);
    for (let i = 1; i < 3; i++) automatic(await post("internal"));
    await upgrade();
    automatic(await thread().post(200));
    for (const status of [200, 503, 413, 200] as const) {
      const sent = await post(status);
      automatic(sent, "1.1");
      assert.deepEqual(sent.input, first.input);
    }
    assert.equal(usedWorker(), true);
    await advance(121_000);
    const next = await post(200);
    automatic(next);
    assert.deepEqual(next.input, first.input);
  });
  await t.test("main-thread selection survives ENHANCE_YOUR_CALM, 503 and 413 on isolated connections", async () => {
    const { post, usedWorker } = thread("handoff");
    const first = await post("calm");
    automatic(first);
    for (let i = 1; i < 3; i++) automatic(await post("calm"));
    for (const status of [503, 413, 200] as const) {
      const sent = await post(status);
      automatic(sent, "1.1");
      assert.deepEqual(sent.input, first.input);
    }
    assert.equal(usedWorker(), false);
  });
  await t.test("upstream 503 responses, cancelled streams and interrupted streaks do not trigger recovery", async () => {
    const { post } = thread();
    for (const result of [503, "abort", "cancel"] as const) {
      for (let i = 0; i < 3; i++) automatic(await post(result));
      automatic(await post(200));
    }
    for (const status of [200, 503] as const) {
      for (const result of ["internal", "internal", status, "calm", 200] as const) automatic(await post(result));
    }
  });
  await t.test("manual omissions stay private even after transport failures", async () => {
    const { post, advance } = thread("manual");
    const first = await post("internal");
    assert(!JSON.stringify(first.input).includes(image));
    assert.match(JSON.stringify(first.input), /IMG-001/);
    for (const result of ["calm", "internal", 413, 200] as const) {
      const sent = await post(result);
      assert.equal(sent.version, typeof result === "number" ? "1.1" : "2");
      assert.deepEqual(sent.input, first.input);
    }
    await advance(121_000);
    const next = await post(200);
    assert.equal(next.version, "2");
    assert.deepEqual(next.input, first.input);
  });
  await t.test("isolation starts and expires at dispatch even when the upload began earlier", async () => {
    const { post, advance } = thread();
    const first = await post("internal");
    automatic(first);
    automatic(await post("internal"));
    const isolated = await post(200, async () => { automatic(await post("internal")); });
    automatic(isolated, "1.1");
    assert.deepEqual(isolated.input, first.input);
    const expired = await post(200, () => advance(121_000));
    automatic(expired);
    assert.deepEqual(expired.input, first.input);
  });
});
