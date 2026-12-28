import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { imageFor, loadPanelState } from "../../plugin/src/adapters/codex/panel.ts";
import { imageRevision, imageUrl } from "../../plugin/src/panel/panel-state.ts";
import { decodePng } from "../../plugin/src/core/png.ts";
import { cacheMemory, clearCaches } from "../../plugin/src/core/memory.ts";
import { jpegThumbnail, pngThumbnail } from "../../plugin/src/core/thumbnail.ts";
import { line, sampleSessions, startThread, THREAD, turn } from "./testfixtures.ts";

// Synthetic 64x32 JPEGs. Red and blue halves (4:2:0), then a horizontal
// grayscale ramp with restart markers every four blocks.
const halves = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAQDAwMDAgQDAwMEBAQFBgoGBgUFBgwICQcKDgwPDg4MDQ0PERYTDxAVEQ0NExoTFRcYGRkZDxIbHRsYHRYYGRj/2wBDAQQEBAYFBgsGBgsYEA0QGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBj/wAARCAAgAEADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFwEBAQEBAAAAAAAAAAAAAAAAAAkHCP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AIuAyl38AAkICqia4ACvAJVqUAAJCAqomuAA/9k=";
const ramp = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAQDAwMDAgQDAwMEBAQFBgoGBgUFBgwICQcKDgwPDg4MDQ0PERYTDxAVEQ0NExoTFRcYGRkZDxIbHRsYHRYYGRj/wAALCAAgAEABAREA/8QAFgABAQEAAAAAAAAAAAAAAAAABwUI/8QAFhAAAwAAAAAAAAAAAAAAAAAAAAVC/90ABAAE/9oACAEBAAA/AMNp5EBPIgJ5EBPJ/9C4nkQE8iAnkQE8n//Rw2nkQE8iAnkQE8n/0rieRATyICeRATyf/9PDaeRATyICeRATyf/UuJ5EBPIgJ5EBPJ//1cNp5EBPIgJ5EBPJ/9a4nkQE8iAnkQE8n//Z";
const original = (data: string) => "data:image/jpeg;base64," + data;
const image = { mime: "image/jpeg", width: 64, height: 32 };

test("JPEG grid thumbnails preserve color and aspect, and previews still use the original", () => {
  const options = sampleSessions(turn("t3") + line("response_item", {
    type: "message", id: "msg_3", role: "user",
    content: [{ type: "input_image", image_url: original(halves) }],
  }));
  const state = loadPanelState(THREAD, options);
  const thumb = imageFor(THREAD, "IMG-004", 24, options);
  assert.equal(thumb.threadId, THREAD);
  assert.equal(thumb.revision, state.images[3].revision);
  assert.ok(thumb.dataUrl?.startsWith("data:image/png;base64,"));
  assert.ok(thumb.dataUrl!.length < halves.length);
  const { width, height, pixels } = decodePng(Buffer.from(thumb.dataUrl!.split(",")[1], "base64"));
  assert.deepEqual([width, height], [24, 12]);
  assert.ok(pixels[0] >= 250 && pixels[1] <= 4 && pixels[2] <= 4);
  assert.ok(pixels.at(-4)! <= 4 && pixels.at(-3)! <= 4 && pixels.at(-2)! >= 250);
  assert.equal(imageFor(THREAD, thumb.id, 800, options).dataUrl, original(halves));
  assert.equal(imageUrl({ ...image, width: 2048 }, halves, 800), original(halves));
  assert.equal(imageUrl(image, halves, 64), original(halves));
  assert.equal(imageUrl(image, null, 24), null);
});

test("JPEG restart markers reset predictors, and low frequencies retain detail inside each block", () => {
  const { pixels } = decodePng(Buffer.from(jpegThumbnail(ramp, 16)!.split(",")[1], "base64"));
  for (let y = 0; y < 8; y++) for (let x = 0; x < 16; x++) {
    const p = 4 * (16 * y + x);
    assert.ok(Math.abs(pixels[p] - (16 * x + 6)) < 4);
    assert.deepEqual([...pixels.subarray(p + 1, p + 4)], [pixels[p], pixels[p], 255]);
  }
});

