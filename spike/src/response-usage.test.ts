import assert from "node:assert/strict";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { completedUsage, responseUsage } from "../../plugin/src/core/engine/response-usage.ts";

const responses = "/backend-api/codex/responses";
const chat = "/v1/chat/completions";
const messages = "/v1/messages";
const json = { "content-type": "application/json; charset=utf-8" };
const sse = { "content-type": "text/event-stream" };
const usage = { input_tokens: 812, output_tokens: 34, total_tokens: 846, input_tokens_details: { cached_tokens: 512 } };
const response = {
  object: "response", id: "private-id", status: "completed", error: null, usage,
  instructions: "private-prompt", output: [{ text: "private-answer" }],
};
const expected = { inputTokens: 812, outputTokens: 34, cachedTokens: 512 };
const packet = (data: unknown, type?: string) =>
  (type ? "event: " + type + "\n" : "") + "data: " + (typeof data === "string" ? data : JSON.stringify(data)) + "\n\n";
const completed = packet({ type: "response.completed", response }, "response.completed");
const done = packet("[DONE]");

function read(body: string | Buffer, headers = sse, path = responses, step = 13) {
  const observer = responseUsage(path, headers)!;
  assert(observer);
  const bytes = Buffer.from(body);
  for (let i = 0; i < bytes.length; i += step) observer.push(bytes.subarray(i, i + step));
  return observer.finish();
}

test("a completed response cannot supply counts for a conflicting or canceled stream", () => {
  const opening = (id: string) => packet({ type: "response.created", response: { status: "in_progress", id } });
  assert.deepEqual(read(opening(response.id) + completed), expected);
  assert.equal(read(opening("other") + completed), undefined);
  assert.equal(read(packet({ type: "response.completed", response_id: "other", response })), undefined);
  for (const status of ["canceled", "cancelled"]) {
    assert.equal(read(packet({ type: "response." + status }) + completed), undefined);
    assert.equal(read(packet({ type: "response.in_progress", response: { status } }) + completed), undefined);
  }
});

test("WS and HTTP share the explicit Responses counts without copying any other fields", () => {
  assert.deepEqual(completedUsage(response), expected);
  assert.deepEqual(read(JSON.stringify(response), json), expected);
  assert.deepEqual(read(completed), expected);
  const nonstandard = { input_tokens: 11, cached_tokens: 5, prompt_tokens_details: { cached_tokens: 5 } };
  assert.deepEqual(completedUsage({ ...response, usage: nonstandard }), { inputTokens: 11 });
  assert.deepEqual(completedUsage({ ...response, usage: { input_tokens: 11, input_tokens_details: { cached_tokens: 0 } } }),
    { inputTokens: 11, cachedTokens: 0 });
  assert.equal(completedUsage(Object.create(response)), undefined);
  assert.equal(completedUsage({ ...response, usage: Object.create(usage) }), undefined);
});

test("absent, erroneous, incomplete and inconsistent responses provide no sample", () => {
  for (const change of [
    { status: undefined }, { status: "failed" }, { status: "incomplete" }, { status: "in_progress" },
    { object: "other" }, { error: {} }, { incomplete_details: { reason: "max_output_tokens" } },
    { usage: undefined }, { usage: null }, { usage: {} }, { usage: { output_tokens: 0 } },
    { usage: { ...usage, total_tokens: 1 } }, { usage: { ...usage, output_tokens: -1 } },
  ]) {
    const bad = { ...response, ...change };
    assert.equal(completedUsage(bad), undefined);
    assert.equal(read(JSON.stringify(bad), json), undefined);
    assert.equal(read(packet({ type: "response.completed", response: bad })), undefined);
  }
  for (const bad of [-1, "12", false, 0.25, 2 ** 53, Infinity, NaN, null, [], {}]) {
    assert.equal(completedUsage({ ...response, usage: { input_tokens: bad } }), undefined);
    assert.equal(completedUsage({ ...response, usage: { ...usage, input_tokens_details: { cached_tokens: bad } } }), undefined);
  }
  assert.equal(completedUsage({ ...response, usage: { input_tokens: 3, input_tokens_details: { cached_tokens: 4 } } }), undefined);
});

test("SSE commits multiline events at a blank line across arbitrary UTF-8 and CRLF splits", () => {
  const data = '\ufeff: 连接中 🎧\n\nid: 21\nevent: response.created\ndata: {"type":"response.created"}\n\n' +
    packet({ type: "response.output_text.delta", delta: "工具结果 🎈 " + completed }) +
    completed.replace('"response":', '"response":\ndata: ') + done;
  for (const end of ["\n", "\r\n", "\r"]) {
    const text = data.replaceAll("\n", end);
    for (const chunk of [1, 2, 3, 16, 8192]) assert.deepEqual(read(text, sse, responses, chunk), expected);
  }
  assert.deepEqual(read(JSON.stringify({ ...response, text: "拆分编码 💬" }), json, responses, 1), expected);
});

