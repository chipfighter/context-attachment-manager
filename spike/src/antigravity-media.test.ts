// Synthetic Google sign-in requests. Only the temporary CAM index touches disk.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { gzipSync, gunzipSync } from "node:zlib";
import { rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { parseBody } from "../../plugin/src/core/engine/transport.ts";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";
import { png } from "./testkit.ts";

type Json = Record<string, any>;
const video = { path: "/fixture/short clip.mp4", mimeType: "video/mp4", data: "AQIDBA==" };
const audio = { path: "C:\\fixture\\tone.mp3", mimeType: "audio/mpeg", data: "BQYHCA==" };
const read = { name: "read_file" };
const fetch = { name: "cam_view_image", description: CORE_FETCH_REF_MARKER };
const user = (text: string) => ({ role: "user", parts: [{ text }] });
const model = (...parts: Json[]) => ({ role: "model", parts });
const call = ({ path }: typeof video, id?: string) => ({ functionCall: { ...read, args: { path }, ...(id && { id }) } });
const result = ({ mimeType, data }: typeof video, id?: string) => ({ functionResponse: {
  ...read, ...(id && { id }), response: { output: "Original result" }, parts: [{ inlineData: { mimeType, data } }],
} });
const prompt = user("Inspect media.");
const reply = model({ text: "Reviewed." });
const next = user("Summarize.");
const pair = (file: typeof video) => [model(call(file)), model(result(file))];
const old = (...items: Json[]) => [prompt, ...items, reply, next];
const allowed = (...tools: Json[]) => ({
  tools: [{ functionDeclarations: [read, fetch] }],
  toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: tools.map(t => t.name) } },
});

function tempIndex(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "cam-antigravity-media-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function fixture(t: TestContext) {
  const root = tempIndex(t);
  return (contents: Json[], request: Json = {}, lang: "en" | "zh" = "en", platform = "antigravity") => {
    const body = { model: "fixture", request: { contents, tools: [{ functionDeclarations: [read] }], ...request } };
    const original = Buffer.from(JSON.stringify(body, null, 2));
    const out = rewritePlatformRequest(platform, "/v1internal:streamGenerateContent", original, undefined, "fixture", root, lang);
    const sent = JSON.parse(out.body.toString()).request.contents as Json[];
    const unchanged = (reason = "") => {
      assert.ok(out.body.equals(original), reason);
      assert.equal(out.report.omittedMedia ?? 0, 0, reason);
    };
    return { ...out, sent, unchanged };
  };
}

// Windows App 2.39 uses a capital Path and user-role results. All bytes and paths here are synthetic.
const clip = { ...video, path: "C:\\fixture\\short clip.mp4" };
const videoMetadata = { contentLayers: ["FRAMES", "AUDIO"] };
const appCall = (file: typeof video, extra: Json = {}) =>
  model({ functionCall: { ...read, args: { Path: file.path, ...extra } } });
const appResult = ({ mimeType, data }: typeof video, extra: Json = {}) => ({
  role: "user", parts: [{ functionResponse: {
    ...read, response: { output: "Showing binary file of type " + mimeType },
    parts: [{ inlineData: { mimeType, data }, ...(mimeType === "video/mp4" && { videoMetadata, mediaProcessing: "STATIC" }), ...extra }],
  } }],
});

for (const file of [clip, audio]) test("Antigravity Windows 2.39: read_file " + file.mimeType, t => {
  const send = fixture(t);
  const items = [appCall(file), appResult(file)];
  send([prompt, ...items]).unchanged();
  const out = send(old(...items));
  assert.equal(out.report.omittedMedia, 1);
  assert.deepEqual(out.sent[1], items[0]);
  const fn = out.sent[2].parts[0].functionResponse;
  assert.equal(out.sent[2].role, "user");
  assert.deepEqual(fn.parts, []);
  assert.ok(fn.response.output.startsWith("Showing binary file of type " + file.mimeType));
  assert.match(fn.response.output, /read_file/);
  assert.deepEqual(send([...old(...items), ...items]).sent.slice(-2), items);
});

