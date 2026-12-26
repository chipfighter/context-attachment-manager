// One disposable process per arm. The provider checks the bytes it actually received.
// The dynamic-tool arms test transport only. Plugin arms use an isolated marketplace install.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { createConnection } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { runCodex } from "../../plugin/src/adapters/codex/codexcli.ts";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { manageSocket, WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { WsRecovery } from "../../plugin/src/adapters/codex/ws-recovery.ts";
import { decodeBody, encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { AppServer } from "../src/appserver.ts";
import { projectAudio } from "./c1-project.ts";
import { loopbackRequest } from "./v20-replay-host.ts";

type Json = Record<string, any>;
const promptHttp = process.argv[2] === "audio-prompt";
const audioHttp = promptHttp || process.argv[2] === "audio-http" || process.argv[2] === "audio-reconnect";
const reconnect = process.argv[2] === "plugin-reconnect" || process.argv[2] === "audio-reconnect";
const direct = process.argv[2] === "plugin-delta";
const marketplace = process.argv[2] === "plugin" || process.argv[2] === "plugin-reconnect" || direct;
const arm = direct ? "delta" : marketplace || audioHttp ? "fallback" : process.argv[2], cli = process.env.CAM_FIXTURE_CLI;
assert(cli && process.env.CAM_FIXTURE_ROOT === process.cwd() && process.env.OPENAI_API_KEY === "sk-test-only-c1" &&
  ["current", "fallback", "delta"].includes(arm), "Use c1-ws-host.ts");
const version = runCodex(cli, ["--version"]).output.match(/codex-cli ([\d.]+)/)?.[1];
assert.equal(version, "0.179.0");
const model = "gpt-6.3-astra", tool = "cam_listen";
const wav = readFileSync(join(process.env.HOME!, "fixture.wav"));
assert.equal(wav.length, 192044);
let marker = audioHttp ? "CAM-AUDIO-" + randomUUID().replaceAll("-", "") :
  "Awaiting media. This receipt contains no sound. " + randomUUID();
const callId = "call_audio";
const recovery = new WsRecovery(), live = new Set<Duplex>();
const upstream: Json[] = [], frames: Json[] = [], upgrades: number[] = [];
let threadId = "", turnId = "", executions = 0, projectedDeltas = 0, httpPosts = 0, warmups = 0;
let initial: Json[], wsClosed = 0, httpFinished = false, projectedFull = 0;
const callType = marketplace ? "custom_tool_call" : "function_call";
const outputs = (q: Json): Json[] => q.input.filter((i: Json) => i.type === callType + "_output");
function authorized(req: IncomingMessage) {
  return loopbackRequest(req) && (!req.headers.authorization || req.headers.authorization === "Bearer " + dummy);
}
function expand(q: Json) {
  const slot = plugin ? plugin.verify(q.previous_response_id ? [...initial, plugin.item, ...q.input] : q.input, turnId)
    : { callId, marker, wav };
  if (!plugin) assert.equal(executions, 1);
  marker = slot.marker;
  const result = projectAudio(q.input, [slot]);
  assert.equal(result.count, 1);
  return Buffer.from(JSON.stringify({ ...q, input: result.input }));
}

function inspectResult(q: Json) {
  assert.equal(q.client_metadata.thread_id, threadId);
  assert.equal(q.client_metadata.turn_id, turnId);
  if (reconnect) {
    assert(!q.previous_response_id);
    assert.deepEqual(q.input.slice(0, initial.length), initial);
    projectedFull++;
  } else {
    assert.equal(q.previous_response_id, "resp_tool");
    assert.equal(q.input.length, 1);
    projectedDeltas++;
  }
}

// The audio-http arms use the real prepare, without expanding the WS frame.
// The fixture owns the call ID and also checks the complete HTTP replay.
function requiresHttp(turn: string, q: Json) {
  const results = outputs(q);
  if (promptHttp) {
    assert(!turnId && !results.length && q.model === model);
    turnId = turn;
    initial = q.input;
    return true;
  }
  if (!results.length) return false;
  assert.equal(executions, 1);
  assert.equal(turn, turnId);
  assert.equal(results.length, 1);
  assert.equal(results[0].call_id, callId);
  assert(JSON.stringify(results).includes(marker));
  assert(!JSON.stringify(q).includes('"audio_url"'));
  inspectResult(q);
  return true;
}

// Only the original isolated C1 experiments wrap prepare. In the fallback arm, presenting the
// expanded candidate to the unmodified media guard must produce a real Refusal.
// The delta experiment instead substitutes the final body after text validation.
// It cannot establish production prefix accounting or replay safety across turns.
if (arm !== "current" && !audioHttp) {
  const prepare = WsTurn.prototype.prepare;
  WsTurn.prototype.prepare = async function (data) {
    const q = JSON.parse(data.toString());
    if (!outputs(q).length) return prepare.call(this, data);
    assert(!data.includes('"audio_url"'));
    inspectResult(q);
    if (arm === "fallback") return prepare.call(this, expand(q));
    const prepared = await prepare.call(this, data);
    assert.equal(prepared.stats.delta, true);
    return { ...prepared, data: expand(JSON.parse(prepared.data.toString())) };
  };
}

function respond(wire: "ws" | "http", data: Buffer, encoded: number, emit: (e: Json) => void) {
  const q = JSON.parse(data.toString());
  const warm = q.generate === false, results = outputs(q), received = results.length > 0;
  const id = warm ? "resp_warm" : received ? "resp_ack" : "resp_tool";
  if (warm) {
    assert.equal(upstream.length, 0);
    warmups++;
    assert.equal(q.input.length, 0);
  } else {
    assert.equal(q.model, model);
    assert.equal(upstream.length, Number(received));
    if (!received) {
      if (q.previous_response_id) assert(warmups === 1 && q.previous_response_id === "resp_warm");
      assert(q.input.some((i: Json) => i.role === "user"));
      assert(!data.includes(marker));
      initial = q.input;
      if (plugin) {
        plugin.activate(q.client_metadata);
        turnId = q.client_metadata.turn_id;
      }
    } else {
      assert.equal(results.length, 1);
      assert.equal(results[0].call_id, callId);
      const all = typeof results[0].output === "string" ? [{ type: "input_text", text: results[0].output }] : results[0].output;
      const parts = plugin ? all.slice(-2) : all;
      assert.equal(parts[0].type, "input_text");
      assert.equal(parts[0].text, marker);
      if (wire === "ws") {
        assert.equal(q.previous_response_id, "resp_tool");
        assert.equal(q.input.length, 1);
      } else {
        assert(!q.previous_response_id);
        assert(q.input.some((i: Json) => i.role === "user"));
        const calls = q.input.filter((i: Json) => i.type === callType);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].call_id, callId);
        assert.equal(calls[0].name, plugin?.item.name ?? tool);
        assert(q.input.indexOf(calls[0]) < q.input.indexOf(results[0]));
        assert.deepEqual(q.input.slice(0, q.input.indexOf(calls[0])), initial);
      }
      assert.equal(parts.length, arm === "current" ? 1 : 2);
      if (parts.length === 2) {
        assert.equal(parts[1].type, "input_audio");
        assert.equal(parts[1].audio_url, "data:audio/wav;base64," + wav.toString("base64"));
        assert(Buffer.from(parts[1].audio_url.split(",")[1], "base64").equals(wav));
      }
    }
    const audio = data.toString().split('"audio_url"').length - 1;
    assert.equal(audio, Number(received && arm !== "current"));
    upstream.push({ wire, results: results.length, audio, decoded: data.length, encoded });
  }
  const response = { id, model, status: "in_progress", output: [] };
  emit({ type: "response.created", response });
  const output: Json[] = [];
  if (!warm) {
    const item = received ? { type: "message", id: "msg_ack", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: arm === "current" ? "TEXT_ONLY" : "WAV_MATCH", annotations: [] }] } :
      plugin?.item ?? { type: "function_call", id: "fc_1", call_id: callId, name: tool, arguments: "{}", status: "completed" };
    output.push(item);
    emit({ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } });
    emit({ type: "response.output_item.done", output_index: 0, item });
  }
  emit({ type: "response.completed", response: { ...response, status: "completed", output } });
}
async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  return address.port;
}
function track(socket: Duplex) {
  live.add(socket);
  socket.on("error", () => socket.destroy());
  socket.once("close", () => live.delete(socket));
}
async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}
const peer = createServer(async (req, res) => {
  assert(loopbackRequest(req) && !req.headers.authorization && req.method === "POST");
  const raw = await body(req);
  const decoded = decodeBody(raw, req.headers["content-encoding"]);
  assert(decoded);
  res.writeHead(200, { "content-type": "text/event-stream" });
  respond("http", decoded, raw.length, e => res.write("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n"));
  res.end();
});
peer.on("upgrade", (req, socket, head) => {
  assert(loopbackRequest(req) && !req.headers.authorization);
  track(socket);
  const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
    "Sec-WebSocket-Accept: " + accept + "\r\nSec-WebSocket-Extensions: permessage-deflate; client_no_context_takeover; server_no_context_takeover\r\n\r\n");
  const decoder = new WsDecoder({ masked: true, deflate: true, noContext: true, maxBytes: 1024 ** 2 });
  socket.once("end", () => socket.end());
  socket.once("close", () => {
    decoder.finish(); // A partially delivered result frame also fails the probe.
    wsClosed++;
  });
  function read(chunk: Buffer) {
    for (const m of decoder.push(chunk)) {
      if (m.opcode === 8) return socket.end(wsFrame(8, m.data, { masked: false }));
      if (m.opcode === 9) { socket.write(wsFrame(10, m.data, { masked: false })); continue; }
      assert.equal(m.opcode, 1);
      respond("ws", m.data, m.bytes, e => socket.write(wsFrame(1, Buffer.from(JSON.stringify(e)), { masked: false, deflate: true })));
      // Force the tool result to be the first input on a new socket.
      if (reconnect && upstream.length === 1 && upgrades.length === 1)
        socket.write(wsFrame(8, Buffer.from([3, 232]), { masked: false }));
    }
  }
  socket.on("data", read);
  read(head);
});
const port = await listen(peer);
const bridge = createServer(async (req, res) => {
  if (!authorized(req) || req.method !== "POST") { res.writeHead(404).end(); return; }
  assert.equal(arm, "fallback");
  const firstPrompt = promptHttp && !httpPosts;
  assert(++httpPosts <= (promptHttp ? 2 : 1));
  const meta = JSON.parse(String(req.headers["x-codex-turn-metadata"]));
  assert.equal(meta.thread_id, threadId);
  assert.equal(meta.turn_id, turnId);
  const enc = req.headers["content-encoding"];
  const raw = await body(req);
  const original = decodeBody(raw, enc);
  assert(original && original.includes(marker) === !firstPrompt && !original.includes('"audio_url"'));
  plugin?.verify(JSON.parse(original.toString()).input, turnId);
  const rewritten = rewriteBody(raw, enc, threadId, sessionsDir, dir, turnId);
  const q = JSON.parse(decodeBody(rewritten.body, enc)!.toString());
  if (firstPrompt) {
    assert(!q.previous_response_id);
    assert.deepEqual(q.input, initial);
  }
  const out = firstPrompt ? rewritten.body : encodeBody(expand(q), enc);
  const send = request({ host: "127.0.0.1", port, path: "/responses", method: "POST",
    headers: { "content-length": out.length, ...(enc ? { "content-encoding": enc } : {}) } }, reply => {
    assert.equal(reply.statusCode, 200);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.once("finish", () => { if (!firstPrompt) httpFinished = true; });
    reply.pipe(res);
  });
  send.end(out);
});
bridge.on("upgrade", async (req, client, head) => {
  if (!authorized(req)) { client.destroy(); return; }
  track(client);
  for (let n = 0; n < 100 && !threadId; n++) await sleep(5);
  assert(threadId && req.headers["thread-id"] === threadId);
  const attempt = recovery.open(threadId);
  upgrades.push(attempt ? 101 : 426);
  if (!attempt) {
    client.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    return;
  }
  const key = req.headers["sec-websocket-key"], offer = req.headers["sec-websocket-extensions"];
  assert(key && offer?.includes("permessage-deflate"));
  const socket = createConnection({ host: "127.0.0.1", port });
  track(socket);
  client.on("close", () => socket.destroy());
  socket.on("close", () => client.destroy());
  socket.on("connect", () => {
    socket.write("GET /responses HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
      "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Extensions: " + offer + "\r\n\r\n");
    manageSocket(client, socket, head, { threadId, sessionsDir, dir, key, offer, ...attempt,
      audioHttp: audioHttp ? requiresHttp : undefined,
      log: ({ frame, reason, delta }) => frames.push({ frame, reason, delta }) });
  });
});
const url = "http://127.0.0.1:" + await listen(bridge);
const dummy = marketplace ? (await import("./c1-client.ts")).dummy : "sk-test-only-c1";
const plugin = marketplace ? (await import("./c1-ws-plugin.ts")).install(url, wav, callId) : undefined;
using bin = plugin?.bin;
const sessionsDir = join(plugin?.home ?? process.env.CODEX_HOME!, "sessions");
const dir = join(plugin?.data ?? process.env.CAM_DATA_DIR!, "selection");
const args = ['model_provider="openai"', 'model="' + model + '"', 'model_reasoning_effort="low"',
  'openai_base_url="' + url + '/backend-api/codex"', 'chatgpt_base_url="' + url + '"',
  'features.respect_system_proxy=false', 'features.apps=false', 'features.plugins=false', 'notify=[]',
  'check_for_update_on_startup=false', 'analytics.enabled=false', 'features.code_mode=false', 'features.code_mode_only=false'];