test("an error, contradiction, second completion or partial final packet cancels the whole stream", () => {
  const created = packet({ type: "response.created", response: { status: "in_progress" } });
  assert.deepEqual(read(created + completed), expected);
  for (const body of [
    "", ":\n\n", done, completed.trimEnd(), completed.slice(0, -1), completed + "data:", completed + "event: error\n",
    completed + completed, completed + done + done, completed + packet("not JSON"),
    completed + packet({ type: "error" }), packet({ type: "response.failed" }) + completed,
    created + created + completed, packet({ type: "response.error" }) + completed,
    packet({ type: "response.created", response: { status: "failed" } }) + completed,
    packet({ type: "response.incomplete" }) + completed, completed.replace("event: response.completed", "event: response.created"),
    completed.replace("event:", "event: response.completed\nevent:"), packet({ type: "response.created", response }),
    packet({ type: "response.output_text.delta", delta: completed }), packet({ type: "response.completed", usage }),
    Buffer.concat([Buffer.from(completed), Buffer.from([0xf0, 0x9f])]),
    Buffer.concat([Buffer.from(": "), Buffer.from([0xff]), Buffer.from("\n\n" + completed)]),
  ]) assert.equal(read(body), undefined);
});

test("invalid JSON, duplicate fields and rounded pseudo-counts cannot produce cache hits", () => {
  const raw = JSON.stringify(response);
  for (const text of [
    "", "null", "[]", raw.slice(0, -1), raw + raw, raw.replace('"status":', '"status":"failed","status":'),
    raw.replace('"cached_tokens":', '"cached_\\u0074okens":0,"cached_tokens":'),
    raw.replace('"cached_tokens":512', '"cached_tokens":1e-999'),
    raw.replace('"cached_tokens":512', '"cached_tokens":511.99999999999999'),
  ]) assert.equal(read(text, json), undefined);
});

test("the observer is passive, cancellable and consumable only once", () => {
  const bytes = Buffer.from(completed);
  const meter = responseUsage(responses, sse)!;
  meter.push(bytes);
  assert.equal(bytes.toString(), completed);
  assert(!JSON.stringify(meter).includes("private"));
  assert.deepEqual(meter.finish(), expected);
  meter.push(bytes);
  assert.equal(meter.finish(), undefined);
  const cancelled = responseUsage(responses, sse)!;
  cancelled.push(bytes);
  cancelled.abort();
  cancelled.push(bytes);
  assert.equal(cancelled.finish(), undefined);
});

test("a failed observation leaves the downstream byte stream intact", async () => {
  for (const [body, valid] of [[completed, true], [completed + completed + "tail", false]] as const) {
    const upstream = new PassThrough();
    const client = new PassThrough({ highWaterMark: 8 });
    const delivered: Buffer[] = [];
    client.on("data", chunk => delivered.push(chunk));
    const finish = once(client, "finish");
    const meter = responseUsage(responses, sse)!;
    upstream.pipe(client);
    upstream.on("data", chunk => meter.push(chunk));
    const bytes = Buffer.from(body);
    for (let i = 0; i < bytes.length; i += 11) upstream.write(bytes.subarray(i, i + 11));
    upstream.end();
    await finish;
    assert.deepEqual(Buffer.concat(delivered), bytes);
    assert.deepEqual(meter.finish(), valid ? expected : undefined);
  }
});

test("only matching routes, UTF-8 identity bodies and exact content lengths are accepted", () => {
  for (const path of ["", "/v1/responses/compact", "/v1/images", "/v1/other"])
    assert.equal(responseUsage(path, sse), undefined);
  for (const headers of [{}, { "content-type": "text/plain" }, { "content-type": ["application/json"] },
    { "content-type": "application/json; charset=latin1" }, { ...sse, "content-encoding": "gzip" },
    { ...json, "content-length": "-1" }, { ...json, "content-length": "9000000" }])
    assert.equal(responseUsage(responses, headers), undefined);
  for (const delta of [-1, 0, 1]) {
    const bytes = Buffer.from(completed);
    const meter = responseUsage(responses, { ...sse, "content-length": String(bytes.length + delta) })!;
    meter.push(bytes);
    assert.deepEqual(meter.finish(), delta ? undefined : expected);
  }
});

