// Exercise the scanner independently of HTTP packet boundaries.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { rewriteAntigravityStream, rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { antigravityRequestReader } from "../../plugin/src/adapters/protocols/gemini/request-reader.ts";
import { BodyTooLarge } from "../../plugin/src/core/engine/request-body.ts";
import { imageDigest } from "../../plugin/src/core/images.ts";

function parse(input: Buffer, step = 8191) {
  const reader = antigravityRequestReader();
  for (let i = 0; i < input.length; i += step) reader.write(input.subarray(i, i + step));
  return { reader, parsed: reader.finish() };
}

test("Antigravity scanner handles split UTF-8, keys, quotes, escapes and base64 padding", () => {
  const data = Buffer.alloc(50_002, 255).toString("base64");
  const mimeType = "image/png";
  const example = JSON.stringify({ inlineData: { data: "keep me" } });
  const expected = {
    text: '🐧 "inlineData" \\ ' + example,
    contents: [{ parts: [
      { inlineData: { mimeType, data, extra: { data: "plain" } } },
      { functionResponse: { parts: [{ inlineData: { data, mimeType } }] } },
    ] }],
    other: { data: "x".repeat(70_000) }, id: "9007199254740993",
  };
  const wire = JSON.stringify(expected, null, 2).replace('"inlineData": {', '"inline\\u0044ata": {')
    .replace('"data": "////', '"d\\u0061ta": "\\/\\u002f//');
  for (const step of [1, 8191, 65536]) {
    const { reader, parsed } = parse(Buffer.from(wire), step);
    assert.equal(reader.payloads.size, 1);
    assert.ok(!parsed.text.includes(data));
    for (const part of [parsed.json.contents[0].parts[0], parsed.json.contents[0].parts[1].functionResponse.parts[0]]) {
      assert.deepEqual(imageDigest(part, "", mimeType), imageDigest({}, data, mimeType));
    }
    for (const text of [parsed.text, JSON.stringify(parsed.json)]) {
      const out = reader.materialize(text, 1_000_000);
      assert.ok(isDeepStrictEqual(JSON.parse(out.toString()), expected));
      assert.throws(() => reader.materialize(text, out.length - 1), BodyTooLarge);
      assert.ok(reader.materialize(text, out.length).equals(out));
    }
  }
});

test("Antigravity streamed and buffered rewrites agree across escaped rereads and chunk boundaries", () => {
  const name = "read_file";
  const read = (data: string) => [
    { role: "model", parts: [{ functionCall: { name, args: { Path: "/fixture/tone.mp3" } } }] },
    { role: "user", parts: [{ functionResponse: { name, response: { output: "Read" },
      parts: [{ inlineData: { mimeType: "audio/mpeg", data } }] } }] },
  ];
  for (const length of [40_000, 65_536, 65_540, 131_072]) {
    const data = "/".repeat(length - 4) + "AB==";
    const contents = [{ role: "user", parts: [{ text: "Review" }] }, ...read(data),
      { role: "model", parts: [{ text: "Done" }] }, { role: "user", parts: [{ text: "Check" }] }, ...read(data)];
    const text = JSON.stringify({ contents, tools: [{ functionDeclarations: [{ name }] }] });
    const wire = Buffer.from(text.replace(data, data.replaceAll("/", "\\u002F")));
    const reference = rewritePlatformRequest("antigravity", "/v1internal:streamGenerateContent", wire, undefined, null, tmpdir(), "en");
    assert.equal(reference.report.omittedMedia, 1);
    const { reader, parsed } = parse(wire, 16381);
    const result = rewriteAntigravityStream(reader, parsed, null, tmpdir(), "en", 1_000_000);
    assert.ok(result.raw.equals(reference.body));
  }
});

test("Antigravity never repairs corrupt data or forwards unsafe numbers from a streamed request", () => {
  const prefix = '{"contents":[{"parts":[{"inlineData":{"data":"' + "A".repeat(70_000);
  const end = '}]}]}';
  for (const suffix of ['\\u0021"}', '!!"}', 'AA=A"}', '-_AA"}', '\\nAAA"}', '"},"id":9007199254740993', '"},"id":1e999', 'AA']) {
    assert.throws(() => parse(Buffer.from(prefix + suffix + end)));
  }
  assert.throws(() => parse(Buffer.concat([Buffer.from(prefix), Buffer.from([0xff]), Buffer.from('"}' + end)])));
  assert.throws(() => parse(Buffer.from(prefix + '","d\\u0061ta":"AAAA"}' + end)), /ambiguous/);
});
