// The cards-only subprocess is a local deterministic generator. No live arm.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { crc32 } from "node:zlib";
import { decodePng } from "../../plugin/src/core/png.ts";
import { applyCanvas } from "./issue33-canvas.ts";
import { edgeFixture, visionFixture } from "./issue33-vision-fixture.ts";
import { png } from "../src/testkit.ts";

type Json = Record<string, any>;
const script = "const r=await tools.mcp__cards__imagegen_fixture({}); for(const part of r.content) if(part.type==='image') image(part);";
const call = { type: "custom_tool_call", name: "exec", namespace: "functions", input: script, call_id: "fixture" };
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const image = (data: Buffer) => ({ type: "input_image", image_url: "data:image/png;base64," + data.toString("base64"), detail: "original" });
const text = (text: string) => ({ type: "input_text", text });
const result = (output: Json[]) => ({ type: "custom_tool_call_output", call_id: "fixture", output });
const fixture = (a: Buffer, b: Buffer) => ({
  expected: [digest(a), digest(b)] as [string, string],
  value: { type: "response.create", model: "fixture", input: [call, result([text("Script completed"),
    text("[Image IMG-001 included | generated]"), image(a), text("[Image IMG-002 included | generated]"), image(b)])] } as Json,
});
const a = png(640,640,(x,y) => [x & 255,y & 255,255]);
const b = png(640,640,(x,y) => [x & 255,y & 255,0]);
function untouched(value: Json, expected = fixture(a,b).expected) {
  const saved = JSON.stringify(value);
  assert.equal(applyCanvas(value, expected), 0);
  assert.equal(JSON.stringify(value), saved);
}

test("one wire change matches --row exactly and leaves the original timeline, labels and other occurrences intact", () => {
  const cards = (...options: string[]): Buffer[] => {
    const input = JSON.stringify({ method: "tools/call", params: { name: "imagegen_fixture", arguments: {} }, id: 1 }) + "\n";
    const raw = execFileSync(process.execPath, [join(import.meta.dirname, "issue33-live.ts"), "--cards", "33", "77", ...options],
      { input, encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 ** 2 });
    return JSON.parse(raw).result.content.map((p: Json) => Buffer.from(p.data, "base64"));
  };
  const [first, second] = cards(), [same, target] = cards("--row");
  assert(first.equals(same));
  const { value, expected } = fixture(first, second);
  const other = { type: "message", role: "user", content: [image(second)] };
  const recall = { ...call, call_id: "recall", input: script.replace("cards__imagegen_fixture", "codex_attachment_manager__cam_view_image") };
  value.input.push(other, recall, { ...value.input[1], call_id: recall.call_id });
  const original = JSON.stringify(value);
  const copy = { ...value };
  assert.equal(applyCanvas(copy, expected), 1);
  assert.equal(JSON.stringify(value), original);
  const wanted = JSON.parse(original);
  wanted.input[1].output[4] = image(target);
  assert.deepEqual(copy, wanted);
  assert.equal(applyCanvas(copy, expected), 0);
  const decoded = decodePng(Buffer.from(copy.input[1].output.at(-1).image_url.split(",")[1], "base64"));
  assert.equal(decoded.width,640);
  assert.equal(decoded.height,641);
  assert(decoded.pixels.subarray(0, -640*4).equals(decodePng(second).pixels));
  assert(decoded.pixels.subarray(-640*4).every(v => v === 255));
});

test("the chart fixture accepts the same forwarding script with braces and preserves every original scanline", () => {
  const first = visionFixture(137).png, second = visionFixture(33).png;
  const { value, expected } = fixture(first, second);
  const input = 'const res = await tools.mcp__cards__imagegen_fixture({});\n' +
    'for (const p of res.content) { if (p.type === "image") { image(p); } }';
  value.input[0] = { ...call, input };
  assert.equal(applyCanvas(value, expected), 1);
  const updated = decodePng(Buffer.from(value.input[1].output.at(-1).image_url.split(",")[1], "base64"));
  assert(updated.pixels.subarray(0, -640*4).equals(decodePng(second).pixels));
  assert(updated.pixels.subarray(-640*4).every(v => v === 255));
});

