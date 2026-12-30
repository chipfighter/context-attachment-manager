import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { gzipSync, brotliCompressSync, constants, zstdCompressSync } from "node:zlib";
import { BodyTooLarge, readManagedBody } from "../plugin/src/core/engine/request-body.ts";

const MiB = 1024 ** 2;
const codecs = {
  identity: bytes => bytes,
  gzip: gzipSync,
  br: bytes => brotliCompressSync(bytes, {params:{[constants.BROTLI_PARAM_QUALITY]:2}}),
  zstd: zstdCompressSync,
};

// Incompressible enough to exercise pending wire fragments on both sides of the
// reader threshold. Do not load a real conversation or image.
function makeBody(n) {
  const bytes = Buffer.alloc(n);
  let x = 19;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    bytes[i] = x & 255;
  }
  return Buffer.from(JSON.stringify({input:[{type:"input_image", image_url:"data:image/png;base64," + bytes.toString("base64")}], text:"树枝🍂"}));
}
function* fragments(data, widths) {
  let i = 0;
  for (let pos = 0; pos < data.length;) {
    const end = pos + widths[i++ % widths.length];
    yield data.subarray(pos,end);
    pos = end;
  }
}
const digest = data => createHash("sha256").update(data).digest("hex");

function collector(historyBytes = 0) {
  const h = createHash("sha256");
  return { historyBytes, write: chunk => h.update(chunk), finish: () => ({text:"",json:{digest:h.digest("hex")}}) };
}

for (const [encoding, encode] of Object.entries(codecs)) {
  test(encoding + " keeps short requests and ordered wire byte counts", async () => {
    const body = makeBody(178003);
    const wire = encode(body);
    const timing = {inflateMs:0,parseMs:0};
    let count = 0;
    const req = Readable.from(fragments(wire,[11,15,1024,2035]));
    const result = await readManagedBody(req,encoding,MiB,n => {
      assert(n > count && n <= wire.length);
      count = n;
    },()=>assert.fail("unnecessary streaming"),0,timing);
    assert.equal(count,wire.length);
    assert.equal(result.streamed,false);
    assert.deepEqual(result.original,wire);
    assert.deepEqual(result.decoded,body);
    assert.deepEqual(result.parsed.json,JSON.parse(body));
    assert.ok(Number.isFinite(timing.parseMs) && timing.parseMs >= 0);
    assert.equal(timing.inflateMs === 0, encoding === "identity");
  });
}

test("zstd preserves streamed bytes across batch boundaries and flushes the last fragment", async () => {
  const body = makeBody(4 * MiB);
  const wire = zstdCompressSync(body);
  for (const widths of [[4096],[31,7211,4096,131072,2049],[128*1024+1],[65535,65536,1]]) {
    const result = await readManagedBody(Readable.from(fragments(wire,widths)), "zstd", body.length, () => {}, collector);
    assert.equal(result.streamed,true);
    assert.equal(result.decodedBytes,body.length);
    assert.equal(result.parsed.json.digest,digest(body));
    assert.equal(result.historyRequired,undefined);
  }
});

test("zstd rejects decoded overrun and never falls back to an unverified large original", async () => {
  const body = makeBody(4 * MiB);
  const wire = zstdCompressSync(body);
  const read = (limit, build, extra) => readManagedBody(Readable.from(fragments(wire,[16381])), "zstd", limit, () => {}, build, extra);
  await assert.rejects(read(body.length-1,collector,0), BodyTooLarge);
  await assert.rejects(read(body.length-1,collector,MiB), BodyTooLarge);
  const extended = await read(body.length-1,()=>collector(1),MiB);
  assert.equal(extended.historyRequired,1);
  assert.equal(extended.parsed.json.digest,digest(body));
  const failure = new Error("reader rejected input");
  await assert.rejects(read(8*MiB,()=>({write(){throw failure;},finish(){assert.fail();}})), err=>err===failure);
});

test("zstd validates an extended allowance against exactly the original limit", async () => {
  const body = makeBody(380000);
  const limit = body.length-18000;
  const wire = zstdCompressSync(body);
  let calls = 0;
  const read = allowance => readManagedBody(Readable.from(fragments(wire,[5000,323])), "zstd", limit, () => {}, undefined,
    {limit:18000,available(prefix){calls++;assert.deepEqual(prefix,body.subarray(0,limit));return allowance;}});
  const got = await read(18000);
  assert.equal(got.historyRequired,18000);
  assert.deepEqual(got.decoded,body);
  await assert.rejects(read(17999),BodyTooLarge);
  assert.equal(calls,2);
});

test("a source abort during coalescing cannot publish a prefix, and subsequent uploads still work", async () => {
  const wire = zstdCompressSync(makeBody(300000));
  function* cancelled() {
    yield wire.subarray(0,128*1024);
    yield wire.subarray(128*1024,129*1024);
    throw new Error("source cancelled");
  }
  await assert.rejects(readManagedBody(Readable.from(cancelled()),"zstd",MiB,()=>{}), /source cancelled/);
  await Promise.all(Array.from({length:6}, async () => {
    const got = await readManagedBody(Readable.from([wire]),"zstd",MiB,()=>{});
    assert.equal(got.parsed.json.text,"树枝🍂");
  }));
});

test("small invalid frames preserve only the bounded original for legacy handling", async () => {
  const bad = Buffer.alloc(190000,0xff);
  const got = await readManagedBody(Readable.from(fragments(bad,[10000])), "zstd", MiB,()=>{},collector);
  assert.deepEqual(got.original,bad);
  assert.equal(got.parsed,null);
  await assert.rejects(readManagedBody(Readable.from([bad]),"zstd",1000,()=>{},collector),BodyTooLarge);
});
