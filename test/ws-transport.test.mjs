// Synthetic files and in-memory Duplex streams only. No proxy listener or provider.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "cam-ws-"));
after(() => rmSync(home, { recursive: true, force: true }));
Object.assign(process.env, { HOME: home, USERPROFILE: home, CAM_DATA_DIR: join(home, "data"), CODEX_HOME: join(home, "codex") });
const { requestIdentity } = await import("../plugin/src/adapters/codex/engine.ts");
const { managedThread, wsUpgrade } = await import("../plugin/src/adapters/codex/ws-input.ts");
const { WsRecovery } = await import("../plugin/src/adapters/codex/ws-recovery.ts");
const { manageSocket } = await import("../plugin/src/adapters/codex/ws.ts");
const { wsFrame } = await import("../plugin/src/core/engine/ws-frames.ts");
const { writeSelection } = await import("../plugin/src/core/selection.ts");

const threadId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const turnId = "turn-1";
const key = "dGhlIHNhbXBsZSBub25jZQ==";
const user = { type: "message", role: "user", content: [{ type: "input_text", text: "private-text" }] };
const request = { type: "response.create", input: [user], client_metadata: { thread_id: threadId, turn_id: turnId } };

function fixture() {
  const root = mkdtempSync(join(home, "fixture-"));
  const sessionsDir = join(root, "sessions"), dir = join(root, "selection");
  const day = new Date().toISOString().slice(0, 10);
  const folder = join(sessionsDir, ...day.split("-"));
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `rollout-${day}T00-00-00-${threadId}.jsonl`);
  const append = (type, payload) => appendFileSync(file, JSON.stringify({ type, payload }) + "\n");
  function history(meta = {}) {
    append("session_meta", { id: threadId, source: "cli", ...meta });
    append("event_msg", { type: "task_started", turn_id: turnId });
    append("response_item", user);
  }
  const select = auto => writeSelection({ threadId, unchecked: {}, auto, autoSince: "2026-01-01T00:00:00Z" }, dir);
  select(true);
  const recovery = new WsRecovery();
  function upgrade(meta = {}, extra = {}, options = {}) {
    const headers = { "sec-websocket-version": "13", upgrade: "WebSocket", "sec-websocket-key": key,
      "x-codex-turn-metadata": JSON.stringify({ thread_id: threadId, ...meta }), ...extra };
    return wsUpgrade({ headers, method: "GET" }, requestIdentity(headers), {
      sessionsDir, dir, official: true, recovering: () => false, open: thread => recovery.open(thread), ...options,
    });
  }
  return { threadId, sessionsDir, dir, history, append, upgrade, select };
}

test("the upgrade reports only the blocking gate, without consuming a later one-shot retry", () => {
  const f = fixture();
  f.history();
  f.upgrade().attempt.fallback(undefined, "private-batch");
  for (const [reason, meta, headers, flags] of [
    ["recovery", {}, {}, { recovering: () => true }],
    ["unsupported-route", {}, {}, { official: false }],
    ["unsupported-upgrade", {}, { "sec-websocket-version": "wrong" }],
    ["metadata-fork", { forked_from_thread_id: "private-parent" }],
    ["parent-thread", {}, { "x-codex-parent-thread-id": "private-parent" }],
    ["subagent", { subagent_kind: "private-child" }],
    ["conflicting-identity", {}, { "thread-id": "private-other" }],
    ["conflicting-identity", { session_id: "private-other" }],
    ["missing-identity", {}, { "x-codex-turn-metadata": "bad" }],
  ]) assert.deepEqual(f.upgrade(meta, headers, flags), { wsReason: reason });
  assert.equal(f.upgrade().attempt.expectedBatch, "private-batch");
  assert.deepEqual(f.upgrade(), { wsReason: "retry-blocked" });
});

test("missing rollout permits prewarm, known forks and unavailable selections still refuse", () => {
  const f = fixture();
  assert.equal(managedThread(f.sessionsDir, threadId), undefined);
  assert.ok(f.upgrade().attempt);
  f.select(false);
  assert.deepEqual(f.upgrade(), { wsReason: "auto-off" });
  writeFileSync(join(f.dir, threadId + ".json"), "private-invalid-json");
  assert.deepEqual(f.upgrade(), { wsReason: "unverified" });
  for (const [meta, reason] of [
    [{ forked_from_id: "private-parent" }, "rollout-fork"],
    [{ id: "wrong" }, "rollout-identity"],
    [{ source: "exec" }, "unsupported-thread"],
  ]) {
    const child = fixture();
    child.history(meta);
    assert.equal(managedThread(child.sessionsDir, threadId), false);
    assert.deepEqual(child.upgrade(), { wsReason: reason });
  }
});

