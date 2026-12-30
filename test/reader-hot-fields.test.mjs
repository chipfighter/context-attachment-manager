import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { codexRequestReader, replayItemBytes } from "../plugin/src/adapters/codex/request-reader.ts";
import { imageDigest, knownImageDigest } from "../plugin/src/core/images.ts";
import { BodyTooLarge } from "../plugin/src/core/engine/request-body.ts";
import { loadVerifiedThreadIndex, parseLine, verifiedImages } from "../plugin/src/adapters/codex/thread-index.ts";
import { findImages } from "../plugin/src/adapters/protocols/openai-responses/images.ts";

const thread = randomUUID();
const prefix = "data:image/png;base64,";
const open = '{"title":"电影🎞️","type":"input_image","image_url":"' + prefix;
const close = '","after":"结束"}';
const body = Buffer.alloc(116 * 1024, 0xee);
body.writeUInt32BE(0x89504e47, 0);
body.writeUInt32BE(1920, 16);
body.writeUInt32BE(1080, 20);
const data = body.toString("base64");

test("large rollout fields keep exact media and ordinary JSON values across buffer alignments", () => {
  const value = { title: "素材", result: data, metadata: {image_url:data}, quote: data+"\\escaped", more:data+"🙂" };
  for (let n=0;n<4;n++) {
    const input = Buffer.from(" ".repeat(n)+JSON.stringify(value)).subarray(n);
    assert.deepEqual(parseLine(input),value);
    const bad=Buffer.from(input);
    bad[bad.indexOf(data)+data.length-1-n]=15;
    assert.throws(()=>parseLine(bad));
  }
  const dir=mkdtempSync(join(tmpdir(),"cam-lazy-"));
  const file=join(dir,"rollout-2026-01-01T00-00-00-"+thread+".jsonl");
  const text=JSON.stringify({type:"session_meta",payload:{id:thread}})+"\n"+
    JSON.stringify({type:"response_item",payload:{type:"message",role:"user",id:"l",
      content:[{type:"input_text",text:"素材"},{type:"input_image",image_url:prefix+data}],metadata:value}})+"\n";
  try {
    writeFileSync(file,text);
    const index=loadVerifiedThreadIndex(dir,thread);
    assert.deepEqual(index.items[0].metadata,value);
    assert.equal(index.images[0].contentId,imageDigest({},data,"image/png").contentId);
    assert.equal(verifiedImages(index).data(index.images[0]),data);
    writeFileSync(file,text.replace(prefix+data,prefix+"Z"+data.slice(1)));
    assert.equal(verifiedImages(index).data(index.images[0]),null);
  } finally { unlinkSync(file);rmdirSync(dir); }
});

function parse(parts, offset, track = true) {
  const reader = codexRequestReader(join(tmpdir(), thread), thread, null, track);
  for (const part of parts) {
    const chunk = Buffer.alloc(offset + Buffer.byteLength(part)).subarray(offset);
    if (typeof part === "string") chunk.write(part);
    else part.copy(chunk);
    reader.write(chunk);
    chunk.fill(0xff); // The transport may reuse every input buffer.
  }
  return { reader, ...reader.finish() };
}

function check(parts, offset, track) {
  const expected = JSON.parse(Buffer.concat(parts.map(part => Buffer.from(part))).toString());
  const { reader, text, json } = parse(parts, offset, track);
  assert.deepEqual(json, expected);
  assert.equal(replayItemBytes(json), Buffer.byteLength(JSON.stringify(expected)));
  assert.deepEqual(knownImageDigest(json), imageDigest({}, expected.image_url.slice(prefix.length), "image/png"));
  assert.ok(!text.includes(data.slice(512, 1024)));
  assert.equal(reader.historyBytes, 0);
  if (track) reader.check([], 0);
  assert.throws(() => reader.check([], 1), BodyTooLarge);
}