test("a single RGB ICC segment survives in the PNG, split or inconsistent profiles fall back", () => {
  const raw = Buffer.from(halves, "base64");
  const profile = Buffer.alloc(456);
  profile.writeUInt32BE(profile.length);
  profile.write("RGB ", 16);
  profile.write("acsp", 36);
  profile.writeUInt32BE(1, 128);
  profile.write("desc", 132);
  profile.writeUInt32BE(144, 136);
  profile.writeUInt32BE(12, 140);
  profile.write("text", 144);
  const header = Buffer.from("\xff\xe2\x01\xd8ICC_PROFILE\x00\x01\x01", "latin1");
  const sample = () => Buffer.concat([raw.subarray(0, 20), header, profile, raw.subarray(20)]).toString("base64");
  const png = Buffer.from(jpegThumbnail(sample(), 24)!.split(",")[1], "base64");
  assert.equal(png.toString("latin1", 37, 46), "iCCPICC\x00\x00");
  assert.deepEqual(inflateSync(png.subarray(46, 41 + png.readUInt32BE(33))), profile);
  header[17] = 2;
  assert.equal(jpegThumbnail(sample(), 24), null);
  header[17] = 1;
  profile.writeUInt32BE(456, 136);
  assert.equal(jpegThumbnail(sample(), 24), null);
});

test("JPEGs with unsupported metadata, invalid codes, oversized or truncated data reach the browser intact", () => {
  const raw = Buffer.from(halves, "base64");
  const frame = raw.indexOf(Buffer.from([255, 192]));
  const huffman = raw.indexOf(Buffer.from([255, 196]));
  const replace = (at: number, ...values: number[]) => {
    const edited = Buffer.from(raw);
    edited.set(values, at);
    return edited.toString("base64");
  };
  for (const data of [replace(3, 225), replace(frame + 1, 194), replace(frame + 5, 255, 255, 255, 255),
    replace(frame + 11, 0), replace(huffman + 5, 255), replace(raw.length - 3, 255), halves.slice(0, -8)]) {
    assert.equal(imageUrl(image, data, 16), original(data));
  }
  for (const side of [0, -1, 0.5, NaN, 321]) assert.equal(jpegThumbnail(halves, side), null);
  assert.equal(jpegThumbnail(halves + "A".repeat(12 * 1024 ** 2), 16), null);
});

test("thumbnail cache keys include the format, contents and size, and revisions are thread-specific", () => {
  clearCaches();
  const one = jpegThumbnail(halves, 16);
  assert.ok(one);
  assert.equal(jpegThumbnail(halves, 16), one);
  assert.equal(cacheMemory().entries, 1);
  assert.notEqual(jpegThumbnail(halves, 24), one);
  assert.notEqual(jpegThumbnail(ramp, 16), one);
  assert.equal(pngThumbnail(halves, 16), null);
  assert.equal(cacheMemory().entries, 4);
  const digest = { mime: image.mime, contentId: "same" };
  const revision = imageRevision(THREAD, digest);
  assert.notEqual(revision, imageRevision("other", digest));
  assert.notEqual(revision, imageRevision(THREAD, { ...digest, contentId: "diff" }));
});

test("grid reads follow new, replaced and appended histories even with an identical thread and image id", () => {
  const thread = "01a0d301-0000-7000-8000-00000000fbcd";
  const row = (value: string, id: string) => line("response_item", {
    type: "message", role: "user", id, content: [{ type: "input_image", image_url: original(value) }],
  });
  // Long comments exercise deferred source reads. Both rows have equal size.
  const padded = (data: string) => {
    const raw = Buffer.from(data, "base64");
    const comment = Buffer.alloc(5000 - raw.length);
    comment.writeUInt16BE(0xfffe);
    comment.writeUInt16BE(comment.length - 2, 2);
    return Buffer.concat([raw.subarray(0, 2), comment, raw.subarray(2)]).toString("base64");
  };
  const a = sampleSessions(), b = sampleSessions();
  const path = startThread(a.sessionsDir, thread, {}, 0, turn("t1") + row(padded(halves), "m1"));
  startThread(b.sessionsDir, thread, {}, 0, turn("t1") + row(padded(ramp), "m1"));
  const first = imageFor(thread, "IMG-001", 16, a);
  assert.equal(imageFor(thread, "IMG-001", 16, a).revision, first.revision);
  const second = imageFor(thread, "IMG-001", 16, b);
  assert.notEqual(second.revision, first.revision);
  assert.notEqual(second.dataUrl, first.dataUrl);
  assert.equal(imageFor(thread, "IMG-001", 16, a).revision, first.revision);
  writeFileSync(path, readFileSync(path, "utf8").replace(padded(halves), padded(ramp)));
  const replaced = imageFor(thread, "IMG-001", 16, a);
  // When the OS reports an unchanged file stamp, the deferred getter still
  // checks the original digest. A miss is preferable to stale thumbnail bytes.
  assert.ok(replaced.dataUrl === null || replaced.dataUrl === second.dataUrl);
  appendFileSync(path, row(halves, "m2"));
  assert.equal(imageFor(thread, "IMG-002", 64, a).dataUrl, original(halves));
});
