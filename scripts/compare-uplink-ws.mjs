// Node 24+. Conditional WS comparison only, no provider, sockets or real session data.
// A simulated client retries a previously observed eligible fork on a new connection.
// The earlier observation, fixture writes, host frame generation, TLS and RTT are excluded.
// The "initial" timer includes the upgrade gate, paced GET, 101 and first request/reply.
// Frame byte/throughput columns exclude the GET, whose metrics are separate.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { setImmediate as yieldLoop, setTimeout as sleep } from "node:timers/promises";

const scratch = join(import.meta.dirname, "../local/direct-trial");
mkdirSync(scratch, { recursive: true });
using temp = mkdtempDisposableSync(join(scratch, "ws-uplink-"));
const home = temp.path;
Object.assign(process.env, { HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
  TMP: home, TEMP: home, TMPDIR: home, CAM_DATA_DIR: join(home, "data"), CODEX_HOME: join(home, "codex"),
  CLAUDE_CONFIG_DIR: join(home, "claude"), GEMINI_HOME: join(home, "gemini"),
  CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1", NO_PROXY: "*" });
const { requestIdentity, rewriteBody } = await import("../plugin/src/adapters/codex/engine.ts");
const { ForkReplayHints } = await import("../plugin/src/adapters/codex/fork-replay.ts");
const { wsUpgrade } = await import("../plugin/src/adapters/codex/ws-input.ts");
const { WsRecovery } = await import("../plugin/src/adapters/codex/ws-recovery.ts");
const { manageSocket } = await import("../plugin/src/adapters/codex/ws.ts");
const { wsFrame, WsDecoder } = await import("../plugin/src/core/engine/ws-frames.ts");
const { encodePngRgba } = await import("../plugin/src/core/thumbnail.ts");
const { writeSelection } = await import("../plugin/src/core/selection.ts");
const { WS_INPUT_LIMIT } = await import("../plugin/src/adapters/codex/replay.ts");

const key = "dGhlIHNhbXBsZSBub25jZQ==", meta = "x-codex-turn-metadata";
const handshake = Buffer.from("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
  "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n");
const text = text => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
const row = (type, payload) => JSON.stringify({ type, payload }) + "\n";
const frame = (data, masked) => wsFrame(1, Buffer.from(JSON.stringify(data)), { masked });
const stream = () => new Duplex({ read() {}, write(chunk, _, done) { this.emit("sent", chunk); done(); } });
async function forward(from, to, bytes) {
  const arrived = once(to, "sent", { signal: AbortSignal.timeout(10000) });
  from.push(bytes);
  return (await arrived)[0];
}

// Only the final hop is paced. Deliver successive portions after their cumulative
// deadlines, never before. A short spin avoids rounding tiny frames up to 1 ms.
// Measure the actual last-byte arrival before the final synchronous decoder call.
async function upload(raw, mbps, receive) {
  const started = performance.now();
  let arrived, bytes = 0;
  while (bytes < raw.length) {
    const end = Math.min(bytes + 256 * 1024, raw.length);
    const deadline = started + end * 8 / (mbps * 1000);
    const left = deadline - performance.now();
    // Windows can round a short sleep up by a full scheduler tick.
    if (left > 22) await sleep(left - 18);
    while (deadline - performance.now() > 3) await yieldLoop();
    do { arrived = performance.now(); } while (arrived < deadline);
    const part = raw.subarray(bytes, end);
    receive(part);
    bytes += part.length;
  }
  const uploadMs = arrived - started;
  return { bytes, uploadMs, actualMbps: bytes * 8 / (1000 * uploadMs) };
}

// Same 48 turns, 16 assets and 144 positions as the full HTTP scenario.
// Scale the PNGs down to fit the fork admission limit, never raise the cap.
// Reuse exactly the same PNGs at every speed. Each route in a pair gets
// identical masked source frames, metadata, parent cutoff, calls and replies.
const images = Array.from({ length: 16 }, () => ({ type: "input_image", image_url:
  "data:image/png;base64," + encodePngRgba(64, 64, randomBytes(64 * 64 * 4)).toString("base64") }));
function sample() {
  const threadId = randomUUID(), parent = randomUUID(), turn_id = randomUUID();
  // Keep the directory scan size invariant across pairs.
  const sessionsDir = join(home, threadId, "sessions"), dir = join(home, threadId, "selection");
  const history = [], current = { ...text("Check the filename"), id: "q49" };
  const day = new Date().toISOString().slice(0, 10);
  const folder = join(sessionsDir, ...day.split("-"));
  mkdirSync(folder, { recursive: true });
  const path = id => join(folder, "rollout-" + day + "T00-00-00-" + id + ".jsonl");
  let prior = row("session_meta", { id: parent, source: "cli" });
  for (let n = 0; n < 48; n++) {
    const old = { ...text("References " + n), id: "q" + n };
    old.content.push(...Array.from({ length: 3 }, (_, i) => images[(3 * n + i) % images.length]));
    const reply = { type: "message", role: "assistant", id: "a" + n, content: [{ type: "output_text", text: "OK " + n }] };
    const turn_id = randomUUID();
    prior += row("event_msg", { type: "task_started", turn_id }) + row("turn_context", { turn_id, disabled_plugin_ids: [] })
      + row("response_item", old) + row("response_item", reply) + row("event_msg", { type: "task_complete", turn_id });
    history.push(old, reply);
  }
  writeFileSync(path(parent), prior + row("response_item", text("outside-cutoff")));
  writeFileSync(path(threadId), row("session_meta", { id: threadId, source: "vscode", forked_from_id: parent,
    history_base: { thread_id: parent, end_byte_offset: Buffer.byteLength(prior), end_ordinal_exclusive: 1 + 48 * 5 } }) +
    row("event_msg", { type: "task_started", turn_id }) + row("turn_context", { turn_id, disabled_plugin_ids: [] }) +
    row("response_item", current));
  writeSelection({ threadId, auto: true, unchecked: {}, autoSince: new Date().toISOString() }, dir);
  const fork = { forked_from_thread_id: parent };
  const headers = { host: "mock.invalid", connection: "Upgrade", upgrade: "websocket",
    "sec-websocket-version": "13", "sec-websocket-key": key, [meta]: JSON.stringify({ thread_id: threadId, ...fork }) };
  const get = Buffer.from(["GET /responses HTTP/1.1", ...Object.entries(headers).map(([k,v]) => k + ": " + v),
    "", ""].join("\r\n"));
  const client_metadata = { thread_id: threadId, turn_id, [meta]: JSON.stringify(fork) };
  const steps = Array.from({ length: 6 }, (_, i) => {
    const input = i ? [{ type: "function_call_output", call_id: "c" + i,
      output: ("result " + i + " sample text ").repeat(3000).slice(0, 48 * 1024) }] : [...history, current];
    const body = { type: "response.create", client_metadata, input, ...(i && { previous_response_id: "r" + i }) };
    const call = { type: "function_call", call_id: "c" + (i+1), name: "tool", arguments: "{}" };
    const output = i < 5 ? [call] : [{ type: "message", role: "assistant" }];
    const reply = frame({ type: "response.completed", response: { id: "r" + (i+1), status: "completed", output } }, false);
    return { body, wire: frame(body, true), reply, call };
  });

  // Reproduce a recent qualifying observation via the real rewrite and hint
  // gates. This does not measure whether a client will actually attempt WS.
  const hints = new ForkReplayHints();
  const observe = hints.begin(requestIdentity({ [meta]: JSON.stringify({ thread_id: threadId, turn_id, ...fork }) }));
  const raw = Buffer.from(JSON.stringify({ input: steps[0].body.input }));
  const priorRewrite = rewriteBody(raw, undefined, threadId, sessionsDir, dir, turn_id, parent);
  assert.equal(priorRewrite.report.replaced.length, 144);
  observe(raw.length, priorRewrite.report);
  assert.ok(hints.eligible(requestIdentity(headers)));
  const expected = JSON.parse(priorRewrite.body).input;
  assert.deepEqual(expected.at(-1), current);
  const retained = expected.filter(item => item.role !== "developer");
  assert.equal(retained.length, history.length + 1);
  for (const [i, item] of history.entries()) {
    if (i % 2) assert.deepEqual(retained[i], item);
    else {
      assert.equal(retained[i].id, item.id);
      assert.deepEqual(retained[i].content[0], item.content[0]);
      assert.equal(retained[i].content.length, 4);
      for (const p of retained[i].content.slice(1)) assert.match(p.text, /IMG-\d{3,}/);
    }
  }
  return { threadId, sessionsDir, dir, headers, get, steps, file: path(threadId), hints, expected };
}

async function run({ threadId, sessionsDir, dir, headers, get, steps, file, hints, expected }, route, mbps, trial, order) {
  const managed = route === "cam";
  const client = stream(), server = stream(), logs = [], samples = [];
  const decoder = new WsDecoder({ masked: true, deflate: false, maxBytes: 4 * 1024 ** 2 });
  try {
    const start = performance.now();
    if (managed) {
      const identity = requestIdentity(headers);
      const { attempt, wsReason } = wsUpgrade({ method: "GET", headers }, identity, {
        sessionsDir, dir, official: true, allowFork: !process.env.CAM_MAX_BODY_MIB?.trim() && hints.eligible(identity),
        recovering: () => false, open: id => new WsRecovery().open(id),
      });
      assert.ok(attempt?.verifiedFork, wsReason);
      manageSocket(client, server, Buffer.alloc(0), { ...attempt, key, threadId, sessionsDir, dir,
        native: false, log: row => logs.push(row), onResponseUsage() {} });
    } else {
      client.pipe(server);
      server.pipe(client);
    }
    const setup = await upload(get, mbps, part => assert.deepEqual(part, get));
    assert.deepEqual(await forward(server, client, handshake), handshake);
    for (const [step, { wire, body, reply }] of steps.entries()) {
      if (managed && step) appendFileSync(file,
        row("response_item", steps[step-1].call) + row("response_item", body.input[0]));
      const sent = performance.now();
      const outbound = await forward(client, server, wire);
      const ready = performance.now();
      const messages = [];
      const timing = await upload(outbound, mbps, part => messages.push(...decoder.push(part)));
      assert.equal(messages.length, 1);
      assert.equal(messages[0].opcode, 1);
      assert.equal(messages[0].bytes, timing.bytes);
      const received = JSON.parse(messages[0].data);
      const answer = await forward(server, client, reply);
      const end = performance.now();
      assert.deepEqual(answer, reply);
      assert.deepEqual(received, managed && !step ? { ...body, input: expected } : body);
      const wireImages = received.input.flatMap(item => item.content ?? []).filter(p => p.type === "input_image").length;
      assert.equal(wireImages, managed || step ? 0 : 144);
      if (managed) {
        assert.equal(logs[step].frame, "input");
        assert.equal(logs[step].delta, step > 0);
        assert.equal(logs[step].wireImages, 0);
        assert.equal(logs[step].upBytes, timing.bytes);
        assert.equal(logs[step].requestBytes, wire.length);
        assert.doesNotMatch(messages[0].data.toString(), /outside-cutoff|data:image|input_image/);
      }
      samples.push({ phase: step ? "delta" : "initial", route, mbps, trial, order, step,
        totalMs: end - (step ? sent : start), setupMs: step ? 0 : sent - start, requestMs: end - sent,
        setupBytes: step ? 0 : setup.bytes, setupUploadMs: step ? 0 : setup.uploadMs,
        prepareMs: ready - sent, inBytes: wire.length, ...timing, replyBytes: answer.length,
        previousResponseId: received.previous_response_id ?? null, wireImages,
        transport: "simulated-ws-uncompressed", verifiedFork: managed, verified: true });
    }
    decoder.finish();
    if (managed) assert.equal(logs.at(-1).frame, "complete");
    return samples;
  } finally { client.destroy(); server.destroy(); }
}

// A conditional next query with a pre-existing upstream state. Never
// simulate success for a 202 MB WS opening: check the framing refusal
// separately. Reuse the measured warm POST, without charging retry time.
async function fallback(filename) {
  const rows = readFileSync(filename, "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line));
  const pairs = Map.groupBy(rows.filter(r => !r.smoke), r => JSON.stringify([r.run, r.mbps, r.trial]));
  assert.ok(pairs.size);
  const query = text("Check the filename");
  query.id = "q49";
  for (const group of pairs.values()) {
    const direct = group.find(r => r.route === "direct" && r.phase === "shared");
    const cam = group.find(r => r.route === "cam" && r.phase === "warm");
    assert.ok(direct && cam && group.length === 3 && direct.deliveredImages === 144 && cam.deliveredImages === 0);
    assert.equal(cam.inputSha256, direct.decodedSha256);
    assert.equal(cam.decodedBefore, direct.decodedAfter);
    const header = Buffer.alloc(14);
    header[0] = 0x81;
    header[1] = 0xff;
    header.writeBigUInt64BE(BigInt(direct.decodedAfter), 2);
    assert.throws(() => new WsDecoder({ masked: true, deflate: false, maxBytes: WS_INPUT_LIMIT * 2 }).push(header),
      /message too large/);
    const { run, mbps, trial } = direct;
    const state = new Map([["prior_" + direct.inputSha256, { positions: 144, next: query }]]);
    const body = { type: "response.create", model: "offline", previous_response_id: [...state.keys()][0], input: [query] };
    const wire = frame(body, true), reply = frame({}, false);
    const client = stream(), server = stream(), messages = [];
    const decoder = new WsDecoder({ masked: true, deflate: false, maxBytes: WS_INPUT_LIMIT });
    client.pipe(server);
    server.pipe(client);
    try {
      const start = performance.now();
      const outbound = await forward(client, server, wire);
      const timing = await upload(outbound, mbps, part => messages.push(...decoder.push(part)));
      assert.equal(messages.length, 1);
      const parsed = JSON.parse(messages[0].data);
      const prior = state.get(parsed.previous_response_id);
      assert.equal(prior.positions, 144);
      assert.deepEqual(parsed.input, [prior.next]);
      const answer = await forward(server, client, reply);
      const totalMs = performance.now() - start;
      decoder.finish();
      assert.deepEqual(answer, reply);
      assert.deepEqual(parsed, body);
      console.log(JSON.stringify({ run, mbps, trial, route: "direct", phase: "conditional",
        path: "simulated-existing-ws", historyImages: 144, verified: true, rejectedOversizeHeader: true,
        inBytes: wire.length, ...timing, totalMs }));
      console.log(JSON.stringify({ ...cam, phase: "conditional", reusedPhase: "warm", verified: true }));
    } finally { client.destroy(); server.destroy(); }
  }
}

const option = process.argv[2];
const speeds = option?.startsWith("--rates=") ? option.slice(8).split(",").map(Number) :
  [10, 20, 50, 100, 200, 300, 400, 500, 800, 1000];
assert.ok(speeds.every(x => Number.isFinite(x) && x >= 1 && x <= 10000) && new Set(speeds).size === speeds.length);
assert.ok(!option || option === "--fallback" || option.startsWith("--rates="));
const runId = randomUUID();
let pair = 0;
if (process.argv[2] === "--fallback") await fallback(process.argv[3]);
else for (let trial = 1; trial <= 3; trial++) {
  for (const mbps of trial === 2 ? speeds.toReversed() : speeds) {
    const input = sample(), samples = [];
    const routes = pair++ % 2 ? ["cam", "direct"] : ["direct", "cam"];
    for (const [i, route] of routes.entries()) samples.push(...await run(input, route, mbps, trial, i+1));
    for (const result of samples) console.log(JSON.stringify({ run: runId, ...result }));
  }
}