test("Antigravity: full static MP4 reads accept frames with or without an audio layer", t => {
  const send = fixture(t);
  // App 2.40 on Windows sent both layers even for a video-only file. FRAMES alone
  // is a synthetic compatibility case, not a way to detect the file's tracks.
  for (const contentLayers of [["FRAMES", "AUDIO"], ["FRAMES"]]) {
    const items = [appCall(clip), appResult(clip, { videoMetadata: { contentLayers } })];
    send([prompt, ...items]).unchanged();
    const out = send([...old(...items), ...items]);
    assert.equal(out.report.omittedMedia, 1);
    assert.deepEqual(out.sent[2].parts[0].functionResponse.parts, []);
    assert.deepEqual(out.sent.slice(-2), items);
  }
  for (const contentLayers of [[], ["AUDIO"], ["FRAMES", "FRAMES"], ["AUDIO", "FRAMES"],
    ["FRAMES", "TEXT"], ["FRAMES", "AUDIO", "TEXT"], "FRAMES", null]) {
    send(old(appCall(clip), appResult(clip, { videoMetadata: { contentLayers } }))).unchanged();
  }
  for (const extra of [{ mediaProcessing: "OTHER" }, { videoMetadata: { contentLayers: ["FRAMES"], startOffset: "1s" } }]) {
    const result = appResult(clip, { videoMetadata: { contentLayers: ["FRAMES"] }, ...extra });
    send([...old(appCall(clip), appResult(clip)), appCall(clip), result]).unchanged();
  }
});

test("Antigravity Windows: keep partial reads and unrecognized metadata", t => {
  const send = fixture(t);
  assert.equal(send(old(appCall(clip, { toolSummary: "Inspect clip" }), appResult(clip))).report.omittedMedia, 1);
  for (const args of [{ ByteOffset: 10 }, { toolSummary: 1 }]) {
    send(old(appCall(clip, args), appResult(clip))).unchanged();
  }
  for (const extra of [{ unknown: true }, { mediaProcessing: "OTHER" }, { videoMetadata: { ...videoMetadata, startOffset: "1s", endOffset: "3s" } }]) {
    send(old(appCall(clip), appResult(clip, extra))).unchanged();
  }
  send(old(appCall(audio), appResult(audio, { videoMetadata, mediaProcessing: "STATIC" }))).unchanged();
});

test("Antigravity: deferred gzip encoding preserves the parsed request for retries", t => {
  const root = tempIndex(t);
  const contents = old(appCall(clip), appResult(clip), appCall(audio), appResult(audio));
  const request = { request: { contents, tools: [{ functionDeclarations: [read, fetch] }] } };
  const json = JSON.stringify(request);
  const wire = gzipSync(json);
  const { parsed } = parseBody(wire, "gzip");
  assert.ok(parsed);
  const send = (defer: boolean) => rewritePlatformRequest("antigravity", "/v1internal:streamGenerateContent",
    wire, "gzip", "fixture", root, "en", parsed!, defer);
  const out = send(true);
  assert.equal(out.report.omittedMedia, 2);
  assert.ok(out.raw && out.raw.equals(out.body));
  assert.ok(out.raw.equals(gunzipSync(send(false).body)));
  assert.ok(out.raw.equals(send(true).body));
  assert.deepEqual(parsed.json, request);
  assert.equal(parsed.text, json);
  assert.equal(parsed.decoded.toString(), json);
  assert.equal(gunzipSync(wire).toString(), json);
});

test("Antigravity: keep consecutive reads and retries, then omit both on the next turn without an image tool", t => {
  const send = fixture(t);
  const first = [prompt, ...pair(video)];
  const both = [...first, ...pair(audio)];
  for (const input of [first, both, both]) send(input).unchanged();
  const later = [...both, reply, next];
  for (const lang of ["en", "zh"] as const) {
    const out = send(later, {}, lang);
    assert.equal(out.report.omittedMedia, 2);
    assert.doesNotMatch(JSON.stringify(out.report), /fixture|short clip|tone\.mp3|AQIDBA|BQYHCA/);
    assert.ok(out.body.equals(send(later, {}, lang).body));
    const expected: Json[] = structuredClone(later);
    for (const i of [2, 4]) {
      const output = out.sent[i].parts[0].functionResponse.response.output;
      assert.match(output, /^Original result\n[\s\S]*read_file/);
      assert.equal(/[\u4e00-\u9fff]/.test(output), lang === "zh");
      const fn = expected[i].parts[0].functionResponse;
      fn.parts = [];
      fn.response.output = output;
    }
    assert.deepEqual(out.sent, expected);
    const again = send([...later, ...pair(video)], {}, lang);
    assert.deepEqual(again.sent.slice(0, later.length), out.sent, "the re-read preserves the existing prefix");
    assert.deepEqual(again.sent.slice(-2), pair(video), "the new result remains complete");
  }
});

