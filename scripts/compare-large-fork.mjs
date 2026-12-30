// Node 24+. In-memory WS peers, generated PNGs and isolated rollouts only.
// node scripts/compare-large-fork.mjs [--smoke | --mb=264 | --mb=460]
// Force the same pre-encoded, uncompressed wire sequence on both routes.
// No CLI, actual network, provider inference or inference about natural transport.
// The host has already compacted. MB describes *visible rollout* bytes, never
// the size of a successful frame. Fixture writes, frame generation and HTTP
// retries are excluded. firstResultMs includes admission, 101 and prewarm.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, statSync } from "node:fs";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

const option = process.argv[2], smoke = option === "--smoke";
const mixed = process.argv.includes("--mixed"), aged = process.argv.includes("--aged");
assert.ok(process.argv.slice(3).every(opt => ["--mixed", "--aged"].includes(opt)));
assert.ok([undefined, "--smoke", "--mb=264", "--mb=460"].includes(option));
const sizes = smoke ? [28] : option ? [Number(option.slice(5))] : [264, 460];
const scratch = join(import.meta.dirname, "../local/large-fork");
mkdirSync(scratch, { recursive: true });
using temp = mkdtempDisposableSync(join(scratch, "ws-"));
const home = temp.path;
Object.assign(process.env, { HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
  TMP: home, TEMP: home, TMPDIR: home, CAM_DATA_DIR: join(home, "data"), CODEX_HOME: join(home, "codex"),
  CLAUDE_CONFIG_DIR: join(home, "claude"), GEMINI_HOME: join(home, "gemini"),
  CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1", NO_PROXY: "*" });
assert.ok(!process.env.CAM_MAX_BODY_MIB?.trim(), "use the default request cap");
const { requestIdentity } = await import("../plugin/src/adapters/codex/engine.ts");
const { wsUpgrade } = await import("../plugin/src/adapters/codex/ws-input.ts");
const { WsRecovery } = await import("../plugin/src/adapters/codex/ws-recovery.ts");
const { manageSocket } = await import("../plugin/src/adapters/codex/ws.ts");
const { wsFrame, WsDecoder } = await import("../plugin/src/core/engine/ws-frames.ts");
const { WS_INPUT_LIMIT } = await import("../plugin/src/adapters/codex/replay.ts");
const { encodePngRgba } = await import("../plugin/src/core/thumbnail.ts");
const { writeSelection } = await import("../plugin/src/core/selection.ts");

const edge = 433, run = randomUUID(), meta = "x-codex-turn-metadata";
const key = "dGhlIHNhbXBsZSBub25jZQ==";
const handshake = Buffer.from("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
  "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n");
const print = row => console.log(JSON.stringify({ run, smoke, mixed, aged, ...row }));
const frame = (obj, masked) => wsFrame(1, Buffer.from(JSON.stringify(obj)), { masked });
const question = (id, ...images) => ({ type: "message", role: "user", id: "q-" + id,
  content: [{ type: "input_text", text: "Check the file name " + id }, ...images] });
const answer = id => ({ type: "message", role: "assistant", id: "a-" + id, status: "completed",
  content: [{ type: "output_text", text: "File " + id }] });
const photos = Array.from({ length: 16 }, () => ({ type: "input_image", image_url: "data:image/png;base64," +
  encodePngRgba(edge, edge, randomBytes(edge * edge * 4)).toString("base64") }));

// Four real pages. The parent continues past a frozen child cut. The visible
// range includes compactions in both branches and equal-size repeated images.
function fixture(mb) {
  const threadId = randomUUID(), parent = randomUUID();
  const sessionsDir = join(home, threadId, "sessions"), dir = join(home, threadId, "selection");
  const date = new Date().toISOString().slice(0, 10);
  const folder = join(sessionsDir, ...date.split("-"));
  mkdirSync(folder, { recursive: true });
  let file, page, bytes = 0, ordinal = 0, boundary, turns = 0, cuts = 0, copies = 0;
  function row(type, payload) {
    const line = JSON.stringify({ type, payload, ordinal: ordinal++ }) + "\n";
    appendFileSync(file, line);
    bytes += Buffer.byteLength(line);
  }
  function next(owner, more) {
    const history_base = page && { thread_id: page, end_byte_offset: statSync(file).size, end_ordinal_exclusive: ordinal };
    if (owner === threadId && !more) {
      boundary = ordinal;
      appendFileSync(file, JSON.stringify({ type: "response_item", ordinal, payload: question("outside-cut", photos[0]) }) + "\n");
    }
    page = more ? randomUUID() : owner;
    file = join(folder, "rollout-" + date + "T00-00-00-" + owner + (more ? "_" + page : "") + ".jsonl");
    row("session_meta", { id: owner, session_id: owner, creator_user_id: "synthetic", history_base,
      source: owner === parent ? "cli" : "vscode", ...(owner === threadId && !more &&
        { forked_from_id: parent, forked_from_ordinal_exclusive: boundary }) });
  }
  function compact() {
    const marker = { type: "compaction", id: "cut-" + (++cuts), encrypted_content: "opaque-" + cuts };
    row("compacted", { replacement_history: [marker] });
    return marker;
  }
  function begin(turn_id, user) {
    row("event_msg", { type: "task_started", turn_id });
    row("turn_context", { turn_id, disabled_plugin_ids: [] });
    row("response_item", user);
  }
  const finish = turn_id => row("event_msg", { type: "task_complete", turn_id });
  function upload(recall = false) {
    const turn = randomUUID();
    begin(turn, question(turn, ...Array.from({ length: 4 }, (_, i) => photos[(4 * turns + i) % photos.length])));
    if (recall) {
      const call_id = "fetch-" + (++copies);
      row("response_item", { type:"function_call", name:"mcp__codex_attachment_manager__cam_view_image",
        call_id, arguments:JSON.stringify({ids:["IMG-001"]}) });
      row("response_item", { type:"function_call_output", call_id, output:[
        { type:"input_text", text:"[Image IMG-001 fetched original | image/png]" }, photos[0]] });
      // Old mixed media has been removed by the host. No audio permission
      // or delivery is inferred from this text-only continuation.
      row("response_item", {type:"function_call", name:"listen", call_id:"listen-"+copies, arguments:"{}"});
      row("response_item", {type:"function_call_output", call_id:"listen-"+copies, output:[
        {type:"input_audio", audio_url:"data:audio/wav;base64,"+Buffer.alloc(16384).toString("base64")}]});
    }
    row("response_item", answer(turn));
    finish(turn);
    turns++;
  }
  for (let p = 0; p < 4; p++) {
    next(p < 2 ? parent : threadId, p % 2);
    const target = Math.floor((mb - (mixed ? 4 : 0)) * (p + 1) / 16);
    while (turns < target) upload(mixed && turns > 0 && (smoke ? copies < 4 : turns + 1 === target));
    if (p === 0 || p === 2) compact();
  }
  assert.ok(Math.abs(bytes / 1e6 - mb) < 1);
  const select = auto => writeSelection({ threadId, auto, unchecked: {}, autoSince: new Date(0).toISOString() }, dir);
  select(true);
  const metadata = turn_id => JSON.stringify({ thread_id: threadId, session_id: threadId, turn_id,
    forked_from_thread_id: parent, forked_from_ordinal_exclusive: boundary,
    request_kind: turn_id ? "turn" : "prewarm", history_initialization: "warm_fork" });
  const headers = { host: "mock.invalid", connection: "Upgrade", upgrade: "websocket",
    "sec-websocket-version": "13", "sec-websocket-key": key, [meta]: metadata("") };
  const describe = () => ({ mb, visibleBytes: bytes, positions: turns * 4, priorUploadTurns: turns,
    imageEdge: edge, uniqueImages: photos.length, pages: 4, compactions: cuts, copies, audioPositions: copies });
  return { threadId, sessionsDir, dir, headers, metadata, describe, compact, begin, finish, row, select, upload };
}

function script(f, cycle, pairs) {
  const marker = f.compact(), steps = [];
  function add(kind, turn_id, input, output) {
    const id = "r-" + cycle + "-" + steps.length;
    const body = { type: "response.create", model: "offline",
      client_metadata: { thread_id: f.threadId, turn_id, [meta]: f.metadata(turn_id) },
      ...(turn_id ? { previous_response_id: steps.at(-1).id } : { generate: false }), input };
    const response = { type: "response.completed", response: { id, status: "completed", output } };
    steps.push({ id, kind, turn_id, body, output, wire: frame(body, true), reply: frame(response, false) });
  }
  add("prewarm", "", [], []);
  const start = randomUUID();
  add("rebuild", start, [marker, question(start)], [answer(start)]);
  f.begin(start, steps[1].body.input.at(-1));
  // Reserve a final valid user delta to test selection revocation.
  for (let n = 0; n <= pairs; n++) {
    const turn = randomUUID(), call_id = "call-" + turn;
    add("user", turn, [question(turn)], [{ type: "function_call", name: "check", arguments: "{}", call_id }]);
    if (n < pairs) add("tool", turn, [{ type: "function_call_output", call_id,
      output: ("result " + n + " ").repeat(6200).slice(0, 48 * 1024) }], [answer(turn)]);
  }
  const revoked = steps.pop();
  return { steps, revoked };
}

function peer() {
  const stream = new Duplex({ read() {}, write(chunk, _, done) {
    this.bytesSent += chunk.length;
    this.emit("sent", chunk);
    done();
  } });
  stream.bytesSent = 0;
  return stream;
}
function forward(from, to, bytes) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error("frame timeout")), 120_000);
    const closed = () => finish(null);
    function finish(value) {
      clearTimeout(timer);
      to.off("sent", finish);
      to.off("close", closed);
      if (value instanceof Error) reject(value);
      else resolve(value);
    }
    to.once("sent", finish);
    to.once("close", closed);
    from.push(bytes);
  });
}

