// Synthetic full HTTP replays. Scale the ingress budget, not the rules for
// earning image credit, matching the audio timeline or authorizing playback.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import { rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { readNativeAudio } from "../../plugin/src/adapters/codex/native-audio.ts";
import { nativeToolFor } from "../../plugin/src/adapters/codex/native-reader.ts";
import { codexRequestReader, type CheckOmissions } from "../../plugin/src/adapters/codex/request-reader.ts";
import { BodyTooLarge, readManagedBody } from "../../plugin/src/core/engine/request-body.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityPng } from "./codex-capacity-fixture.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

type Row = Record<string, any>;
const tool = nativeToolFor("en");
const tools = [{ type: "function", name: tool.name, parameters: tool.inputSchema }];
const selection = { threadId: THREAD, auto: true, unchecked: {}, autoSince: "2026-09-24T10:00:00Z" };
const call = (call_id: string) => ({ type: "function_call", name: "sample", call_id, arguments: "{}" });
const pair = (call_id: string, ...output: Row[]) => [call(call_id), { type: "function_call_output", call_id, output }];
const still = (n: number, side: number) => ({
  type: "input_image", image_url: "data:image/png;base64," + capacityPng(n, side).toString("base64"),
});
const picture = (n: number, side: number) => pair("s" + n, still(n, side));
function audio(seed: number) {
  const header = Buffer.from("524946462420000057415645666d74201000000001000100803e0000007d0000020010006461746100200000", "hex");
  const wav = Buffer.concat([header, Buffer.alloc(8192)]);
  for (let i = header.length; i < wav.length; i += 2) {
    seed = Math.imul(seed, 1664525) + 1013904223;
    wav.writeUInt16LE(seed >>> 16, i);
  }
  return { type: "input_audio", audio_url: "data:audio/wav;base64," + wav.toString("base64") };
}
const heard = (input: Row[]) => input.flatMap(item =>
  (item.output ?? []).filter((p: Row) => p.type === "input_audio").map((p: Row) => p.audio_url));
const user = { type: "message", role: "user", content: [{ type: "input_text", text: "Listen and compare." }] };
const serialize = (input: Row[], reader = true) => Buffer.from(JSON.stringify({ input, tools: reader ? tools : [] }));

function session(root: string, input: Row[], archived?: Row[]) {
  const sessions = join(root, "sessions"), dir = join(root, "selection");
  const records = (items: Row[]) => items.map(item => line("response_item", item)).join("");
  const history = archived ? records(archived) + line("compacted", { replacement_history: [input[0]] }) +
    records(input.slice(1)) : records(input);
  const file = startThread(sessions, THREAD, {}, 0, turn("t") + line("turn_context", { turn_id: "t", disabled_plugin_ids: [] }) +
    history + records([call("fetch")]));
  writeSelection(selection, dir);
  const rewrite = (parsed: { json: Row; text: string }, limit: number, check?: CheckOmissions) => {
    const { report } = rewriteCodexInput(parsed, THREAD, sessions, dir, "t", null, undefined, false, null, check,
      { dir, limit, stage() {} });
    return { report, input: parsed.json.input as Row[], raw: Buffer.from(JSON.stringify(parsed.json)) };
  };
  const small = (bytes: Buffer, limit: number, over = true) => {
    const reader = codexRequestReader(sessions, THREAD, null, true, true);
    reader.write(bytes);
    const parsed = reader.finish();
    const proof = over ? reader.check(parsed.json.input, bytes.length - limit) : undefined;
    const out = rewrite(parsed, limit, proof && ((...args) => {
      proof.verify(...args);
      if (args[4] === "trial") assert.throws(() => proof.assertApproved(), BodyTooLarge);
    }));
    proof?.assertApproved();
    return out;
  };
  return { sessions, dir, file, small, rewrite };
}