test("Antigravity: completing other tools cannot retire this turn's media", t => {
  const send = fixture(t);
  const history = [prompt, ...pair(video)];
  const action = model({ functionCall: { name: "list_files", args: {} } });
  const done = model({ functionResponse: { name: "list_files", response: { output: "done" } } });
  send([...history, next]).unchanged("interrupted before the model replied");
  send([...history, model({ text: "thinking", thought: true }), next]).unchanged();
  send([...history, action]).unchanged();
  send([...history, action, model({ functionResponse: { name: "other", response: {} } })]).unchanged();
  const listing = [...history, action, done];
  send(listing).unchanged();
  send([...listing, next]).unchanged("interrupted after a tool result");
  const progress = model({ text: "Checking the rest." });
  send([...history, progress, action, done, next]).unchanged("progress before a tool is not a final answer");
  const command = model({ functionCall: { name: "run_command", args: {} } });
  const result = { role: "user", parts: [{ functionResponse: { name: "run_command", response: { output: "done" } } }] };
  const both = [...listing, appCall(audio), appResult(audio), command, result];
  send(both).unchanged();
  send([...both, reply]).unchanged();
  const out = send([...both, reply, next]);
  assert.equal(out.report.omittedMedia, 2);
  assert.deepEqual(out.sent[2].parts[0].functionResponse.parts, []);
  assert.deepEqual(out.sent[6].parts[0].functionResponse.parts, []);
  assert.deepEqual(out.sent.slice(3, 5), [action, done]);
  assert.deepEqual(out.sent.slice(-4), [command, result, reply, next]);
});

test("Antigravity: parallel reads match unique ids even out of order, ambiguous batches stay intact", t => {
  const send = fixture(t);
  const batch = (a?: string, b?: string, c = b, d = a) =>
    old(model(call(video, a), call(audio, b)), model(result(audio, c), result(video, d)));
  const out = send(batch("v", "a"));
  assert.equal(out.report.omittedMedia, 2);
  assert.deepEqual(out.sent[2].parts.map((p: Json) => [p.functionResponse.id, p.functionResponse.parts]), [["a", []], ["v", []]]);
  for (const input of [batch(), batch("a", "a"), batch("v", "a", "x"), batch("v", "a", "v", "v")]) send(input).unchanged();
});

test("Antigravity: a failed or changed re-read keeps the previous original", t => {
  const send = fixture(t);
  const history = [...old(...pair(video)), model(call(video))];
  const failed = { functionResponse: { ...read, response: { error: "missing" } } };
  const missing = { functionResponse: { ...read, response: { output: "Error: file not found" }, parts: [] } };
  for (const part of [failed, missing, result({ ...video, data: "CQoLDA==" })]) send([...history, model(part)]).unchanged();
  const range = { functionCall: { ...read, args: { path: video.path, offset: 10 } } };
  send([...old(...pair(video)), model(range), model(result(video))]).unchanged();
  send([...old(...pair(audio)), model(call({ ...audio, path: "c:/fixture/TONE.mp3" })), model(failed)]).unchanged();
  const partial = send([...old(...pair(video), ...pair(audio)), model(call(video)), model(failed)]);
  assert.equal(partial.report.omittedMedia, 1);
  assert.deepEqual(partial.sent[2], model(result(video)));
  assert.deepEqual(partial.sent[4].parts[0].functionResponse.parts, []);
  assert.deepEqual(partial.sent.at(-1), model(failed));
});

