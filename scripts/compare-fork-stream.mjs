// Node 24+. Comparison of two in-memory transports, not a real host or provider.
// Direct keeps the same previous_response_id chain as CAM. No HTTP replay.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Duplex } from "node:stream";

const scratch = join(import.meta.dirname, "../local/direct-trial");
mkdirSync(scratch, { recursive: true });
using temp = mkdtempDisposableSync(join(scratch, "ws-"));
const home = temp.path, sessionsDir = join(home, "codex/sessions"), dir = join(home, "data/selection");
Object.assign(process.env, { HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
  TMP: home, TEMP: home, TMPDIR: home, CAM_DATA_DIR: join(home, "data"), CODEX_HOME: join(home, "codex"),
  CLAUDE_CONFIG_DIR: join(home, "claude"), GEMINI_HOME: join(home, "gemini"),
  CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1", NO_PROXY: "*" });
const { requestIdentity } = await import("../plugin/src/adapters/codex/engine.ts");
const { wsUpgrade } = await import("../plugin/src/adapters/codex/ws-input.ts");
const { WsRecovery } = await import("../plugin/src/adapters/codex/ws-recovery.ts");
const { manageSocket } = await import("../plugin/src/adapters/codex/ws.ts");
const { wsFrame, WsDecoder } = await import("../plugin/src/core/engine/ws-frames.ts");
const { encodePngRgba } = await import("../plugin/src/core/thumbnail.ts");
const { writeSelection } = await import("../plugin/src/core/selection.ts");

const key = "dGhlIHNhbXBsZSBub25jZQ==", meta = "x-codex-turn-metadata";
const handshake = Buffer.from("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
  "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n");
const text = text => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
const row = (type, payload) => JSON.stringify({ type, payload }) + "\n";
const frame = (data, masked) => wsFrame(1, Buffer.from(JSON.stringify(data)), { masked });
const stream = () => new Duplex({ read() {}, write(chunk, _, done) { this.emit("sent", chunk); done(); } });
async function send(from, to, bytes) {
  const arrived = once(to, "sent", { signal: AbortSignal.timeout(5000) });
  from.push(bytes);
  return (await arrived)[0];
}

function sample() {
  const threadId = randomUUID(), parent = randomUUID(), turn_id = randomUUID();
  const png = encodePngRgba(256, 256, randomBytes(256 * 256 * 4));
  const old = { ...text("Earlier draft"), id: "upload" }, current = text("Check the filename");
  old.content.push({ type: "input_image", image_url: "data:image/png;base64," + png.toString("base64") });
  const day = new Date().toISOString().slice(0, 10);
  const folder = join(sessionsDir, ...day.split("-"));
  mkdirSync(folder, { recursive: true });
  const path = id => join(folder, `rollout-${day}T00-00-00-${id}.jsonl`);
  const prior = row("session_meta", { id: parent, source: "cli" }) +
    row("event_msg", { type: "task_started", turn_id: "prior" }) + row("response_item", old);
  writeFileSync(path(parent), prior + row("response_item", text("outside-cutoff")));
  writeFileSync(path(threadId), row("session_meta", { id: threadId, source: "vscode", forked_from_id: parent,
    history_base: { thread_id: parent, end_byte_offset: Buffer.byteLength(prior), end_ordinal_exclusive: 3 } }) +
    row("event_msg", { type: "task_started", turn_id }) + row("turn_context", { turn_id, disabled_plugin_ids: [] }) +
    row("response_item", current));
  writeSelection({ threadId, auto: true, unchecked: {}, autoSince: new Date().toISOString() }, dir);
  const fork = { forked_from_thread_id: parent };
  const headers = { upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": key,
    [meta]: JSON.stringify({ thread_id: threadId, ...fork }) };
  const client_metadata = { thread_id: threadId, turn_id, [meta]: JSON.stringify(fork) };
  const steps = Array.from({ length: 6 }, (_, i) => {
    const input = i ? [{ type: "function_call_output", call_id: "c" + i, output: "result " + i }] : [old, current];
    const body = { type: "response.create", client_metadata, input, ...(i && { previous_response_id: "r" + i }) };
    const call = { type: "function_call", call_id: "c" + (i+1), name: "tool", arguments: "{}" };
    const output = i < 5 ? [call] : [{ type: "message", role: "assistant" }];
    const reply = frame({ type: "response.completed", response: { id: "r" + (i+1), status: "completed", output } }, false);
    return { body, wire: frame(body, true), reply, call };
  });
  return { threadId, headers, steps, file: path(threadId) };
}

async function run({ threadId, headers, steps, file }, managed) {
  const client = stream(), server = stream(), logs = [], samples = [];
  const decoder = new WsDecoder({ masked: true, deflate: false, maxBytes: 1024 ** 2 });
  try {
    if (managed) {
      const { attempt, wsReason } = wsUpgrade({ method: "GET", headers }, requestIdentity(headers), {
        sessionsDir, dir, official: true, allowFork: true, recovering: () => false, open: id => new WsRecovery().open(id),
      });
      assert.ok(attempt?.verifiedFork, wsReason);
      manageSocket(client, server, Buffer.alloc(0), { ...attempt, key, threadId, sessionsDir, dir,
        native: true, log: row => logs.push(row), onResponseUsage() {} });
    } else {
      client.pipe(server);
      server.pipe(client);
    }
    assert.deepEqual(await send(server, client, handshake), handshake);
    for (const [i, { wire, body, reply }] of steps.entries()) {
      if (managed && i) appendFileSync(file, row("response_item", steps[i-1].call) + row("response_item", body.input[0]));
      const arrived = once(server, "sent", { signal: AbortSignal.timeout(5000) });
      const start = performance.now();
      client.push(wire);
      const messages = decoder.push((await arrived)[0]);
      const received = JSON.parse(messages[0].data);
      const ms = performance.now() - start;
      assert.equal(messages.length, 1);
      assert.equal(messages[0].opcode, 1);
      if (managed) {
        assert.equal(logs[i].frame, "input");
        assert.equal(logs[i].delta, i > 0);
        assert.equal(logs[i].wireImages, 0);
      }
      if (!managed || i) assert.deepEqual(received, body);
      else {
        assert.doesNotMatch(messages[0].data.toString(), /outside-cutoff|data:image|input_image/);
        assert.deepEqual(received.input.at(-1), body.input.at(-1));
        const inherited = received.input.find(item => item.id === body.input[0].id);
        assert.deepEqual(inherited.content[0], body.input[0].content[0]);
      }
      samples.push({ inBytes: wire.length, outBytes: messages[0].bytes, ms: +ms.toFixed(4) });
      assert.deepEqual(await send(server, client, reply), reply);
    }
    if (managed) assert.equal(logs.at(-1).frame, "complete");
  } finally { client.destroy(); server.destroy(); }
  return { first: samples[0], deltas: samples.slice(1) };
}

console.log(JSON.stringify({ node: process.version, scope: "Masked uncompressed WS frames, push to mock JSON parse. Excludes setup, handshake, replies, TLS, network, host and inference." }));
for (const order of [["direct", "managed"], ["managed", "direct"]]) {
  const input = sample(), paired = {};
  for (const mode of order) paired[mode] = await run(input, mode === "managed");
  console.log(JSON.stringify(paired));
}