test("streamed zstd keeps image proof and native replay across the decoded limit", async t => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-large-audio-"));
  const input = [user, ...Array.from({ length: 92 }, (_, i) => pair("a" + i, audio(i))).flat(),
    ...Array.from({ length: 27 }, (_, i) => picture(i, 512)).flat(), ...pair("now", audio(99))];
  const { sessions, dir, file, rewrite } = session(root.path, input);
  const before = readFileSync(file);
  const bytes = serialize(input), wire = zstdCompressSync(bytes);
  async function send(limit: number) {
    const reader = codexRequestReader(sessions, THREAD, null, true);
    const request = await readManagedBody(Readable.from([wire]), "zstd", limit, () => {}, () => reader, limit);
    assert(request.streamed && request.decodedBytes === bytes.length);
    assert.equal(request.historyRequired, bytes.length > limit ? bytes.length - limit : undefined);
    const proof = request.historyRequired ? reader.check(request.parsed.json.input, request.historyRequired) : undefined;
    const out = rewrite(request.parsed, limit, proof?.verify);
    proof?.assertApproved();
    assert(out.raw.length <= limit);
    return out;
  }
  const normal = await send(bytes.length);
  const large = await send(bytes.length - 1);
  assert(large.raw.equals(normal.raw));
  assert.equal(large.report.nativeAudio.omitted, 92);
  assert.equal(large.report.replaced.length, 20);
  const sent = zstdCompressSync(large.raw);
  assert(sent.length < wire.length);
  t.diagnostic(`zstd bytes across threshold: ${wire.length} -> ${sent.length} (${large.report.nativeAudio.savedBytes} decoded audio bytes saved)`);
  assert.deepEqual(heard(large.input), [audio(99).audio_url]);
  const id = large.raw.toString().match(/AUD-\d+-\d+-[a-f0-9]{24}/)?.[0];
  assert(id);
  assert.equal(readNativeAudio(sessions, dir, selection, "t", { id }, undefined, "fetch")?.data,
    audio(0).audio_url.split(",")[1]);
  assert(before.equals(readFileSync(file)));
});

test("a protected frame counts toward ingress without cancelling omissions of independent screenshots", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-mixed-ingress-"));
  const shots = Array.from({ length: 27 }, (_, i) => picture(i, 64)).flat();
  // The same pixels occur in an ordinary screenshot and a protected result.
  const mixed = pair("mixed", still(0, 64), audio(88));
  const input = [user, ...pair("old", audio(1)), ...shots, ...mixed];
  const { small } = session(root.path, input);
  const bytes = serialize(input);
  const ordinary = small(bytes, bytes.length, false);
  assert.equal(ordinary.report.replaced.length, 20);
  assert.equal(ordinary.report.nativeAudio.omitted, 1);
  const credit = ordinary.report.replaced.reduce((n: number, r: Row) => n + r.base64Chars, 0);
  const limit = bytes.length - credit;
  const large = small(bytes, limit);
  assert(large.raw.length <= limit);
  assert(large.raw.equals(ordinary.raw));
  assert.deepEqual(large.input.slice(-2), mixed);
  assert(large.raw.equals(small(bytes, limit).raw));
});

test("replay can retire a separate screenshot across a mixed result, but never the frame or latest screenshot", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-mixed-replay-"));
  const first = picture(1, 64), last = picture(2, 64);
  const mixed = pair("mixed", still(1, 64), audio(88));
  const input = [user, ...first, ...mixed, ...last];
  const { small } = session(root.path, input);
  const bytes = serialize(input);
  const limit = bytes.length - 4096;
  const large = small(bytes, limit);
  assert.equal(large.report.replayOmitted, 1);
  assert.deepEqual(large.report.replaced.map((r: Row) => r.id), ["IMG-001"]);
  assert.deepEqual(large.input.filter(r => r.call_id === "mixed"), mixed);
  assert.deepEqual(large.input.at(-1)?.output.at(-1), still(2, 64));
  assert(large.raw.length <= limit);
  const only = serialize([user, ...first, ...mixed]);
  assert.throws(() => small(only, only.length - 1), BodyTooLarge);
});