test("Antigravity: only a supported, unsigned, unambiguous read from an allowed local path can leave", t => {
  const send = fixture(t);
  const history = old(...pair(video));
  send(history, {}, "en", "gemini-cli").unchanged();
  send(history, { tools: [] }).unchanged();
  send(history, { toolConfig: { functionCallingConfig: { mode: "NONE" } } }).unchanged();
  for (const path of ["clip.mp4", "/folder/../clip.mp4", "https://example.test/clip.mp4", "//server/share/clip.mp4",
    "\\\\server\\share\\clip.mp4", "\\\\?\\C:\\clip.mp4", "\\\\.\\pipe\\clip.mp4"]) {
    send(old(...pair({ ...video, path }))).unchanged(path);
  }
  const inline = result(video).functionResponse.parts[0];
  const linked = { inlineData: { ...inline.inlineData, displayName: "linked.mp4" } };
  const other = (parts: Json[], output: unknown) => ({ functionResponse: { ...read, response: { output }, parts } });
  for (const part of [
    { ...result(video), thoughtSignature: "opaque" }, result({ ...video, mimeType: "video/webm" }),
    { functionResponse: { ...result(video).functionResponse, error: "failed" } },
    { functionResponse: { ...result(video).functionResponse, response: { output: "partial", error: "failed" } } },
    { functionResponse: { ...result(video).functionResponse, willContinue: true } },
    result({ ...video, data: "????" }), result(audio),
    other([inline, inline], "two clips"), other([inline], { $ref: "linked.mp4" }), other([linked], "named"),
    other([{ fileData: { mimeType: "video/mp4", fileUri: "file:///fixture/clip.mp4" } }], "reference"),
  ]) send(old(model(call(video)), model(part))).unchanged();
  send(old(model(result(video)))).unchanged();
  send(old(model(call(video, "a")), model(result(video, "b")))).unchanged();
  send([{ role: "user", parts: [{ text: "upload" }, inline] }, reply, next]).unchanged();
});

test("Antigravity: image and native read tools are gated independently in a mixed request", t => {
  const send = fixture(t);
  const picture = { inlineData: { mimeType: "image/png", data: png(3, 3, () => [8, 90, 20]).toString("base64") } };
  const mixed = [{ role: "user", parts: [...prompt.parts, picture] }, ...pair(video), reply, next];
  for (const tools of [[fetch], [read], [fetch, read]]) {
    const out = send(mixed, allowed(...tools));
    assert.equal(out.report.omittedMedia ?? 0, Number(tools.includes(read)));
    assert.equal(out.report.replaced?.length ?? 0, Number(tools.includes(fetch)));
    assert.equal(out.body.includes(picture.inlineData.data), !tools.includes(fetch));
    assert.equal(out.body.includes(video.data), !tools.includes(read));
  }
});

test("A1: unknown capability, conflicting aliases or duplicate declarations cannot authorize omissions", t => {
  const send = fixture(t);
  const image = { inlineData: { mimeType: "image/png", data: png(3, 3, () => [8, 90, 20]).toString("base64") } };
  const history = [{ role: "user", parts: [...prompt.parts, image] }, ...pair(video), reply, next];
  const defs = { functionDeclarations: [read, fetch] };
  for (const choice of [{ mode: 3 }, { mode: "UNKNOWN" }, { allowedFunctionNames: read.name },
    { allowedFunctionNames: [null, read.name] }, { allowedFunctionNames: [], allowed_function_names: [read.name] }, null]) {
    send(history, { tools: [defs], toolConfig: { functionCallingConfig: choice } }).unchanged();
  }
  send(history, { tools: [defs, defs] }).unchanged();
  send(history, { tools: [defs], toolConfig: {}, tool_config: {} }).unchanged();
  send(history, { tools: [{ ...defs, function_declarations: [read] }] }).unchanged();
  const out = send(history, { tools: [{ function_declarations: [fetch, read] }],
    tool_config: { function_calling_config: { mode: "ANY", allowed_function_names: [read.name] } } });
  assert.equal(out.report.omittedMedia, 1);
  assert.deepEqual(out.sent[0], history[0]);
});