const app = plugin?.app ?? new AppServer(cli, args.flatMap(a => ["-c", a]), {}, join(process.cwd(), "app.log"), (method, p) => {
  if (method !== "item/tool/call") return;
  assert.equal(p.threadId, threadId);
  assert.equal(p.callId, callId);
  assert.equal(p.tool, tool);
  assert(p.turnId);
  turnId = p.turnId;
  executions++;
  return { success: true, contentItems: [{ type: "inputText", text: marker }] };
});
try {
  await app.initialize({ experimentalApi: true });
  const { config } = await app.request("config/read", { includeLayers: false });
  assert.equal(config.openai_base_url, url + "/backend-api/codex");
  assert.equal(config.chatgpt_base_url, url);
  const started = await app.request("thread/start", { cwd: plugin?.work ?? process.cwd(), model, modelProvider: "openai",
    approvalPolicy: "never", sandbox: "read-only", ephemeral: false, baseInstructions: "Offline fixture.",
    dynamicTools: plugin ? undefined : [{ type: "function", name: tool, description: "Return a synthetic receipt.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false } }] }, 15000);
  threadId = started.thread.id;
  await plugin?.bind(started);
  const at = new Date().toISOString();
  writeSelection({ threadId, unchecked: {}, auto: true, autoAt: at, autoSince: at }, dir);
  const { turn } = await app.request("turn/start", { threadId, effort: "low",
    input: [{ type: "text", text: "Check the fixture.", text_elements: [] }] }, 15000);
  const done = await app.waitFor(n => n.method === "turn/completed" && n.params.turn.id === turn.id, 25000);
  const replies = app.notifications.filter(n => n.method === "item/completed" && n.params.item.type === "agentMessage" &&
    n.params.turnId === turn.id).map(n => n.params.item.text);
  const retries = app.notifications.filter(n => n.params.willRetry).length;
  const errors = app.notifications.filter(n => n.method === "error").length;
  const status = done.params.turn.status;
  const audit = plugin?.summary();
  executions = audit?.executions ?? executions;
  console.log(JSON.stringify({ version, arm: process.argv[2], audit, model, warmups, upgrades, projectedDeltas, projectedFull, httpPosts, executions, frames, upstream,
    wavBytes: wav.length, retries, errors, status, replies, wsClosed, httpFinished }));
  assert.equal(turnId, turn.id);
  assert.equal(status, "completed");
  assert.equal(executions, 1);
  assert.deepEqual(replies, [arm === "current" ? "TEXT_ONLY" : "WAV_MATCH"]);
  // The CLI may start the first turn before it gets a chance to prewarm.
  assert(warmups <= 1 && warmups === frames.filter(f => f.frame === "warmup").length);
  assert.equal(projectedDeltas, Number(arm !== "current" && !reconnect && !promptHttp));
  assert.equal(projectedFull, Number(reconnect));
  assert.equal(httpPosts, promptHttp ? 2 : Number(arm === "fallback"));
  assert.equal(httpFinished, arm === "fallback");
  if (arm === "fallback") assert.equal(wsClosed, reconnect ? 2 : 1);
  assert.equal(frames.filter(f => f.frame === "complete").length, Number(arm !== "fallback"));
  assert.deepEqual(upgrades, reconnect ? [101, 101, 426] : arm === "fallback" ? [101, 426] : [101]);
  assert.deepEqual(upstream.map(q => q.wire), [promptHttp ? "http" : "ws", arm === "fallback" ? "http" : "ws"]);
  assert.deepEqual(frames.filter(f => f.frame === "input").map(f => f.delta),
    promptHttp ? [] : arm === "fallback" ? [false] : [false, true]);
  assert.deepEqual(frames.filter(f => f.frame.includes("fallback")).map(f => f.reason),
    arm === "fallback" ? [audioHttp ? "audio requires HTTP" : "media requires HTTP"] : []);
  assert.equal(retries, 0);
  assert.equal(errors, 0);
} finally {
  plugin?.deactivate();
  if (threadId) await app.request("thread/archive", { threadId }, 5000).catch(() => { process.exitCode = 1; });
  await app.stop(3000);
  for (const socket of live) socket.destroy();
  for (const server of [bridge, peer]) { server.closeAllConnections(); server.close(); }
}
