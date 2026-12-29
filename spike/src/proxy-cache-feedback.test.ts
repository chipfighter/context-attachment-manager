// Run the production proxy in an isolated process. The fixture replaces
// its outbound TLS connection with this test's loopback HTTP server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdtempDisposableSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";
import { png } from "./testkit.ts";

type Item = Record<string, any>;
type Sample = "zero" | "missing" | "no-read" | "hit" | "failed" | "interrupted" | "duplicate" | "gzip" | "oversized" | "child";
const path = "/backend-api/codex/responses";
const pictures = Array.from({ length: 5 }, (_, i) => "data:image/png;base64," +
  png(320, 200, (x, y) => [25 + i * 32, (x * 13) % 256, (y * 19) % 256]).toString("base64"));
const logs = pictures.map((_, i) => Array.from({ length: 420 }, (_, row) =>
  `panel=${i} row=${row} x=24 y=${row * 32} right=296 viewport=320 overflowX=0px`).join("\n"));

function entries(root: string): Item[] {
  const dir = join(root, "proxy");
  return readdirSync(dir).filter(name => name.endsWith(".jsonl")).flatMap(name =>
    readFileSync(join(dir, name), "utf8").trim().split("\n").map(line => JSON.parse(line)));
}

async function fixture(t: TestContext) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-http-feedback-"));
  const root = tmp.path;
  const upstream = http.createServer();
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const port = await engineTestPort("http");
  const child = spawn(process.execPath, [join(import.meta.dirname, "proxy-http-fixture.ts")], {
    cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: {
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: root, HOME: root, USERPROFILE: root,
      LOCALAPPDATA: root, APPDATA: root, TMP: root, TEMP: root, TMPDIR: root, NO_PROXY: "*",
      CAM_DATA_DIR: root, CODEX_HOME: root, CODEX_SQLITE_HOME: root, CLAUDE_CONFIG_DIR: root, GEMINI_HOME: root,
      CAM_AUTO_UPDATE: "0", CAM_UPSTREAM_H2: "0", CAM_TEST_PROXY_PORT: String(port),
      CAM_TEST_UPSTREAM_PORT: String((upstream.address() as { port: number }).port),
    },
  });
  const exit = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exit;
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    tmp.remove();
  });
  let output = "";
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => reject(new Error("test proxy exited: " + output)));
    child.stderr.on("data", data => { output += data; });
    child.stdout.on("data", data => {
      output += data;
      if (output.includes(`http://127.0.0.1:${port}/`)) resolve();
    });
  });

  async function post(thread: string, id: string, input: Item[], reply: Item, stream: boolean, sample: Sample, step: number) {
    const input_tokens = 36000 + step * 30;
    const usage = { input_tokens, output_tokens: 10, total_tokens: input_tokens + 10,
      ...(sample === "no-read" ? {} : { input_tokens_details: { cached_tokens: sample === "hit" ? 35000 : 0 } }) };
    const response = { object: "response", id: "resp_" + id, status: "completed", output: [reply],
      private: sample === "oversized" ? "x".repeat(524288) : "do not log",
      ...(sample === "missing" ? {} : { usage }) };
    const event = "event: response.completed\ndata: " + JSON.stringify({ type: "response.completed", response }) + "\n\n";
    const raw = Buffer.from(stream ? event + (sample === "duplicate" ? event : "") : JSON.stringify(response));
    const body = sample === "gzip" ? gzipSync(raw) : raw;
    const status = sample === "failed" ? 503 : 200;
    let sent!: Item[], interrupt!: () => void;
    upstream.once("request", async (request, res) => {
      assert.equal(request.url, path);
      assert.equal(request.headers["accept-encoding"], "gzip, br");
      sent = JSON.parse((await buffer(request)).toString()).input;
      res.writeHead(status, { "content-type": stream ? "text/event-stream" : "application/json",
        ...(sample === "gzip" ? { "content-encoding": "gzip" } : {}) });
      if (sample === "interrupted") {
        // Even a valid terminal event cannot train until delivery finishes.
        interrupt = () => res.destroy();
        res.write(body);
      } else {
        res.write(body.subarray(0, 15));
        res.end(body.subarray(15));
      }
    });
    const request = http.request({ host: "127.0.0.1", port, path, method: "POST", headers: {
      "content-type": "application/json", "accept-encoding": "gzip, br",
      ...(sample === "child" ? { "x-openai-subagent": "worker" } : {}),
      "x-codex-turn-metadata": JSON.stringify({ thread_id: thread, turn_id: id }),
    } });
    const receive = once(request, "response");
    request.end(JSON.stringify({ model: "offline", instructions: "Review the layout.", store: false, stream, input }));
    const [received] = await receive as [http.IncomingMessage];
    assert.equal(received.statusCode, status);
    if (sample === "interrupted") {
      let bytes = 0;
      received.on("data", chunk => { if ((bytes += chunk.length) === body.length) interrupt(); });
      await assert.rejects(buffer(received), /aborted|reset|premature close/i);
      assert.equal(bytes, body.length);
      assert(!received.complete);
    } else assert.deepEqual(await buffer(received), body);
    return sent;
  }

  let sequence = 0;
  async function run(sample: Sample, stream = true) {
    const thread = THREAD.slice(0, -4) + String(++sequence).padStart(4, "0");
    const file = startThread(join(root, "sessions"), thread, { source: "cli" });
    writeSelection({ threadId: thread, auto: true, autoSince: "2026-01-01T00:00:00Z", unchecked: {} }, join(root, "selection"));
    const input: Item[] = [];
    function record(item: Item) {
      input.push(item);
      appendFileSync(file, line("response_item", item));
    }
    function result(name: string, call_id: string, output: unknown) {
      record({ type: "function_call", call_id, name, arguments: "{}" });
      record({ type: "function_call_output", call_id, output });
    }
    const prompts = ["Inspect each panel and check the grid.", "Write a summary.", "Make it shorter.", "Use bullets.", "Add a title."];
    const sizes: number[] = [];
    const expected: Item[] = [];
    let previous: Item[] = [];
    for (const [step, text] of prompts.entries()) {
      const id = "turn" + step;
      appendFileSync(file, turn(id) + line("turn_context", { turn_id: id, disabled_plugin_ids: [] }));
      record({ type: "message", role: "user", content: [{ type: "input_text", text }],
        internal_chat_message_metadata_passthrough: { turn_id: id, content_item_kinds: ["user.text"] } });
      if (!step) for (const [i, image_url] of pictures.entries()) {
        result("screenshot", "s" + (i + 1), [{ type: "input_image", image_url }]);
        result("inspect_layout", "t" + (i + 1), logs[i]);
      }
      const reply = { type: "message", role: "assistant", content: [{ type: "output_text", text: "All five panels fit." }] };
      // Vary usage independently of the request and retry incomplete deliveries.
      const receipt = sample === "zero" || sample === "missing" || step === 2 ? sample : step < 2 ? "zero" : "missing";
      if (receipt === "zero" || receipt === "hit" || receipt === "no-read")
        expected.push({ turnId: id, inputTokens: 36000 + step * 30, outputTokens: 10,
          ...(receipt === "no-read" ? {} : { cachedTokens: receipt === "hit" ? 35000 : 0 }) });
      let sent = await post(thread, id, input, reply, stream, receipt, step);
      if (receipt === "failed" || receipt === "interrupted") {
        const retry = await post(thread, id, input, reply, stream, "missing", step);
        assert.deepEqual(retry, sent, "the failed attempt changed the retry");
        sent = retry;
      }
      if (step > 1) {
        assert(sent.length > previous.length);
        assert.deepEqual(sent.slice(0, previous.length), previous);
      }
      previous = sent;
      const outputs = sent.filter(i => i.type === "function_call_output");
      assert.deepEqual(outputs.filter(i => i.call_id.startsWith("t")).map(i => i.output), logs);
      const shots = outputs.filter(i => i.call_id.startsWith("s"));
      assert.equal(shots.length, pictures.length);
      sizes.push(shots.filter(({ output }, i) => {
        const image = output.find((p: Item) => p.type === "input_image");
        if (image) assert.equal(image.image_url, pictures[i]);
        else assert(output.some((p: Item) => p.text?.includes("IMG-00" + (i + 1))));
        return !!image;
      }).length);
      record(reply);
    }
    // The test process can receive the last byte before the proxy's finish
    // callback has written the corresponding line.
    let rows = entries(root);
    for (let tries = 0; tries < 100; tries++) {
      const last = rows.find(row => row.threadId === thread && row.turnId === "turn4");
      if (last && (sample !== "zero" || rows.some(row => row.event === "codex-usage" && row.id === last.id))) break;
      await delay(10);
      rows = entries(root);
    }
    const requests = rows.filter(row => row.threadId === thread && row.transport === "http");
    const samples = rows.filter(row => row.event === "codex-usage" && requests.some(req => row.id === req.id));
    assert.deepEqual(samples.map(({ at, engineId, id, event, transport, ...counts }) => {
      assert(Number.isFinite(Date.parse(at)));
      assert.equal(transport, "http");
      assert.equal(typeof engineId, "string");
      return { turnId: requests.find(req => req.id === id && req.engineId === engineId)!.turnId, ...counts };
    }), expected, sample);
    return sizes;
  }
  return { run, root, port, upstream };
}

