// Offline-only regression tests for memory use and exact payload preservation.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { lazyImageUrls, readVerifiedThreadHistory, loadVerifiedThreadIndex, verifiedImages } from "../../plugin/src/adapters/codex/thread-index.ts";
import { codexRequestReader } from "../../plugin/src/adapters/codex/request-reader.ts";
import { line, THREAD, turn } from "./testfixtures.ts";

const meta = (id: string) => line("session_meta", { id });
function file(dir: string, id: string) {
  return join(dir, "rollout-2026-12-17T00-00-00-" + id + ".jsonl");
}
function fixture(t: TestContext) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "cam-offline-"));
  t.after(() => dir.remove());
  return { dir: dir.path, path: file(dir.path, THREAD) };
}
function body(url: string) {
  return { type: "message", role: "user", note: "原图", content: [{ type: "input_image", image_url: url }] };
}
function stream(dir: string, urls: string[]) {
  const reader = codexRequestReader(dir, THREAD, null);
  const wire = Buffer.from(JSON.stringify({ input: urls.map(body), model: "test-only" }));
  for (let k = 0; k < wire.length; k += 16381) reader.write(wire.subarray(k, k + 16381));
  return reader.finish().json;
}

test("large strings, large keys, non-ASCII, quotes, escapes and arrays survive indexing", t => {
  const { dir, path } = fixture(t);
  const long = "A".repeat(80000);
  const payload = { type: "function_call_output", call_id: "abc", output: "转义 \\\\ \" " + long,
    nested: [long, long + "世界", ["\u0000" + long, long + "\\", null, 9, -2, true, false]],
    [long]: "值", _next: "a".repeat(36), _raw: "😸" + long };
  writeFileSync(path, meta(THREAD) + line("response_item", payload));
  assert.deepEqual(readVerifiedThreadHistory(dir, THREAD)[1].payload, payload);
});

test("large malformed JSON is never accepted as an image-free prefix", t => {
  const { dir, path } = fixture(t);
  writeFileSync(path, meta(THREAD) + '{"type":"response_item","payload":{"type":"message","note":"中文","long":"' + "Q".repeat(90000) + '","invalid":"\u0001"}}\n');
  assert.throws(() => readVerifiedThreadHistory(dir, THREAD));
});

test("inline image bytes are verified against the original large row after mutation", t => {
  const { dir, path } = fixture(t);
  const data = "A".repeat(120000);
  const text = meta(THREAD) + turn("t") + line("response_item", body("data:image/jpeg;base64," + data));
  writeFileSync(path, text);
  const index = loadVerifiedThreadIndex(dir, THREAD);
  assert.equal(index.images.length, 1);
  assert.equal(verifiedImages(index).data(index.images[0]), data);
  writeFileSync(path, text.replace(data, "B".repeat(data.length)));
  assert.equal(verifiedImages(index).data(index.images[0]), null);
});

test("the upload reader does not pre-index history when handling a modest inline upload", t => {
  const { dir, path } = fixture(t);
  writeFileSync(path, meta(THREAD) + turn("history-only-sentinel"));
  const url = "data:image/jpeg;base64," + "A".repeat(5 * 1024 ** 2);
  const alloc = t.mock.method(Buffer, "allocUnsafe");
  const parse = JSON.parse;
  let reads = 0;
  try {
    JSON.parse = ((value: string, reviver?: any) => {
      if (value.includes("history-only-sentinel")) reads++;
      return parse(value, reviver);
    }) as typeof JSON.parse;
    const parsed = stream(dir, [url, "data:image/png;base64," + "测试".repeat(3000)]);
    assert.equal(parsed.input[0].content[0].image_url, url);
    assert.ok(parsed.input[1].content[0].image_url.endsWith("测试".repeat(3000)));
    assert.equal(reads, 0);
    // The plain ASCII path now copies chunks straight into one byte buffer
    // instead of materializing a full URL string for Buffer.from().
    const retained = alloc.mock.calls.filter(c => c.arguments[0] === url.length);
    assert.equal(retained.length, 1);
    assert.ok(retained[0].result?.toString("latin1") === url);
  } finally { JSON.parse = parse; }
});

test("long streams use the exact recorded original and reject a later disk substitution", t => {
  const { dir, path } = fixture(t);
  const big = "data:image/jpeg;base64," + "B".repeat(1024 ** 2);
  const url = "data:image/jpeg;base64," + "A".repeat(80000);
  writeFileSync(path, meta(THREAD) + turn("t") + line("response_item", body(url)));
  const result = stream(dir, [...Array(16).fill(big), url]);
  const parse = t.mock.method(JSON, "parse");
  assert.equal(result.input.at(-1).content[0].image_url, url);
  assert.ok(!parse.mock.calls.some(c => String(c.arguments[0]).length > 70000));
  parse.mock.restore();
  rmSync(path);
  assert.throws(() => result.input.at(-1).content[0].image_url);
  assert.equal(result.input[0].content[0].image_url, big);
});

test("lazyImageUrls returns verified readers directly and large non-ASCII text survives without corruption", t => {
  const { dir, path } = fixture(t);
  const url = "data:image/jpeg;base64," + "A".repeat(80000);
  const chinese = "中文测试段落".repeat(15000);
  writeFileSync(path, meta(THREAD) + turn("t") + line("response_item", { ...body(url), detail: chinese }));
  const rows = readVerifiedThreadHistory(dir, THREAD);
  assert.equal(rows[2].payload.detail, chinese);
  const readers = lazyImageUrls(dir, THREAD);
  assert.equal(readers.size, 1);
  const [read] = readers.values();
  assert.equal(read(), url);
  writeFileSync(path, meta(THREAD) + turn("t") + line("response_item", { ...body("data:image/jpeg;base64," + "B".repeat(80000)), detail: chinese }));
  assert.throws(() => read());
});