function bridge(t, f) {
  const stream = () => new Duplex({ read() {}, write(chunk, encoding, done) { this.emit("sent", chunk); done(); } });
  const client = stream(), server = stream(), logs = new EventEmitter();
  t.after(() => { client.destroy(); server.destroy(); });
  const rows = [], writes = [];
  server.on("sent", chunk => writes.push(chunk));
  manageSocket(client, server, Buffer.alloc(0), {
    ...f, key, ...f.upgrade().attempt, onResponseUsage() {},
    log(row) { rows.push(row); logs.emit("row", row); },
  });
  server.push(Buffer.from("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
    "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n"));
  const send = async data => {
    const next = once(logs, "row");
    client.push(wsFrame(1, Buffer.from(JSON.stringify(data)), { masked: true }));
    return (await next)[0];
  };
  const complete = (id, output) => server.push(wsFrame(1, Buffer.from(JSON.stringify({
    type: "response.completed", response: { id, status: "completed", output },
  })), { masked: false }));
  return { rows, writes, send, complete, logs, client, server };
}

test("a warmup-linked full input and tool delta on the same socket end normally", { timeout: 3000 }, async t => {
  const f = fixture();
  f.history();
  const b = bridge(t, f);
  await b.send({ ...request, input: [], generate: false });
  b.complete("warm", []);
  await b.send({ ...request, previous_response_id: "warm" });
  const call = { type: "function_call", call_id: "c1", name: "tool", arguments: "{}" };
  const output = { type: "function_call_output", call_id: "c1", output: "private-result" };
  b.complete("first", [call]);
  f.append("response_item", call);
  f.append("response_item", output);
  await b.send({ ...request, input: [output], previous_response_id: "first" });
  const end = once(b.logs, "row");
  b.complete("second", [{ type: "message", role: "assistant" }]);
  await end;
  assert.deepEqual(b.rows.map(({ frame, inputSeq, delta }) => [frame, inputSeq, delta]), [
    ["warmup", undefined, undefined], ["input", 1, false], ["input", 2, true], ["complete", undefined, undefined],
  ]);
  assert.doesNotMatch(JSON.stringify(b.rows), /private-/);
});

test("late evidence of a fork refuses the input without sending it or disclosing the parent", { timeout: 3000 }, async t => {
  for (const frame of [true, false]) {
    const f = fixture();
    const b = bridge(t, f);
    f.history(frame ? {} : { forked_from_id: "private-parent" });
    const meta = { ...request.client_metadata };
    if (frame) meta["x-codex-turn-metadata"] = JSON.stringify({ forked_from_thread_id: "private-parent" });
    const fallback = await b.send({ ...request, client_metadata: meta });
    assert.deepEqual(fallback, { frame: "fallback", reason: frame ? "unsupported websocket" : "unsupported thread",
      wsReason: frame ? "frame-fork" : "rollout-fork" });
    assert.equal(b.writes.length, 0);
    assert.deepEqual(f.upgrade(), { wsReason: frame ? "retry-blocked" : "rollout-fork" });
  }
});

test("changing automatic selection after the full input blocks the next delta", { timeout: 3000 }, async t => {
  const f = fixture();
  f.history();
  const b = bridge(t, f);
  assert.equal((await b.send(request)).delta, false);
  const call = { type: "function_call", call_id: "c1", name: "tool", arguments: "{}" };
  const output = { type: "function_call_output", call_id: "c1", output: "private-result" };
  b.complete("first", [call]);
  f.append("response_item", call);
  f.append("response_item", output);
  f.select(false);
  assert.deepEqual(await b.send({ ...request, previous_response_id: "first", input: [output] }),
    { frame: "fallback", reason: "automatic selection required" });
  assert.equal(b.writes.length, 1);
  assert.deepEqual(f.upgrade(), { wsReason: "auto-off" });
  f.select(true);
  assert.deepEqual(f.upgrade(), { wsReason: "retry-blocked" });
});

test("unrecognized response is preserved and reported separately from a rejected input", { timeout: 3000 }, async t => {
  const f = fixture();
  f.history();
  const b = bridge(t, f);
  await b.send(request);
  const forwarded = once(b.client, "sent"), fallback = once(b.logs, "row");
  const raw = wsFrame(1, Buffer.from("private-provider-message"), { masked: false });
  b.server.push(raw);
  assert.deepEqual(await forwarded, [raw]);
  assert.deepEqual(await fallback, [{ frame: "observe-fallback", reason: "unsupported response" }]);
  assert.deepEqual(f.upgrade(), { wsReason: "retry-blocked" });
});