test("a silent video frame locks its parallel action under replay pressure", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-video-parallel-"));
  const [callA, shot] = picture(1, 64);
  const [callB, video] = pair("video", { ...still(1, 64), timestamp_seconds: 1 });
  const group = [callA, callB, shot, video];
  const input = [user, ...picture(0, 64), ...group, ...picture(2, 64)];
  const { small } = session(root.path, input);
  const bytes = serialize(input);
  const large = small(bytes, bytes.length - 4096);
  assert.deepEqual(large.report.replaced.map((r: Row) => r.id), ["IMG-001"]);
  const sent = large.input.filter(r => r.call_id === "video" || r.call_id === "s1");
  assert.deepEqual(sent.map(r => r.call_id), group.map(r => r.call_id));
  assert.deepEqual(sent.at(-1), video);
  assert.deepEqual(sent[2].output.at(-1), still(1, 64));
  // Only the first screenshot can earn credit, even in a trial.
  const chars = still(0, 64).image_url.split(",")[1].length;
  assert.throws(() => small(bytes, bytes.length - chars - 1), BodyTooLarge);
});

test("audio savings cannot replace image credit or retire the latest comparison on retry", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-audio-credit-"));
  const input = [user, ...pair("original", audio(1), audio(2), audio(3)),
    ...Array.from({ length: 6 }, (_, i) => picture(i, 64)).flat(),
    ...pair("previous", audio(1)), ...pair("latest", audio(2))];
  const { small } = session(root.path, input);
  const bytes = serialize(input), limit = bytes.length - 4096;
  const ordinary = small(bytes, limit, false);
  assert(ordinary.raw.length < limit);
  assert.equal(ordinary.report.replaced.length, 0);
  const large = small(bytes, limit);
  assert.equal(large.report.replayOmitted, 1);
  assert.equal(large.report.replaced.length, 1);
  assert(large.raw.length <= limit);
  assert.deepEqual(heard(large.input), [audio(1).audio_url, audio(2).audio_url]);
  assert(large.raw.equals(small(bytes, limit).raw));
  const prefix = serialize(input.slice(0, -2));
  assert.deepEqual(heard(small(prefix, prefix.length - 4096).input), [audio(1).audio_url]);
  const missing = serialize(input, false);
  assert.deepEqual(heard(small(missing, missing.length - 4096).input), heard(input));
  const altered = serialize(input.with(2, pair("original", audio(7))[1]));
  assert.deepEqual(heard(small(altered, altered.length - 4096).input), [audio(7).audio_url, audio(2).audio_url]);
});

test("unrecoverable image credit refuses the request even when the audio alone would fit", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-audio-deny-"));
  const input = [user, ...pair("original", audio(1), audio(2)), ...picture(0, 64), ...pair("latest", audio(3))];
  const { small } = session(root.path, input);
  const bytes = serialize(input), limit = bytes.length - 4096;
  assert(small(bytes, limit, false).raw.length < limit);
  assert.throws(() => small(bytes, limit), BodyTooLarge);
});