test("unaligned interior buffers preserve image bytes, dimensions and replay accounting", () => {
  for (let offset = 0; offset < 4; offset++) {
    for (const length of [4095, 4096, 4097, 4098, 4099, 65537]) {
      const cut = 3 + length;
      check([open + data.slice(0, 3), data.slice(3, cut), data.slice(cut), close], offset, offset !== 0);
    }
  }
});

test("escaped, Unicode and short interruptions of a long image preserve the decoded spelling", () => {
  const emoji = Buffer.from("🎨");
  for (const middle of [["\\", "/"], ["\\u00", "2b"], ['\\"'], ["\\\\", ":"], [""],
    ["\u007f"], ["中"], [emoji.subarray(0, 1), emoji.subarray(1)]]) {
    check([open, data.slice(0, 12288), ...middle, data.slice(12288), close], 3, true);
  }
});

test("raw control, quote, escape and high bytes cannot hide in any alignment or tail", () => {
  for (let offset = 0; offset < 4; offset++) {
    for (let code = 0; code <= 255; code++) {
      if (code >= 32 && code < 128 && code !== 34 && code !== 92) continue;
      const chunk = Buffer.alloc(4103, 0x41);
      chunk[[0, 1, 2, 3, 2048, 4099, 4100, 4101, 4102][code % 9]] = code;
      const error = code === 34 ? /incomplete JSON string/ :
        code >= 128 ? { code: "ERR_ENCODING_INVALID_ENCODED_DATA" } : SyntaxError;
      assert.throws(() => parse([open, chunk, close], offset), error, 'byte ' + code);
    }
  }
});

test("an ASCII interior cannot splice together two halves of an invalid UTF-8 sequence", () => {
  const emoji = Buffer.from("🎨");
  for (let split = 1; split < emoji.length; split++) {
    assert.throws(() => parse([open, emoji.subarray(0, split), "", data, emoji.subarray(split), close], 1),
      { code: "ERR_ENCODING_INVALID_ENCODED_DATA" });
  }
});

test("credit and later reads depend on the entire original, including bytes past the image header", t => {
  const dir = mkdtempSync(join(tmpdir(), "reader-hot-"));
  const file = join(dir, "rollout-2026-01-01T00-00-00-" + thread + ".jsonl");
  const changed = data.slice(0, -8) + "A" + data.slice(-7);
  assert.notEqual(data, changed);
  const message = { id: "one", type: "message", role: "user", content: [
    { type: "input_image", image_url: prefix + data },
  ] };
  const archive = [{ type: "session_meta", payload: { id: thread } }, { type: "response_item", payload: message }]
    .map(row => JSON.stringify(row)).join("\n") + "\n";
  writeFileSync(file, archive);
  t.after(() => { unlinkSync(file); rmdirSync(dir); });
  const index = loadVerifiedThreadIndex(dir, thread);
  index.requestTurn = 1;
  const input = [{ ...message, content: [...message.content, { type: "input_image", image_url: prefix + changed }] }];
  const source = JSON.stringify({ input });
  const reader = codexRequestReader(dir, thread, null, true, true);
  for (const part of source.split(/(?=data:image)/)) reader.write(Buffer.from(part));
  const { json } = reader.finish();
  assert.equal(reader.historyBytes, data.length);
  assert.equal(JSON.stringify(json), source);
  const refs = findImages(json.input);
  assert.notEqual(refs[0].contentId, refs[1].contentId);
  const check = reader.check(json.input, data.length);
  const omitted = [index.images[0]];
  check.verify(index, refs, omitted, []);
  check.assertApproved();
  writeFileSync(file, archive.replace(data, changed));
  assert.throws(() => check.verify(index, refs, omitted, []), BodyTooLarge);
  assert.throws(() => check.assertApproved(), BodyTooLarge);
  assert.throws(() => json.input[0].content[0].image_url);
  assert.equal(json.input[0].content[1].image_url, prefix + changed);
});
