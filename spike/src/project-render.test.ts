import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempDisposableSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { inspectWav } from "../../plugin/src/core/media/wav.ts";
import { decodePng } from "../../plugin/src/core/png.ts";
import { render, RenderError } from "../../plugin/src/core/project/render.ts";
import type { Rendered } from "../../plugin/src/core/project/types.ts";
import { verifySync, videoEdges } from "../transport/media-video-fixture.ts";
import { labelsIn, pdfFile } from "./pdf-fixtures.ts";
import { workflow } from "./project-workflow-fixtures.ts";
import { png } from "./testkit.ts";

const skip = process.env.CAM_TEST_VIDEO !== "1";
const fixture = () => mkdtempDisposableSync(join(tmpdir(), "cam-project-render-"));
const read = (result: Rendered, index = 0) => {
  const part = result.parts.at(index);
  assert(part && part.type !== "text");
  return Buffer.from(part.data, "base64");
};
const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-nostdin", ...args],
  { windowsHide: true, timeout: 15000 });

test("snapshot bytes stay original, invalid formats and paths stay private", async () => {
  using dir = fixture();
  const path = join(dir.path, "private-id.blob");
  await assert.rejects(render(path, "image/png", {}), (e: unknown) =>
    e instanceof RenderError && !e.message.includes("private-id") && !e.message.includes(dir.path));
  for (const [mime, input] of [
    ["image/png", png(8, 8, (x, y) => [x, y, 7])],
    ["image/gif", Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64")],
  ] as const) {
    writeFileSync(path, input);
    const result = await render(path, mime, {});
    assert.deepEqual(read(result), input);
    assert.deepEqual(result.parts.map(p => p.type), ["image"]);
    assert(!JSON.stringify(result).includes("private-id"));
    await assert.rejects(render(path, "image/jpeg", {}), RenderError);
    await assert.rejects(render(path, mime, { page: 1 }), /Invalid/);
    assert.deepEqual(readFileSync(path), input);
  }
  truncateSync(path, 64 * 1024 ** 2 + 1);
  await assert.rejects(render(path, "image/png", {}), /limit/);
});

test("verified handles remain caller-owned and reject a different snapshot of equal length", async () => {
  using dir = fixture();
  const a = join(dir.path, "a"), b = join(dir.path, "b");
  writeFileSync(a, "one");
  writeFileSync(b, "two");
  await using file = await open(a, "r");
  await assert.rejects(render(b, "text/plain", {}, file), RenderError);
  assert.deepEqual((await render(a, "text/plain", {}, file)).parts, [{ type: "text", text: "one" }]);
  assert.equal(await file.readFile("utf8"), "one");
});

test("JPEG and WebP originals survive extensionless snapshots", { skip }, async () => {
  using dir = fixture();
  const path = join(dir.path, "image.blob");
  for (const [mime, encoder] of [["image/jpeg", "mjpeg"], ["image/webp", "libwebp"]]) {
    const input = ff("-f", "lavfi", "-i", "testsrc2=s=32x32", "-frames:v", "1", "-c:v", encoder, "-f", "image2pipe", "pipe:1");
    writeFileSync(path, input);
    assert.deepEqual(read(await render(path, mime, {})), input);
  }
});

test("logs preserve only the requested lines across UTF-8, CRLF and read boundaries", async () => {
  using dir = fixture();
  const path = join(dir.path, "log.blob");
  const prefix = "x".repeat(65534) + "\n";
  writeFileSync(path, prefix + "内容\r\n\nend");
  const clip = await render(path, "text/plain", { firstLine: 2, lastLine: 3 });
  assert.deepEqual(clip.parts, [{ type: "text", text: "内容\r\n\n" }]);
  assert.equal(clip.next, undefined);
  assert.deepEqual((await render(path, "text/plain", { firstLine: 4 })).parts, [{ type: "text", text: "end" }]);
  await assert.rejects(render(path, "text/plain", { firstLine: 5 }), /range/);
  await assert.rejects(render(path, "text/plain", { lastLine: 201 }), /Invalid/);
  writeFileSync(path, "a\n".repeat(200) + "private");
  const page = await render(path, "text/plain", {});
  assert.deepEqual(page.next, { firstLine: 201 });
  assert(!JSON.stringify(page).includes("private"));
  writeFileSync(path, "b".repeat(128 * 1024 + 1));
  await assert.rejects(render(path, "text/plain", {}), /limit/);
});

test("derived PDF contains just one selected page, never a whole-file fallback", async () => {
  using dir = fixture();
  const path = join(dir.path, "book.blob");
  writeFileSync(path, pdfFile({ packed: true, link: [2, 3] }));
  const page = await render(path, "application/pdf", { page: 2, format: "pdf" });
  assert.match(page.summary, /page 2/);
  assert.equal(page.parts[0].type, "document");
  assert.deepEqual(labelsIn(read(page)), ["PAGE-2"]);
  await assert.rejects(render(path, "application/pdf", { page: 4, format: "pdf" }), RenderError);
  writeFileSync(path, pdfFile({ encrypt: true }));
  await assert.rejects(render(path, "application/pdf", { page: 1, format: "pdf" }), RenderError);
});

test("pdftoppm renders just the requested page and rejects page overflow",
  { skip: process.env.CAM_TEST_PDF !== "1" }, async () => {
  using dir = fixture();
  const path = join(dir.path, "book.blob");
  writeFileSync(path, pdfFile({ scanned: [2] }));
  const page = await render(path, "application/pdf", { page: 2 });
  assert.match(page.summary, /page 2/);
  assert.equal(page.parts.length, 1);
  assert.equal(page.parts[0].type, "image");
  // Poppler rounds up fractional point conversions in some builds.
  const { width, pixels } = decodePng(read(page));
  assert(Math.abs(width - 1536) <= 1);
  assert(pixels[0] < 20 && pixels[(width - 1) * 4] > 235);
  assert(!read(page).equals(read(await render(path, "application/pdf", {}))));
  await assert.rejects(render(path, "application/pdf", { page: 4 }), RenderError);
});

test("WAV ranges are inward-rounded, sample exact, and never include adjacent samples", async () => {
  using dir = fixture();
  const path = join(dir.path, "audio.blob"), pcm = Buffer.alloc(20 * 8000 * 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = i % 251;
  const head = Buffer.from("524946460000000057415645666d74201000000001000100401f0000803e0000020010006461746100000000", "hex");
  head.writeUInt32LE(36 + pcm.length, 4);
  head.writeUInt32LE(pcm.length, 40);
  writeFileSync(path, Buffer.concat([head, pcm]));
  const page = await render(path, "audio/wav", {});
  assert.deepEqual(page.next, { start: 15 });
  assert.deepEqual((await render(path, "audio/wav", { start: 1.007 })).next, { start: 16.007 });
  assert.deepEqual(read(page).subarray(44), pcm.subarray(0, 15 * 16000));
  assert.deepEqual(read(await render(path, "audio/wav", page.next!)).subarray(44), pcm.subarray(15 * 16000));
  const clip = await render(path, "audio/wav", { start: .00001, end: 1.00011 });
  assert.match(clip.summary, /\[0.000125, 1\)/);
  assert.deepEqual(read(clip).subarray(44), pcm.subarray(2, 16000));
  for (const input of [{ start: -1 }, { start: NaN }, { start: 20 }, { end: 16 }, { start: 8, end: 21 },
    { start: 1, end: 1.00001 }, { format: "original" as const }, { sound: false }])
    await assert.rejects(render(path, "audio/wav", input), RenderError);
});

test("MP3 ranges match a full VBR decode after removing encoder delay", { skip }, async () => {
  using dir = fixture();
  const path = join(dir.path, "recording.blob");
  ff("-f", "lavfi", "-i", "sine=sample_rate=24000:duration=4", "-q:a", "3", "-f", "mp3", path);
  const reference = ff("-i", path, "-f", "s16le", "pipe:1");
  const audio = await render(path, "audio/mpeg", { start: 1.125, end: 3.5 });
  assert.deepEqual(read(audio).subarray(44), reference.subarray(1.125 * 48000, 3.5 * 48000));
});

test("MP4 uses actual VFR stamps, synchronized source audio and explicit silent/track choices", { skip }, async () => {
  using dir = fixture();
  const path = join(dir.path, "video.blob"), { vfr, silent, multi } = videoEdges();
  writeFileSync(path, vfr);
  const clip = await render(path, "video/mp4", { start: .4, end: 1.1, frames: 7 });
  const times = [.4, .5, .6, .8, .9, 1];
  assert(clip.summary.includes(times.join(", ")));
  assert.equal(clip.parts.length, times.length + 1);
  verifySync(times.map((time, i) => ({ time, data: read(clip, i) })), read(clip, -1), { flash: .9, knock: .5 });
  await assert.rejects(render(path, "video/mp4", { start: .2, end: .4 }), /range/);
  await assert.rejects(render(path, "video/mp4", { frames: 9 }), /Invalid/);
  vfr.writeUInt32BE(0, vfr.indexOf("url ") + 4);
  writeFileSync(path, vfr);
  await assert.rejects(render(path, "video/mp4", {}), RenderError);
  writeFileSync(path, silent);
  assert.match((await render(path, "video/mp4", {})).summary, /No audio track/);
  await assert.rejects(render(path, "video/mp4", { sound: true }), /No audio/);
  writeFileSync(path, multi);
  await assert.rejects(render(path, "video/mp4", {}), /Select.*indices: 1, 2/);
  const pictures = await render(path, "video/mp4", { sound: false, frames: 2 });
  assert.match(pictures.summary, /No audio supplied/);
  assert.deepEqual(pictures.parts.map(p => p.type), ["image", "image"]);
  assert.match((await render(path, "video/mp4", { track: 2, frames: 1 })).summary, /audio stream 2/);
});

test("seek past ten minutes in a >64 MiB MP4 with trailing moov and no whole-source buffer", { skip }, async () => {
  using dir = fixture();
  const path = join(dir.path, "long.blob");
  ff("-f", "lavfi", "-i", "color=blue:s=96x64:r=2:d=605", "-c:v", "mpeg4", "-f", "mp4", path);
  // Force a seek over the sparse gap to read moov, then back to mdat.
  const small = readFileSync(path), split = small.lastIndexOf("moov") - 4;
  assert(split > small.indexOf("mdat"));
  truncateSync(path, split);
  appendFileSync(path, Buffer.from("0400000066726565", "hex")); // sparse, 64 MiB 'free' box
  truncateSync(path, split + 64 * 1024 ** 2);
  appendFileSync(path, small.subarray(split));
  const tail = await render(path, "video/mp4", { start: 602.1, frames: 2 });
  assert.match(tail.summary, /602.5, 604 s/);
  assert.equal(tail.parts.length, 2);
  assert.equal(tail.next, undefined);
});

test("delayed MP4 audio reports its own interval without synthesized silence", { skip }, async () => {
  using dir = fixture();
  const path = join(dir.path, "delay.blob");
  ff("-f", "lavfi", "-i", "testsrc2=s=96x64:r=4:d=2", "-itsoffset", "0.5",
    "-f", "lavfi", "-i", "sine=sample_rate=24000:duration=1", "-c:v", "mpeg4", "-c:a", "alac", "-f", "mp4", path);
  const clip = await render(path, "video/mp4", { start: .25, end: .75 });
  assert.match(clip.summary, /audio stream 1 \[0.5, 0.75\)/);
  assert.equal(inspectWav(read(clip, -1)).frames, 6000);
  await assert.rejects(render(path, "video/mp4", { end: .5, sound: true }), /No audio/);
});

test("high-detail frames share a Base64 budget with exact stereo AAC samples after seeking", { skip }, async () => {
  using dir = fixture();
  const path = join(dir.path, "detail.blob");
  ff("-f", "lavfi", "-i", "testsrc2=s=1280x720:r=4:d=5,noise=alls=60:allf=t",
    "-f", "lavfi", "-i", "sine=sample_rate=44100:duration=5", "-c:v", "libx264", "-threads:v", "1",
    "-preset", "ultrafast", "-c:a", "aac", "-ac", "2", "-f", "mp4", path);
  const clip = await render(path, "video/mp4", { start: 2.5, end: 5 });
  assert.equal(clip.parts.length, 9);
  assert(clip.parts.reduce((n, p) => n + (p.type === "text" ? 0 : p.data.length), 0) <= 6 * 1024 ** 2);
  const full = ff("-i", path, "-f", "s16le", "pipe:1");
  const audio = read(clip, -1).subarray(44);
  assert(audio.equals(full.subarray(2.5 * 44100 * 4, 5 * 44100 * 4)));
});

function stereo(rate: number, seconds: number) {
  const stride = rate * 4, data = Buffer.alloc(44 + seconds * stride);
  data.write("RIFF");
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(stride, 28);
  data.writeUInt16LE(4, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(data.length - 44, 40);
  for (let i = 44; i < data.length; i += 4) data.writeUInt32LE((i - 44) / 4, i);
  return data;
}

test("project grants cap defaults without promising pages beyond EOF", {
  skip: !["linux", "win32"].includes(process.platform),
}, async t => {
  const { owner, sdk } = workflow(t);
  const upload = (name: string, data: Buffer) => owner.upload(name, Readable.from([data]));
  const log = await upload("short.log", Buffer.from("one\ntwo\n"));
  owner.manage({ op: "share", id: log.id, sharing: { hosts: ["sdk"], limit: { firstLine: 1, lastLine: 500 } } });
  assert.equal((await sdk.read(log.id)).next, undefined);
  const lines = await upload("long.log", Buffer.from("before\n" + "ok\n".repeat(201) + "after"));
  owner.manage({ op: "share", id: lines.id, sharing: { hosts: ["sdk"], limit: { firstLine: 2, lastLine: 202 } } });
  const page = await sdk.read(lines.id);
  assert.deepEqual(page.parts, [{ type: "text", text: "ok\n".repeat(200) }]);
  assert.deepEqual(page.next, { firstLine: 202 });
  const last = await sdk.read(lines.id, page.next);
  assert.deepEqual(last.parts, [{ type: "text", text: "ok\n" }]);
  assert.equal(last.next, undefined);
  for (const view of [{ firstLine: 1 }, { lastLine: 203 }, { firstLine: 203 }])
    await assert.rejects(sdk.read(lines.id, view), { code: "access" });

  const input = stereo(8000, 2);
  const { id } = await upload("short.wav", input);
  owner.manage({ op: "share", id, sharing: { hosts: ["sdk"], limit: { start: 0, end: 30 } } });
  const complete = await sdk.read(id);
  assert.equal(complete.next, undefined);
  assert.deepEqual(read(complete), input);
  await assert.rejects(sdk.read(id, { end: 3 }), /range/);
  owner.manage({ op: "share", id, sharing: { hosts: ["sdk"], limit: { start: .5, end: 1.25 } } });
  const clip = await sdk.read(id);
  assert.deepEqual(clip.media, { start: .5, end: 1.25, rate: 8000, channels: 2, stream: 0 });
  assert.deepEqual(read(clip).subarray(44), input.subarray(44 + 16000, 44 + 40000));
  assert.equal(clip.next, undefined);
  for (const view of [{ start: .499 }, { end: 1.251 }, { start: 1.25 }, { format: "original" as const }])
    await assert.rejects(sdk.read(id, view), { code: "access" });
});

test("96 kHz stereo defaults fit the byte budget and stop at the last authorized sample", async () => {
  using dir = fixture();
  const path = join(dir.path, "stereo.blob"), input = stereo(96000, 20);
  writeFileSync(path, input);
  const limit = { start: .251, end: 17.991 };
  const first = await render(path, "audio/wav", {}, undefined, limit);
  assert(first.next && first.next.start! > 12 && first.next.start! < 13);
  assert.equal(first.next.start, first.media!.end);
  const last = await render(path, "audio/wav", first.next, undefined, limit);
  assert.equal(last.next, undefined);
  assert.equal(last.media!.end, limit.end);
  const pcm = Buffer.concat([read(first).subarray(44), read(last).subarray(44)]);
  assert(pcm.equals(input.subarray(44 + 251 * 384, 44 + 17991 * 384)));
  await assert.rejects(render(path, "audio/wav", { end: 15 }), /shorter interval/);
  await assert.rejects(render(path, "audio/wav", { start: .25 }, undefined, limit), RenderError);
  await assert.rejects(render(path, "audio/wav", { end: 18 }, undefined, limit), RenderError);
  const fractional = stereo(88200, 16);
  writeFileSync(path, fractional);
  const a = await render(path, "audio/wav", {}), b = await render(path, "audio/wav", a.next!);
  assert.equal(a.media?.end, b.media?.start);
  assert(Buffer.concat([read(a).subarray(44), read(b).subarray(44)]).equals(fractional.subarray(44)));
});

test("large original images get aspect-preserving, explicitly labeled PNG previews", { skip }, async () => {
  using dir = fixture();
  const path = join(dir.path, "large.blob");
  let seed = 135;
  const byte = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed & 255; };
  const data = png(2048, 1024, () => [byte(), byte(), byte()]);
  assert(data.length > 6 * 1024 ** 2 * 3 / 4);
  writeFileSync(path, data);
  const result = await render(path, "image/png", {});
  assert.match(result.summary, /PNG preview.*Original omitted/);
  const { width, height } = decodePng(read(result));
  assert.deepEqual([width, height], [1024, 512]);
  assert(data.equals(readFileSync(path)));
});

test("MP3 cover art is neither rendered nor included in a restricted sound clip", { skip }, async () => {
  using dir = fixture();
  const path = join(dir.path, "cover.blob"), cover = join(dir.path, "cover.jpg");
  ff("-f", "lavfi", "-i", "color=red:s=32x32", "-frames:v", "1", cover);
  ff("-f", "lavfi", "-i", "sine=sample_rate=24000:duration=3", "-i", cover, "-map", "0:a", "-map", "1:v",
    "-c:v", "copy", "-disposition:v", "attached_pic", "-f", "mp3", path);
  const clip = await render(path, "audio/mpeg", {}, undefined, { start: 1, end: 1.5 });
  assert.deepEqual(clip.parts.map(p => p.type), ["audio"]);
  assert.equal(clip.next, undefined);
  assert(read(clip).subarray(44).equals(ff("-i", path, "-map", "0:a", "-f", "s16le", "pipe:1").subarray(48000, 72000)));
});

test("video-only selection ignores 5.1 AAC without downmixing", { skip }, async () => {
  using dir = fixture();
  const path = join(dir.path, "surround.blob");
  ff("-f", "lavfi", "-i", "testsrc2=s=96x64:r=4:d=2", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=5.1:d=2",
    "-c:v", "mpeg4", "-c:a", "aac", "-f", "mp4", path);
  const clip = await render(path, "video/mp4", { sound: false }, undefined, { start: .5, end: 1 });
  assert.deepEqual(clip.media, { times: [.5, .75] });
  assert(clip.parts.every(p => p.type === "image"));
  await assert.rejects(render(path, "video/mp4", { sound: true }), /mono or stereo/);
});

test("only the selected audio tail is accessible after the last picture", { skip }, async () => {
  using dir = fixture();
  const path = join(dir.path, "tail.blob");
  ff("-f", "lavfi", "-i", "testsrc2=s=96x64:r=4:d=2", "-f", "lavfi", "-i", "sine=sample_rate=24000:duration=4",
    "-f", "lavfi", "-i", "sine=sample_rate=24000:duration=2:frequency=350", "-map", "0:v", "-map", "1:a", "-map", "2:a",
    "-c:v", "mpeg4", "-c:a", "aac", "-f", "mp4", path);
  const limit = { start: 2.5, end: 3.125 };
  const clip = await render(path, "video/mp4", { track: 1 }, undefined, limit);
  assert.match(clip.summary, /Audio only/);
  assert.deepEqual(clip.media, { stream: 1, rate: 24000, channels: 1, ...limit });
  assert.deepEqual(clip.parts.map(p => p.type), ["audio"]);
  assert.equal(clip.next, undefined);
  const full = ff("-i", path, "-map", "0:1", "-f", "s16le", "pipe:1");
  assert(read(clip).subarray(44).equals(full.subarray(120000, 150000)));
  await assert.rejects(render(path, "video/mp4", { sound: false }, undefined, limit), /range/);
  await assert.rejects(render(path, "video/mp4", { track: 2 }, undefined, limit), /range|No audio/);
  await assert.rejects(render(path, "video/mp4", { track: 1, end: 3.126 }, undefined, limit), RenderError);
  await assert.rejects(render(path, "video/mp4", {}, undefined, limit), /indices: 1\.$/);

  const single = join(dir.path, "single.blob");
  ff("-i", path, "-map", "0:v", "-map", "0:1", "-c", "copy", "-f", "mp4", single);
  const combined = await render(single, "video/mp4", {});
  assert.equal(combined.media?.end, 4);
  assert.deepEqual(combined.media?.times, [0, .25, .5, .75, 1, 1.25, 1.5, 1.75]);
  const tail = await render(single, "video/mp4", { start: 2 });
  assert.deepEqual(tail.parts.map(p => p.type), ["audio"]);
  assert(read(tail).subarray(44).equals(full.subarray(96000, 192000)));
  assert.equal(tail.next, undefined);
});