test("A1: progressive reads, ranges and signed results protect every prior copy of that source", t => {
  const send = fixture(t);
  const first = appCall(clip), part = first.parts[0];
  const signedCall = model({ ...part, thoughtSignature: "opaque" });
  const result = appResult(clip), fn = result.parts[0].functionResponse;
  const history = old(signedCall, result);
  const out = send(history);
  assert.equal(out.report.omittedMedia, 1);
  assert.deepEqual(out.sent[1], signedCall);
  const changed = (extra: Json) => model({ functionResponse: { ...fn, ...extra } });
  for (const extra of [{ startOffset: "1s" }, { thoughtSignature: "" }, { thought_signature: "opaque" },
    { signature: "opaque" }, { will_continue: true }, { willContinue: 0 }, { scheduling: "SILENT" }]) {
    send([...history, first, changed(extra)]).unchanged();
  }
  for (const extra of [{ partialArgs: [] }, { willContinue: true }, { endOffset: "2s" }]) {
    send([...history, model({ functionCall: { ...part.functionCall, ...extra } }), result]).unchanged();
  }
  for (const item of [{ ...result, thoughtSignature: "x" }, { ...result, role: "tool" },
    appResult(clip, { videoMetadata: { contentLayers: ["FRAMES"] } })]) {
    send([...history, first, item]).unchanged();
  }
  for (const Path of ["C:/fixture//short clip.mp4", "c:/fixture/./short clip.mp4", "C:\\fixture\\.\\SHORT CLIP.MP4"]) {
    send([...history, appCall(clip, { Path }), changed({ parts: [] })]).unchanged();
  }
  send([...history, appCall(clip, { Path: "D:/new.mp4", path: clip.path }), result]).unchanged();
});

test("A1: graphic and sound from one result stay together, including signed, ranged or referenced groups", t => {
  const send = fixture(t);
  const image = { inlineData: { mimeType: "image/png", data: png(3, 3, () => [8, 90, 20]).toString("base64") } };
  const media = result(video).functionResponse.parts[0];
  const fn = { name: "read_file", response: { output: "image" }, parts: [image] };
  const tools = allowed(read, fetch);
  for (const part of [
    { functionResponse: fn, thoughtSignature: "opaque" },
    { functionResponse: { ...fn, thought_signature: "" } },
    { functionResponse: { ...fn, parts: [image, media] } },
    { functionResponse: { ...fn, parts: [image, { fileData: { fileUri: "file:///opaque" } }] } },
    { functionResponse: { ...fn, parts: [image, { ...image, thought: true }] } },
    { functionResponse: { ...fn, parts: [image, { inlineData: { ...image.inlineData, displayName: "linked" } }] } },
    { functionResponse: { ...fn, startOffset: 0 } },
    { functionResponse: { ...fn, response: { output: "partial", error: "failed" } } },
  ]) {
    send(old(appCall(clip), model(part)), tools).unchanged();
    const input = old(appCall(clip), model(part), ...pair(audio));
    const out = send(input, tools);
    assert.equal(out.report.omittedMedia, 1);
    assert.deepEqual(out.sent[2], input[2]);
    assert.equal(out.report.images, 0);
  }
  for (const group of [[{ ...image, thoughtSignature: "opaque" }], [image, media], [image, { fileData: {} }]]) {
    send([{ role: "user", parts: [...prompt.parts, ...group] }, reply, next], tools).unchanged();
  }
});

test("A1: buffered ambiguous JSON stays byte-exact, including escaped duplicate keys", t => {
  const root = tempIndex(t);
  const request = { contents: old(appCall(clip), appResult(clip)), tools: [{ functionDeclarations: [read] }] };
  const json = JSON.stringify(request);
  for (const wire of [json.replace('"Path":', '"P\\u0061th":"C:/other.mp4","Path":'),
    json.replace('"data":', '"data":"AAAA","data":'), JSON.stringify({ ...request, request })]) {
    const original = Buffer.from(wire);
    const out = rewritePlatformRequest("antigravity", "/v1internal:streamGenerateContent", original, undefined, null, root, "en");
    assert.ok(out.body.equals(original));
    assert.equal(out.report.skipped, "ambiguous App request");
  }
});

test("A1: unrecognized part aliases cannot hide the last call or a failed re-read", t => {
  const send = fixture(t);
  const first = appCall(clip);
  const action = { function_call: first.parts[0].functionCall };
  const failure = { function_response: { ...read, response: { error: "missing" } } };
  send([...old(first, appResult(clip)), model(action), model(failure)]).unchanged();
  send([...old(first, appResult(clip)), model(action), model({ functionResponse: failure.function_response })]).unchanged();
  send(old(model(first.parts[0], action), appResult(clip))).unchanged();
  send([prompt, first, appResult(clip), reply, model(action), next]).unchanged();
});