test("frame, header and cumulative budgets stop collection without affecting the caller", () => {
  const large = "x".repeat(512 * 1024);
  assert.equal(read(packet({ type: "response.output_text.delta", delta: large }) + completed, sse, responses, 8192), undefined);
  assert.equal(read(JSON.stringify({ ...response, text: large }), json, responses, 8192), undefined);
  assert.equal(read(": comment\n".repeat(5000) + "\n" + completed), undefined);
  const small = packet({ type: "response.output_text.delta", delta: "x".repeat(33000) });
  assert.deepEqual(read(small.repeat(20) + completed, sse, responses, 32768), expected);
  const meter = responseUsage(responses, sse)!;
  const bytes = Buffer.from(small);
  for (let i = 0; i < 260; i++) meter.push(bytes);
  meter.push(Buffer.from(completed));
  assert.equal(meter.finish(), undefined);
});

test("Chat Completions needs a final choice and [DONE] for a streamed usage trailer", () => {
  const counters = { prompt_tokens: 812, completion_tokens: 34, total_tokens: 846, prompt_tokens_details: { cached_tokens: 512 } };
  const choices = [{ index: 0, finish_reason: "stop" }];
  const body = { object: "chat.completion", usage: counters, choices };
  assert.deepEqual(read(JSON.stringify(body), json, chat), expected);
  const finish = (id?: unknown) => packet({ object: "chat.completion.chunk", id, choices, usage: null });
  const trailer = (id?: unknown) => packet({ object: "chat.completion.chunk", id, choices: [], usage: counters });
  const stop = finish(), last = trailer();
  assert.deepEqual(read(stop + last + done, sse, chat, 1), expected);
  assert.deepEqual(read(finish("a") + trailer("a") + done, sse, chat, 1), expected);
  const first = packet({ object: "chat.completion.chunk", id: "a", choices: [{ index: 0 }] });
  for (const body of [stop + last, stop + done, last + done, stop + last + last + done,
    finish("a") + trailer("b") + done, first + stop + trailer("b") + done,
    finish("x".repeat(512)) + last + done, stop + trailer(4) + done,
    stop.replace('"stop"', '"length"') + last + done, completed + done])
    assert.equal(read(body, sse, chat), undefined);
  assert.equal(read(JSON.stringify(body), json, responses), undefined);
  assert.equal(read(JSON.stringify(response), json, chat), undefined);
});

