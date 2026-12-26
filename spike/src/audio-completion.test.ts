import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { audioCompletion } from "../../plugin/src/core/engine/audio-completion.ts";

const sse = "text/event-stream; charset=utf-8", json = "application/json";
const usage = { input_tokens: 430, input_tokens_details: { cached_tokens: 300 }, output_tokens: 5, total_tokens: 435 };
const response = {
  id: "resp_1", object: "response", previous_response_id: "resp_0", status: "completed",
  error: null, incomplete_details: null, output: [{ id: "msg_1", type: "message", status: "completed" }],
};
const expected = { ok: true, usage: { inputTokens: 430, cachedTokens: 300, outputTokens: 5 } };
const event = (type: string, fields = {}) =>
  "event: " + type + "\ndata: " + JSON.stringify({ type, ...fields }) + "\n\n";
const created = event("response.created", { event_id: "evt_1", sequence_number: 0,
  response: { ...response, status: "in_progress", output: [], usage: null } });
const complete = (value: unknown) => event("response.completed", { event_id: "evt_4", sequence_number: 3, response: value });
const completed = complete({ ...response, usage }), done = "data: [DONE]\n\n";
const stream = "\ufeff: 连接中 🎧\n\n" + created +
  event("response.output_item.added", { event_id: "evt_2", response_id: "resp_1", sequence_number: 1,
    output_index: 0, item: { id: "msg_1", type: "message", status: "in_progress" } }) +
  event("response.output_text.delta", { event_id: "evt_3", item_id: "msg_1", sequence_number: 2,
    delta: "private answer 🎵 " + completed }) + completed;

async function read(input: string | Buffer, type = sse, encoding?: string, size = 4096) {
  const observer = audioCompletion(type, encoding);
  const bytes = Buffer.from(input);
  for (let i = 0; i < bytes.length; i += size) observer.push(bytes.subarray(i, i + size));
  return observer.finish();
}

test("audio delivery checks the terminal status independently of usage", async () => {
  for (const counters of [undefined, null, {}, { input_tokens: 3, total_tokens: 2 }]) {
    const value = { ...response, usage: counters };
    assert.deepEqual(await read(created + complete(value) + done), { ok: true });
    assert.deepEqual(await read(JSON.stringify(value), json), { ok: true });
  }
  assert.deepEqual(await read(JSON.stringify({ ...response, usage }), json), expected);
  assert.deepEqual(await read('data: {"type":"response.completed","response":{"status":"completed"}}\n\n'), { ok: true });
  for (const end of ["\n", "\r\n", "\r"]) {
    const text = (stream + done).replaceAll('"response":', '"response":\ndata: ').replaceAll("\n", end);
    assert.deepEqual(await read(text, sse, "identity", 1), expected);
  }
});

test("an inconsistent response ID or a conflicting, repeated or late event invalidates the attempt", async () => {
  for (const invalid of [
    created + complete({ ...response, id: "resp_2" }), created + complete({ status: "completed" }),
    created + event("response.output_text.delta", { response_id: "resp_2" }) + completed,
    completed.replace('"event_id":', '"response_id":"resp_2","event_id":'),
    created + created + completed, completed + completed, completed + done + done, done + completed,
    completed + created, completed + done + event("error"), event("response.created", { response }) + completed,
    event("response.in_progress", { response: { status: "failed" } }) + completed,
    completed.replace("event: response.completed", "event: error"),
    completed.replace('"status":', '"statu\\u0073":"failed","status":'),
    completed.replace('"event_id":', '"error":{},"event_id":'),
  ]) assert.deepEqual(await read(invalid), { ok: false });
  for (const type of ["error", "response.error", "response.failed", "response.incomplete", "response.cancelled", "response.canceled"]) {
    assert.deepEqual(await read(event(type) + completed), { ok: false });
    assert.deepEqual(await read(completed + event(type)), { ok: false });
  }
  for (const change of [{ id: "" }, { status: "failed" }, { status: undefined }, { status: "incomplete" },
    { error: {} }, { incomplete_details: {} }, { object: "message" }, { type: "error" }]) {
    const invalid = { ...response, usage, ...change };
    assert.deepEqual(await read(complete(invalid)), { ok: false });
    assert.deepEqual(await read(JSON.stringify(invalid), json), { ok: false });
  }
});