test("a failed optional planner keeps normal selection and the full ingress proof", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-proof-recovery-"));
  const input = [user, ...Array.from({ length: 16 }, (_, n) => picture(n, 64)).flat()];
  const { sessions, dir } = session(root.path, input);
  const bytes = serialize(input);
  function send(required: number, broken = false) {
    const reader = codexRequestReader(sessions, THREAD, null, true, true);
    reader.write(bytes);
    const parsed = reader.finish();
    const proof = reader.check(parsed.json.input, required);
    const pressure = { bind(): never { throw Error("planner unavailable"); }, reject() {} };
    const budget = { dir, limit: bytes.length, stage() { assert.fail("no receipt"); }, pressure: broken ? undefined : pressure };
    const { report } = rewriteCodexInput(parsed, THREAD, sessions, dir, "t", null, undefined, false, null,
      broken ? () => { checks++; throw Error("proof unavailable"); } : proof.verify, budget);
    proof.assertApproved();
    assert(Buffer.byteLength(JSON.stringify(parsed.json)) <= bytes.length - required);
    assert.deepEqual(parsed.json.input.at(-1).output.at(-1), still(15, 64));
    return report;
  }
  let checks = 0;
  assert.throws(() => send(4096, true), /proof unavailable/);
  assert.equal(checks, 1);
  const report = send(4096);
  assert.equal(report.replayUnavailable, true);
  assert(report.replaced.length > 0);
  assert.throws(() => send(bytes.length - 4096), BodyTooLarge);
});

test("HTTP can fit verified omissions under the hard limit when mandatory data exceeds the replay target", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-http-limit-"));
  const input = [user, ...picture(1, 64), ...picture(2, 64), ...picture(3, 64)];
  const { sessions, dir } = session(root.path, input);
  const bytes = serialize(input);
  const hard = bytes.length - 4096;
  let staged = 0;
  function send(ingressLimit?: number, verify?: CheckOmissions) {
    const reader = codexRequestReader(sessions, THREAD, null, true, true);
    reader.write(bytes);
    const parsed = reader.finish();
    const proof = reader.check(parsed.json.input, bytes.length - hard);
    const budget = { dir, limit: 8192, ingressLimit, stage() { staged++; } };
    const { report } = rewriteCodexInput(parsed, THREAD, sessions, dir, "t", null, undefined, false,
      null, verify ?? proof.verify, budget);
    proof.assertApproved();
    assert(Buffer.byteLength(JSON.stringify(parsed.json)) <= hard);
    // The final complete screenshot now has the same group terminator
    // as a WS continuation. It cannot displace the latest tool result.
    assert.deepEqual(parsed.json.input.at(-1), {
      type: "message", role: "developer", content: [{ type: "input_text", text: "" }],
    });
    assert.equal(parsed.json.input.at(-2).call_id, "s3");
    assert.deepEqual(parsed.json.input.at(-2).output.at(-1), still(3, 64));
    return report;
  }
  assert.throws(() => send(), BodyTooLarge);
  let checks = 0;
  assert.throws(() => send(hard, () => { checks++; throw new BodyTooLarge(); }), BodyTooLarge);
  assert.equal(checks, 1, "invalid evidence cannot trigger another plan");
  assert.equal(staged, 0);
  const report = send(hard);
  assert.equal(report.replayOmitted, 1);
  assert.equal(staged, 1);
  writeSelection({ ...selection, pinned: {
    "function_call_output:s1#0": { id: "IMG-001", at: selection.autoSince },
    "function_call_output:s2#0": { id: "IMG-002", at: selection.autoSince },
  } }, dir);
  assert.throws(() => send(hard), BodyTooLarge);
  assert.equal(staged, 1);
});

test("a compacted audio manifest does not move the image slots used for ingress proof", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-audio-manifest-"));
  const input = [{ type: "compaction", id: "summary" }, ...pair("old", audio(5)),
    ...Array.from({ length: 6 }, (_, i) => picture(i, 64)).flat(), ...pair("latest", audio(7))];
  const { small } = session(root.path, input, [user, ...pair("archived", audio(4))]);
  const bytes = serialize(input), limit = bytes.length - 4096;
  const out = small(bytes, limit);
  assert.equal(out.report.nativeAudio.listed, 1);
  assert.equal(out.report.nativeAudio.omitted, 1);
  assert.equal(out.report.replaced.length, 1);
  assert.match(out.input[1].content[0].text, /AUD-/);
  assert.deepEqual(heard(out.input), [audio(7).audio_url]);
  assert(out.raw.length <= limit);
});