test("HTTP image decisions are independent of reported cache usage", { timeout: 30000 }, async t => {
  const { run } = await fixture(t);
  const baseline = await run("missing");
  const cold = await run("zero");
  assert.deepEqual(baseline, [5, 0, 0, 0, 0]);
  assert.deepEqual(cold, baseline);
  assert.deepEqual(await run("zero", false), cold);
  for (const mode of ["no-read", "hit", "failed", "interrupted", "duplicate", "gzip", "oversized", "child"] as const) {
    assert.deepEqual(await run(mode), baseline, mode);
  }
});

test("WS usage follows one managed input and only a trustworthy completion", { timeout: 15000 }, async t => {
  const { root, port, upstream } = await fixture(t);
  const user = { type: "message", role: "user", content: [{ type: "input_text", text: "Check" }] };
  startThread(join(root, "sessions"), THREAD, { source: "cli" }, 0, turn("t") + line("response_item", user));
  writeSelection({ threadId: THREAD, auto: true, autoSince: new Date().toISOString(), unchecked: {} }, join(root, "selection"));
  const req = http.request({ host: "127.0.0.1", port, path, agent: false, headers: {
    connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    "sec-websocket-version": "13", "x-codex-turn-metadata": JSON.stringify({ thread_id: THREAD, turn_id: "t" }),
  } });
  const incoming = once(upstream, "upgrade"), upgraded = once(req, "upgrade");
  req.end();
  const [, server] = await incoming;
  server.write(["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket",
    "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "", ""].join("\r\n"));
  const [, client] = await upgraded;
  const wire = new WsDecoder({ masked: true, deflate: false, maxBytes: 1024 * 1024 });
  server.on("data", (chunk: Buffer) => {
    for (const message of wire.push(chunk)) server.emit("input", JSON.parse(message.data.toString()));
  });
  const frame = (event: Item | string) => wsFrame(1, Buffer.from(typeof event === "string" ? event :
    JSON.stringify(event)), { masked: false });
  const completed = (id: string, cached_tokens?: number) => ({ type: "response.completed", response: {
    id, status: "completed", output: [], usage: { input_tokens: 1300, output_tokens: 13,
      input_tokens_details: { cached_tokens }, private: "ignored" } } });
  const exchange = async (events: (Item | string)[], warm = false, claims: Item = {}) => {
    const input = once(server, "input");
    const create = { type: "response.create", ...(warm ? { input: [], generate: false } : { input: [user] }),
      client_metadata: { thread_id: THREAD, turn_id: "t", ...claims } };
    client.write(wsFrame(1, Buffer.from(JSON.stringify(create)), { masked: true }));
    assert.deepEqual((await input)[0], create);
    const bytes = Buffer.concat(events.map(frame));
    const received = new Promise<Buffer>(resolve => {
      const chunks: Buffer[] = [];
      let length = 0;
      const read = (chunk: Buffer) => {
        chunks.push(chunk);
        if ((length += chunk.length) >= bytes.length) {
          client.off("data", read);
          resolve(Buffer.concat(chunks));
        }
      };
      client.on("data", read);
    });
    server.write(bytes);
    assert.deepEqual(await received, bytes);
  };
  try {
    await exchange([completed("warm", 0)], true);
    await exchange([{ type: "response.created", response: { id: "a" } }, completed("a", 0), completed("a", 0)]);
    await exchange([completed("b")]);
    await exchange([{ type: "response.failed", response: { id: "c" } }, completed("c", 1200)]);
    await exchange([completed("d", 1301)]);
    await exchange([JSON.stringify(completed("e", 1)).replace('"cached_tokens":1', '"cached_tokens":2,"cached_tokens":1')]);
    await exchange([{ ...completed("f", 1000), extra: "x".repeat(524288) }]);
    await exchange([completed("g", 500)], false, { agent_path: "/root/child" });
    await exchange([completed("h", 1200)]);
    const rows = entries(root);
    const inputs = rows.filter(row => row.frame === "input");
    assert.deepEqual(inputs.map(row => row.inputSeq), [1, 2, 3, 4, 5, 6, 7, 8]);
    const panel = readFileSync(join(root, "state", "requests", THREAD + ".json"), "utf8");
    assert.equal(JSON.parse(panel).latest.frame, "input");
    assert.doesNotMatch(panel, /"engineId"|"inputSeq"|"inputTokens"|"cachedTokens"|"outputTokens"/);
    assert.equal(typeof inputs[0].engineId, "string");
    const common = { transport: "websocket", engineId: inputs[0].engineId, id: inputs[0].id, inputTokens: 1300, outputTokens: 13 };
    assert.deepEqual(rows.filter(row => row.event === "codex-usage").map(({ at, event, ...sample }) => sample), [
      { ...common, inputSeq: 1, cachedTokens: 0 }, { ...common, inputSeq: 2 }, { ...common, inputSeq: 8, cachedTokens: 1200 },
    ]);
    assert(!rows.some(row => row.frame === "observe-fallback" || row.event === "engine-error"));
  } finally {
    client.destroy();
    server.destroy();
  }
});