test("non-square fixture previews preserve every original RGBA pixel, including partial alpha at the last column", () => {
  for (const layout of [43, 68, 101, 126, 166, 225]) {
    const first = edgeFixture(1,layout), second = edgeFixture(layout,layout);
    const { value, expected } = fixture(first.png,second.png);
    assert.equal(applyCanvas(value, expected, true),1);
    const after = decodePng(Buffer.from(value.input[1].output[4].image_url.split(",")[1], "base64"));
    assert.equal(after.width, second.width);
    assert.equal(after.height, second.height + 1);
    const before = decodePng(second.png);
    assert.deepEqual(after.pixels.subarray(0,before.pixels.length), before.pixels);
    assert(after.pixels.subarray(before.pixels.length).every(v => v === (second.alpha ? 0 : 255)));
    assert.equal(before.pixels.at(-1), second.alpha ? 204 : 255);
    assert.equal(after.pixels.at(-1), second.alpha ? 0 : 255);
  }
});

test("hash the original binary in order and require both images in one unambiguous result", () => {
  const { value, expected } = fixture(a,b);
  const [left,right] = expected;
  for (const hash of [[right,left], [left,left], [left,digest(b.toString("base64"))], [digest("mismatch"),right], ["",right]]) {
    untouched(value, hash as [string,string]);
  }
  for (const input of [
    [call, result([image(b), image(a)])], [call, result([image(a)]), result([image(b)])],
    [call, result([image(a), image(b), image(a)])], [call, result([image(a), { ...image(b), file_id: "other" }])],
    [call, result([image(a), { ...image(b), image_url: image(b).image_url + "\n" }])],
    [call, result([image(a), { ...image(b), image_url: image(b).image_url.replace("png", "jpeg") }])],
    [call, result([image(a), { ...image(b), type: "output_image" }])],
    [call, { ...value.input[1], type: "function_call_output" }], [call, { ...value.input[1], call_id: "other" }],
    [...value.input, value.input[1]], [call, ...value.input], [...value.input].reverse(), [value.input[1]], [],
  ]) untouched({ input });
  untouched({ ...value, previous_response_id: "unknown" });
  untouched({ ...value, generate: false });
});

test("never process a fetch, unrelated tool, fabricated script or failed result", () => {
  const { value } = fixture(a,b);
  for (const input of [
    script.replace("mcp__cards__imagegen_fixture", "mcp__codex_attachment_manager__cam_view_image"),
    script.replace("mcp__cards__", "mcp__other__"), script + "await tools.cam_view_image({});",
    JSON.stringify(script), "/*" + script + "*/", script.replace("image(part)", "image(foo)"),
  ]) untouched({ input: [{ ...call, input }, value.input[1]] });
  for (const change of [{ name: "cam_view_image" }, { namespace: "other" }, { status: "failed" }]) {
    untouched({ input: [{ ...call, ...change }, value.input[1]] });
  }
  for (const label of ["[图片 IMG-001 取回的原图｜图]", "[Image IMG-002 fetched original | code]"]) {
    untouched({ input: [call, result([image(a), text(label), image(b)])] });
  }
  untouched({ input: [call, { ...value.input[1], isError: true }] });
});

test("even matching digests cannot authorize malformed, non-RGB, wrong-size or extended PNGs", () => {
  const change = (position: number, byte: number) => {
    const changed = Buffer.from(b);
    changed[position] = byte;
    changed.writeUInt32BE(crc32(changed.subarray(12,29)),29);
    return changed;
  };
  const extra = Buffer.alloc(12);
  extra.write("tEXt",4);
  extra.writeUInt32BE(crc32(extra.subarray(4,8)),8);
  for (const other of [
    change(0,0), change(24,16), change(25,6), change(28,1), b.subarray(0,-1),
    Buffer.concat([b.subarray(0,-12),extra,b.subarray(-12)]), Buffer.concat([b,Buffer.from([0])]),
    png(640,641,()=>[0,0,0]), png(639,640,()=>[0,0,0]),
  ]) {
    for (const pair of [[other,b], [a,other]]) {
      const { value, expected } = fixture(pair[0],pair[1]);
      untouched(value, expected);
    }
  }
});