test("Messages counts cache reads and writes separately and waits for a final stop", () => {
  const counters = { input_tokens: 5, cache_creation_input_tokens: 12, cache_read_input_tokens: 80, output_tokens: 1 };
  const message = { type: "message", role: "assistant", usage: counters, stop_reason: null };
  const start = packet({ type: "message_start", message }, "message_start");
  const delta = packet({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } });
  const stop = packet({ type: "message_stop" });
  const counts = { inputTokens: 97, cachedTokens: 80, cacheWriteTokens: 12, outputTokens: 20 };
  const body = { ...message, stop_reason: "tool_use", usage: { ...counters, output_tokens: 20 } };
  assert.deepEqual(read(JSON.stringify(body), json, messages), counts);
  assert.deepEqual(read(start + packet({ type: "ping" }) + delta + stop, sse, messages), counts);
  const open = (index: number) => packet({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
  const part = (index: number) => packet({ type: "content_block_delta", index, delta: { type: "text_delta", text: "private" } });
  const close = (index: number) => packet({ type: "content_block_stop", index });
  const blocks = open(0) + part(0) + packet({ type: "ping" }) + part(0) + close(0) + open(1) + close(1);
  assert.deepEqual(read(start + blocks + delta + stop, sse, messages, 1), counts);
  for (const broken of [open(0), part(0), close(0), open(0) + part(0), open(0) + close(1),
    open(0) + part(1) + close(0), open(0) + open(1) + close(1) + close(0),
    blocks + part(1), blocks + close(1), blocks + open(0) + close(0)])
    assert.equal(read(start + broken + delta + stop, sse, messages), undefined);
  for (const data of [start, start + delta, start + stop, delta + stop, start + start + delta + stop,
    start + delta + delta + stop, start + delta + stop + stop,
    start + delta.replace("end_turn", "max_tokens") + stop,
    start + delta.replace('"output_tokens"', '"cache_read_input_tokens":99,"output_tokens"') + stop,
    start + packet({ type: "error", error: {} }) + delta + stop, completed])
    assert.equal(read(data, sse, messages), undefined);
  for (const usage of [{ input_tokens: 5 }, { ...counters, cache_creation_input_tokens: undefined },
    { ...counters, input_tokens: Number.MAX_SAFE_INTEGER }, { ...counters, cache_read_input_tokens: -1 }])
    assert.equal(read(JSON.stringify({ ...body, usage }), json, messages), undefined);
});

const generate = "/v1beta/models/fixture:generateContent";
const streamGenerate = "/v1internal:streamGenerateContent";
const metadata = { promptTokenCount: 812, cachedContentTokenCount: 512, candidatesTokenCount: 34,
  thoughtsTokenCount: 10, toolUsePromptTokenCount: 4, totalTokenCount: 860 };
const gemini = {
  responseId: "private-id", usageMetadata: metadata,
  candidates: [{ index: 0, finishReason: "STOP", content: { parts: [{ text: "private-answer" }] } }],
};
const partial = { responseId: gemini.responseId, candidates: [{ content: { parts: [{ text: "测试 🎧" }] } }],
  usageMetadata: { promptTokenCount: 812, cachedContentTokenCount: 512, candidatesTokenCount: 3, totalTokenCount: 815 } };

test("Gemini reads the inclusive prompt and explicit candidate count without inferring cache misses", () => {
  for (const wrap of [(v: unknown) => v, (response: unknown) => ({ response, traceId: "private-trace" })]) {
    assert.deepEqual(read(JSON.stringify(wrap(gemini)), json, generate, 1), expected);
    assert.deepEqual(read(packet(wrap(partial)) + packet(wrap(gemini)), sse, streamGenerate, 1), expected);
    assert.deepEqual(read(JSON.stringify([wrap(partial), wrap(gemini)]), json, streamGenerate), expected);
    const minimal = { ...gemini, usageMetadata: { promptTokenCount: 812 } };
    assert.deepEqual(read(JSON.stringify(wrap(minimal)), json, generate), { inputTokens: 812 });
    assert.deepEqual(read(packet(wrap(partial)) + packet(wrap(minimal)), sse, streamGenerate), { inputTokens: 812 });
    const zero = { ...gemini, usageMetadata: { promptTokenCount: 812, cachedContentTokenCount: 0 } };
    assert.deepEqual(read(JSON.stringify(wrap(zero)), json, generate), { inputTokens: 812, cachedTokens: 0 });
  }
  assert.equal(responseUsage("/v1internal:countTokens", json), undefined);
  assert.equal(read(JSON.stringify(gemini), json, responses), undefined);
});

test("Gemini requires an unambiguous, successful completion with consistent counters", () => {
  for (const bad of [
    partial, { ...gemini, error: {} }, { ...gemini, promptFeedback: { blockReason: "SAFETY" } },
    { ...gemini, candidates: [] }, { ...gemini, candidates: [{ finishReason: "MAX_TOKENS" }] },
    { ...gemini, candidates: [...gemini.candidates, { index: 1, finishReason: "SAFETY" }] },
    { response: gemini, error: {} }, { ...gemini, response: gemini }, { response: gemini, usageMetadata: metadata },
    { response: { ...gemini, error: {} } }, { ...gemini, usageMetadata: { totalTokenCount: 123 } },
    ...[{ promptTokenCount: -1 }, { cachedContentTokenCount: 813 }, { cachedContentTokenCount: null },
      { candidatesTokenCount: "34" }, { totalTokenCount: 859 }, { totalTokenCount: 861 }, { thoughtsTokenCount: 2 ** 53 }].map(fields =>
      ({ ...gemini, usageMetadata: { ...metadata, ...fields } })),
  ]) {
    assert.equal(read(JSON.stringify(bad), json, generate), undefined);
    assert.equal(read(packet(bad), sse, streamGenerate), undefined);
  }
  const raw = JSON.stringify(gemini);
  for (const value of ["1e-999", "511.99999999999999", '1,"cachedContentTokenCount":512']) {
    const text = raw.replace('"cachedContentTokenCount":512', '"cachedContentTokenCount":' + value);
    assert.equal(read(text, json, generate), undefined);
    assert.equal(read(packet(text), sse, streamGenerate), undefined);
  }
});

test("Gemini stream observations stop on mismatched envelopes, IDs, counts, errors or incomplete frames", () => {
  const end = packet(gemini);
  for (const body of [
    packet(partial), end.trimEnd(), end + end, end + "data:", end + packet({ error: {} }), packet({ error: {} }) + end,
    packet({ response: partial }) + end, packet({ ...partial, responseId: "different" }) + end,
    packet({ ...partial, responseId: "x".repeat(512) }) + end,
    ...[{ promptTokenCount: 811 }, { cachedContentTokenCount: 0 }, { candidatesTokenCount: 35 }, { thoughtsTokenCount: 11 }].map(fields =>
      packet({ ...partial, usageMetadata: { ...partial.usageMetadata, ...fields, totalTokenCount: undefined } }) + end),
    packet({ ...partial, padding: "x".repeat(512 * 1024) }) + end,
  ]) assert.equal(read(body, sse, streamGenerate, 8192), undefined);
  for (const text of [JSON.stringify([partial]), JSON.stringify([gemini, gemini]), JSON.stringify([gemini]).slice(0, -1)])
    assert.equal(read(text, json, streamGenerate), undefined);
});