test("unsupported headers, unfinished packets and embedded terminal text cannot confirm delivery", async () => {
  for (const input of ["", created, done, event("response.output_text.delta", { delta: completed }),
    completed.slice(0, -1), completed + "data: ", completed + "event: error\n", completed + "data: bad\n\n",
    Buffer.concat([Buffer.from(completed), Buffer.from([0xf0, 0x9f])])])
    assert.deepEqual(await read(input), { ok: false });
  assert.deepEqual(await read('{"status":"completed"}', json), { ok: false });
  assert.deepEqual(await read(completed, "text/plain"), { ok: false });
  assert.deepEqual(await read(completed, "text/event-stream; charset=latin1"), { ok: false });
  const missing = audioCompletion(undefined, undefined);
  missing.push(Buffer.from(completed));
  assert.deepEqual(await missing.finish(), { ok: false });
  for (const encoding of ["", "gzip", "gzip, identity", "br", "zstd"])
    assert.deepEqual(await read(completed, sse, encoding), { ok: false });
});

test("official streaming reply without MIME needs an identified opening and matching completion", async () => {
  for (const [body, ok] of [[created + event("response.metadata", { response_id: "resp_1" }) + completed, true],
    [completed, false], [created + complete({ ...response, id: "resp_2" }), false],
    [event("response.created") + completed, false], [JSON.stringify(response), false]] as const) {
    const meter = audioCompletion(undefined, undefined);
    meter.push(Buffer.from(body));
    assert.equal((await meter.finish()).ok, ok);
  }
});

test("gzip requires full consumption and trailer verification after the terminal event", async () => {
  const encoded = gzipSync(stream);
  assert.deepEqual(await read(encoded, sse, "gzip", 1), expected);
  const damaged = Buffer.from(encoded);
  damaged[damaged.length - 1] ^= 1;
  for (const bad of [damaged, encoded.subarray(0, -1), Buffer.concat([encoded, Buffer.from([0, 1])]),
    Buffer.concat([encoded, gzipSync(event("response.failed"))])])
    assert.deepEqual(await read(bad, sse, "gzip", 7), { ok: false });
});

test("frame and cumulative limits apply to both plain and decompressed data", async () => {
  const single = event("response.output_text.delta", { delta: "x".repeat(512 * 1024) });
  const multiple = event("response.output_text.delta", { delta: "x".repeat(32 * 1024) }).repeat(256);
  for (const body of [single + completed, multiple + completed]) {
    assert.deepEqual(await read(body), { ok: false });
    assert.deepEqual(await read(gzipSync(body), sse, "gzip"), { ok: false });
  }
});

test("an aborted or already consumed observation cannot confirm a second time", async () => {
  for (const encoding of [undefined, "gzip"]) {
    const bytes = encoding ? gzipSync(stream) : Buffer.from(stream);
    const meter = audioCompletion(sse, encoding);
    meter.push(bytes);
    assert(!JSON.stringify(meter).includes("private"));
    const first = meter.finish();
    assert.deepEqual(await meter.finish(), { ok: false });
    assert.deepEqual(await first, expected);
    const cancelled = audioCompletion(sse, encoding);
    cancelled.push(bytes);
    cancelled.abort();
    cancelled.push(bytes);
    assert.deepEqual(await cancelled.finish(), { ok: false });
  }
  const pending = audioCompletion(sse, "gzip");
  pending.push(gzipSync(stream));
  const first = pending.finish();
  pending.abort();
  assert.deepEqual(await first, { ok: false });
});
