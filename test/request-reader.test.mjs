import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexRequestReader, replayItemBytes } from "../plugin/src/adapters/codex/request-reader.ts";
import { loadVerifiedThreadIndex } from "../plugin/src/adapters/codex/thread-index.ts";
import { findImages } from "../plugin/src/adapters/protocols/openai-responses/images.ts";
import { knownImageDigest } from "../plugin/src/core/images.ts";
import { BodyTooLarge } from "../plugin/src/core/engine/request-body.ts";

const thread = randomUUID();
const prefix = "data:image/png;base64,";
const body = Buffer.alloc(160 * 1024, 0xff);
body.writeUInt32BE(0x89504e47, 0);
body.writeUInt32BE(1024, 16);
body.writeUInt32BE(768, 20);
const data = body.toString("base64");
const image = { type: "input_image", image_url: prefix + data };
const message = { id: "m1", role: "user", type: "message", content: [image] };

function read(source, step, track = true, sessions) {
  const reader = codexRequestReader(sessions ?? join(tmpdir(), thread, "sessions"), thread, null, track, !!sessions);
  const bytes = Buffer.from(source);
  for (let i = 0; i < bytes.length; i += step) reader.write(bytes.subarray(i, i + step));
  return { reader, ...reader.finish() };
}

test("a mixed Unicode request preserves the exact URL, digest, replay size and large integers", () => {
  const source = JSON.stringify({ before: "构图🍵", input: [message], after: "画面", seed: JSON.rawJSON("9007199254740997") });
  for (const step of [4093, 16384, 65536, Infinity]) {
    for (const track of [false, true]) {
      const { reader, json, text } = read(source, step, track);
      const part = json.input[0].content[0];
      assert.ok(!text.includes(data));
      assert.equal(reader.historyBytes, 0);
      assert.deepEqual(knownImageDigest(part), {
        contentId: createHash("sha256").update(data).digest("hex"),
        mime: "image/png", base64Chars: data.length, width: 1024, height: 768,
      });
      assert.equal(replayItemBytes(json), Buffer.byteLength(source));
      assert.equal(JSON.stringify(json), source);
      assert.throws(() => reader.check(json.input, 1), BodyTooLarge);
    }
  }
});

test("escaped quotes, Unicode and URL-like tool text survive byte-sized splits", () => {
  const plain = prefix + "a/B+".repeat(1100);
  const source = JSON.stringify({
    note: JSON.stringify({ image_url: plain }),
    content: [
      { type: "output_image", image_url: plain + '"\\🍎\n字' },
      { type: "input_image", image_url: plain + "中🙂" },
      { type: "input_image", image_url: "https://example.invalid/" + "a".repeat(5000) },
    ],
  }).replaceAll("a/B+", "a\\/B\\u002b");
  const expected = JSON.stringify(JSON.parse(source));
  for (const step of [1, 1031, Infinity]) {
    const { json } = read(source, step);
    assert.equal(replayItemBytes(json), Buffer.byteLength(expected));
    assert.equal(JSON.stringify(json), expected);
    assert.equal(knownImageDigest(json.content[2]), undefined);
  }
});

test("raw controls, broken escapes, invalid UTF-8 and malformed structure stay invalid", () => {
  const head = '{"image_url":"' + prefix + "A".repeat(5000);
  const tail = 'BBBB"}';
  for (let c = 0; c < 32; c++) {
    assert.throws(() => read(head + String.fromCharCode(c) + tail, head.length), SyntaxError);
  }
  for (const suffix of ["\\x42", "\\u00qx", '" "extra', '" : "extra']) {
    assert.throws(() => read(head + suffix + tail, head.length + 1), SyntaxError);
  }
  assert.throws(() => read(head, 4096), /incomplete JSON string/);
  const invalid = Buffer.concat([Buffer.from(head), Buffer.from([0xe2, 0x28, 0xa1]), Buffer.from(tail)]);
  assert.throws(() => read(invalid, head.length + 1), { code: "ERR_ENCODING_INVALID_ENCODED_DATA" });
});

test("segmented data URLs preserve mixed scripts, escaped tails and byte-exact image identities",()=>{
  const base = "/A+Q".repeat(68*1024);
  for (const tail of ["", "字", "🍵", '"', "\\", "\u001f", "\\é", "end"]) {
    const url=prefix+base+tail;
    const part={type:"input_image",image_url:url,detail:"high"};
    const json=JSON.stringify({input:[{...message,content:[part,{type:"input_text",text:"下一张"},image]}]});
    for (const step of [4096,8101,32768,65536,250000]) {
      const parsed=read(json,step);
      assert.equal(replayItemBytes(parsed.json),Buffer.byteLength(json));
      assert.equal(JSON.stringify(parsed.json),json);
      assert.equal(knownImageDigest(parsed.json.input[0].content[0]).contentId,
        createHash("sha256").update(base+tail).digest("hex"));
    }
  }
  const start='{"type":"input_image","image_url":"'+prefix+base;
  for (const malformed of ["\u0000","\u000b","\\q","\\u0Z00"]) assert.throws(()=>read(start+malformed+'"}',8192),SyntaxError);
  assert.throws(()=>read(start,8192),/incomplete/);
});

test("history credit still requires a unique, verified omitted occurrence in the same thread", t => {
  const dir = mkdtempSync(join(tmpdir(), "cam-reader-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sessions = join(dir, "sessions");
  mkdirSync(sessions);
  const file = join(sessions, "rollout-2026-01-01T00-00-00-" + thread + ".jsonl");
  const rows = [{ type: "session_meta", payload: { id: thread } }, { type: "response_item", payload: message }];
  const original = rows.map(row => JSON.stringify(row)).join("\n") + "\n";
  writeFileSync(file, original);
  const index = loadVerifiedThreadIndex(sessions, thread);
  index.requestTurn = 1;
  const source = JSON.stringify({ input: [message] });
  const { reader, json } = read(source, 16384, true, sessions);
  assert.equal(reader.historyBytes, data.length);
  assert.equal(JSON.stringify(json), source);
  const check = reader.check(json.input, data.length);
  const refs = findImages(json.input);
  const omitted = [index.images[0]];
  assert.throws(() => check.verify({ ...index, threadId: randomUUID() }, refs, omitted, []), BodyTooLarge);
  assert.throws(() => check.verify(index, refs, omitted, refs), BodyTooLarge);
  check.verify(index, refs, omitted, [], "trial");
  assert.throws(() => check.assertApproved(), BodyTooLarge);
  check.verify(index, refs, omitted, []);
  check.assertApproved();

  const duplicate = read('{"input":[],' + source.slice(1), 4096, true, sessions);
  assert.throws(() => duplicate.reader.check(duplicate.json.input, 1), BodyTooLarge);
  writeFileSync(file, original.replace(data, "z" + data.slice(1)));
  assert.throws(() => JSON.stringify(json));
  assert.throws(() => check.verify(index, refs, omitted, []), BodyTooLarge);
  assert.throws(() => check.assertApproved(), BodyTooLarge);
});
