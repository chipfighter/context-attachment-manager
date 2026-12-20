import assert from "node:assert/strict";
import { crc32, deflateSync } from "node:zlib";
import test from "node:test";
import { decodePng } from "../../plugin/src/core/png.ts";
import { png, rgbaPng } from "../src/testkit.ts";
import { generatedPreview, previewPng } from "./issue33-generated-preview.ts";
import { edgeFixture, visionFixture } from "./issue33-vision-fixture.ts";

const header = "data:image/png;base64,";
const url = (b: Buffer) => header + b.toString("base64");
const pixel = (x: number,y: number): [number,number,number] => [x,y,200];
const sample = png(128,128,pixel);
function chunk(name: string, data: Buffer) {
  const out = Buffer.alloc(12+data.length);
  out.writeUInt32BE(data.length);
  out.write(name,4);
  data.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4);
  return out;
}

test("all six edge trials and earlier charts have the exact independently drawn preview on the wire", async () => {
  for (const layout of [43,68,101,126,166,225,0]) {
    const bytes = layout ? edgeFixture(layout,layout).png : visionFixture(73).png;
    const { pixels,width,height } = decodePng(bytes);
    const rgb = (x: number,y: number): [number,number,number] => {
      const i = (y*width+x)*4;
      return [pixels[i],pixels[i+1],pixels[i+2]];
    };
    const expected = bytes[25] === 6
      ? rgbaPng(width,height+1,(x,y) => y===height ? [0,0,0,0] : [...rgb(x,y),pixels[(y*width+x)*4+3]])
      : png(width,height+1,(x,y) => y===height ? [255,255,255] : rgb(x,y));
    assert.equal(await previewPng(url(bytes)) === url(expected),true);
  }
});

test("multiple IDAT chunks and all scanline filters preserve the original pixel rectangle", async () => {
  const raw = Buffer.alloc(128*385,27);
  for (let i=0; i<128; i++) raw[i*385] = i%5;
  const packed = deflateSync(raw);
  const bytes = Buffer.concat([sample.subarray(0,33),chunk("IDAT",packed.subarray(0,7)),
    chunk("IDAT",packed.subarray(7)),sample.subarray(-12)]);
  const out = await previewPng(url(bytes));
  assert(out);
  const after = decodePng(Buffer.from(out.slice(header.length),"base64"));
  assert(after.pixels.subarray(0,-128*4).equals(decodePng(bytes).pixels));
  assert.equal(after.height,129);
});

test("malformed or out-of-scope images decline without rebuilding the request", async () => {
  const altered = Buffer.from(sample);
  altered[47] ^= 1;
  const ancillary = (name: string) => Buffer.concat([sample.subarray(0,33),chunk(name,Buffer.alloc(8)),sample.subarray(33)]);
  const raw = (data: Buffer) => Buffer.concat([sample.subarray(0,33),chunk("IDAT",data),sample.subarray(-12)]);
  const invalid = Buffer.alloc(128*385); invalid[0]=5;
  for (const bytes of [sample.subarray(0,-1),Buffer.concat([sample,Buffer.alloc(8)]),altered,ancillary("acTL"),
    ancillary("iCCP"),ancillary("tRNS"),png(127,128,pixel),png(2049,128,pixel),
    raw(deflateSync(invalid)),raw(deflateSync(Buffer.alloc(128*385+1))),
    raw(Buffer.concat([deflateSync(Buffer.alloc(128*385)),Buffer.alloc(2)]))]) {
    assert.equal(await previewPng(url(bytes)),null);
  }
  assert.equal(await previewPng(url(sample)+" "),null);
  assert.equal(await previewPng(url(sample).replace("png","jpeg")),null);
});

test("a later ineligible collision leaves every preceding part, label and caller unchanged", async () => {
  const parts = [0,1,2,3].map(v => ({ type: "input_image", image_url: url(png(128,128,()=>[v,0,0])) }));
  const item = { type: "function_call_output", output: parts };
  const body = {input:[item]}, before = JSON.stringify(body);
  assert.equal(await generatedPreview(body,new WeakSet([parts[1]])),false);
  assert.equal(JSON.stringify(body),before);
  assert.equal(await generatedPreview(body,new WeakSet(parts)),true);
  assert.equal(JSON.stringify({input:[item]}),before);
  assert.deepEqual(body.input[0].output.map(p=>decodePng(Buffer.from(p.image_url.slice(header.length),"base64")).height),[128,129,128,129]);
});