function checkInput(received, expected, positions) {
  if (!positions) return assert.deepEqual(received, expected);
  const visible = received.input.filter(item => item.role !== "developer");
  assert.deepEqual({ ...received, input: visible }, expected);
  const wire = JSON.stringify(received.input);
  assert.doesNotMatch(wire, /outside-cut|data:image|input_image/);
  const ids = new Set(wire.match(/IMG-\d{3,}/g));
  assert.equal(ids.size, positions);
  for (let n = 1; n <= positions; n++) assert.ok(ids.has("IMG-" + String(n).padStart(3, "0")));
}

// Both peers use the same minimal upstream. Accept exactly one complete WS
// text frame per request. Decode, check the response chain and tool binding,
// then send a fixed response. Run the larger content assertions off the clock.
async function compare(f, cycle, route, plan, boundary) {
  const { threadId, sessionsDir, dir, headers } = f;
  const client = peer(), upstream = peer(), logs = [], managed = route === "cam";
  const decoder = new WsDecoder({ masked: true, deflate: false, maxBytes: WS_INPUT_LIMIT });
  const recovery = new WsRecovery();
  const scenario = { ...plan.history, cycle, route, transport: "simulated-ws" };
  let step = -1, path = managed ? "gate" : "direct", previous, expectedCall, started;
  function rejected(reason, inputBytes = 0, declaredBytes) {
    assert.ok(boundary);
    print({ ...scenario, path, kind: "boundary", boundary, reason, step, hostBytes: inputBytes,
      declaredBytes, upstreamBytes: 0, delivered: false, retryMeasured: false, verified: true });
  }
  try {
    started = performance.now();
    if (managed) {
      const { attempt, wsReason } = wsUpgrade({ method: "GET", headers }, requestIdentity(headers), {
        sessionsDir, dir, official: true, allowForkPrewarm: true, allowLargeFork: true,
        recovering: () => false, open: id => recovery.open(id),
      });
      if (!attempt && boundary === "history-limit") return rejected(wsReason);
      assert.ok(attempt?.workerFork || attempt?.verifiedFork, wsReason);
      path = attempt.workerFork ? "worker" : "verified-inline";
      if (attempt.workerFork) {
        try { await attempt.workerFork.open(); }
        catch (error) {
          attempt.workerFork.close();
          if (boundary === "history-limit") return rejected("pre-upgrade");
          throw error;
        }
      }
      manageSocket(client, upstream, Buffer.alloc(0), { ...attempt, key, threadId, sessionsDir, dir,
        native: false, log: entry => logs.push(entry), onResponseUsage() {} });
    } else {
      client.pipe(upstream);
      upstream.pipe(client);
    }
    const prepared = performance.now();
    const accepted = await forward(upstream, client, handshake);
    const connected = performance.now();
    if (!accepted && boundary === "history-limit") {
      assert.equal(upstream.bytesSent, 0);
      return rejected(logs.at(-1)?.reason);
    }
    assert.deepEqual(accepted, handshake);
    let prewarm;
    for (const item of plan.steps) {
      step++;
      const { kind, wire, reply, body, turn_id, output, id } = item;
      if (managed && kind === "user") f.begin(turn_id, body.input[0]);
      if (managed && kind === "tool") f.row("response_item", body.input[0]);
      const before = upstream.bytesSent;
      const sent = performance.now();
      const outbound = await forward(client, upstream, wire);
      const ready = performance.now();
      if (boundary === "history-limit" && (!outbound || kind !== "prewarm")) {
        assert.equal(outbound, null, "oversize history delivered a business frame");
        assert.equal(upstream.bytesSent, before);
        return rejected(logs.at(-1)?.reason, wire.length);
      }
      assert.ok(outbound, "unexpected refusal");
      const messages = decoder.push(outbound);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].opcode, 1);
      assert.equal(messages[0].bytes, outbound.length);
      const received = JSON.parse(messages[0].data);
      assert.equal(received.previous_response_id, previous);
      assert.equal(received.input[0]?.call_id, expectedCall);
      const returned = await forward(upstream, client, reply);
      const end = performance.now();
      assert.deepEqual(returned, reply);
      assert.equal(upstream.bytesSent - before, outbound.length);
      checkInput(received, body, managed && kind === "rebuild" ? plan.history.positions : 0);
      previous = id;
      expectedCall = output[0]?.call_id;
      const delta = kind === "user" || kind === "tool";
      if (managed) {
        const last = logs.at(-1);
        assert.equal(last?.frame, kind === "prewarm" ? "warmup" : "input");
        if (kind !== "prewarm") {
          assert.equal(last.delta, delta);
          assert.equal(last.wireImages, 0);
        }
        assert.equal(last.requestBytes, wire.length);
        assert.equal(last.upBytes, outbound.length);
        for (const result of output) f.row("response_item", result);
        if (output[0]?.role === "assistant") f.finish(turn_id);
      }
      if (boundary === "history-limit") continue;
      const sample = { ...scenario, path, kind, step, delta, previousResponseId: received.previous_response_id ?? null,
        hostBytes: wire.length, upstreamBytes: outbound.length, replyBytes: returned.length,
        prepareMs: ready - sent, requestMs: end - sent, verified: true,
        ...(managed && { forkWork:logs.at(-1).forkWork }),
        ...(kind === "prewarm" && { gateMs: prepared - started, setupMs: connected - started, prewarmMs: end - sent }),
        ...(kind === "rebuild" && { firstResultMs: end - started }) };
      // Keep output off the opening path while the worker starts. First-result
      // wall time includes the prewarm protocol checks before the next send.
      if (kind === "prewarm") prewarm = sample;
      else {
        if (kind === "rebuild") print(prewarm);
        print(sample);
      }
    }
    decoder.finish();
    if (!boundary) return;
    assert.notEqual(boundary, "history-limit");
    step++;
    let probe, declared;
    if (boundary === "revoked") {
      const { turn_id, body, wire } = plan.revoked;
      f.begin(turn_id, body.input[0]);
      f.select(false);
      probe = wire;
    } else {
      // Header only. No synthetic body or simulated success beyond the cap.
      probe = randomBytes(14);
      probe[0] = 0x81;
      probe[1] = 0xff;
      declared = WS_INPUT_LIMIT + 1;
      probe.writeBigUInt64BE(BigInt(declared), 2);
    }
    const before = upstream.bytesSent;
    assert.equal(await forward(client, upstream, probe), null);
    assert.equal(upstream.bytesSent, before);
    assert.equal(logs.at(-1)?.frame, "fallback");
    rejected(logs.at(-1).reason, probe.length, declared);
    if (boundary === "revoked") f.finish(plan.revoked.turn_id);
  } catch (error) {
    print({ ...scenario, path, kind: "error", step, failureAt: step < 0 ? "upgrade" : plan.steps[step]?.kind ?? boundary,
      elapsedMs: performance.now() - started, reason: logs.at(-1)?.reason ?? error.message.slice(0, 120), verified: false });
    throw error;
  } finally {
    const closing = [client, upstream].filter(peer => !peer.closed).map(peer => once(peer, "close"));
    client.destroy();
    upstream.destroy();
    await Promise.all(closing);
  }
}

for (const mb of sizes) {
  const f = fixture(mb);
  if (aged) await sleep(16_000);
  // Each cycle is independently admitted. No inferred retry timing or
  // persistent cooldown across the deliberately invalid final probes.
  for (const cycle of [1, 2]) {
    const plan = script(f, cycle, smoke ? 2 : 20);
    plan.history = f.describe();
    for (const route of cycle === 1 ? ["direct", "cam"] : ["cam", "direct"])
      await compare(f, cycle, route, plan, route === "cam" ? (cycle === 1 ? "frame-limit" : "revoked") : undefined);
  }
  if (mb === 460) {
    f.select(true);
    while (f.describe().visibleBytes <= 512 * 1024 ** 2) f.upload();
    const plan = script(f, 3, 0);
    plan.history = f.describe();
    await compare(f, 3, "cam", plan, "history-limit");
  }
}
