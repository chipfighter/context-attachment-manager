import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { decodeVideo, previewVideo, probeVideo, videoPageSizes, type VideoSpec } from "../../plugin/src/core/media/video-decode.ts";
import { inspectWav } from "../../plugin/src/core/media/wav.ts";
import { verifySync, videoEdges } from "../transport/media-video-fixture.ts";

const skip = process.env.CAM_TEST_VIDEO !== "1";

test("default pages share frame and pixel budgets after explicit and short pages", () => {
  const uhd = { available: 128, pixels: 3840 * 2160 }, small = { available: 128, pixels: 640 * 360 };
  const audio = { ...uhd, available: 0 };
  assert.deepEqual(videoPageSizes([uhd]), [7]);
  assert.deepEqual(videoPageSizes([uhd, uhd, audio]), [4, 3, 0]);
  assert.deepEqual(videoPageSizes([uhd, { ...uhd, limit: 6 }]), [1, 6]);
  assert.deepEqual(videoPageSizes([{ ...uhd, available: 2, limit: 64 }, uhd, small]), [2, 5, 8]);
  assert.deepEqual(videoPageSizes([{ ...small, limit: 61 }, small, small]), [61, 2, 1]);
  assert.deepEqual(videoPageSizes([{ ...small, limit: 64 }, audio]), [64, 0]);
  for (const demands of [[{ ...uhd, limit: 8 }], [uhd, { ...uhd, limit: 7 }], [{ ...small, limit: 64 }, small]])
    assert.throws(() => videoPageSizes(demands), { feedback: "videoPage" });
});

test("video rejects unbounded inputs, non-MP4 data and malformed page controls before decoding", () => {
  for (const raw of [Buffer.alloc(0), Buffer.from("#EXTM3U\n"), Buffer.from("https://invalid.example/file.mp4"),
    Buffer.alloc(64 * 1024 * 1024 + 1)]) assert.throws(() => probeVideo(raw), /MP4/);
  for (const spec of [null, [], { url: "relative.mp4" }, { mode: "av " }, { mode: "audio", offset: 1 },
    { mode: "video", track: 1 }, { limit: 0 }, { limit: 65 }, { offset: 0.5 }, { offset: -1 }]) {
    assert.throws(() => decodeVideo(Buffer.alloc(0), spec as VideoSpec), /Invalid video/);
  }
});

test("VFR uses presentation ticks, contiguous pages, half-open ranges and sample-exact joins", { skip }, () => {
  const { vfr } = videoEdges();
  const original = Buffer.from(vfr);
  const full = decodeVideo(vfr, { limit: 64 });
  assert.deepEqual(full.frames.map(f => f.time), [0, .1, .4, .5, .6, .8, .9, 1, 1.1, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9]);
  assert.equal(full.info.frames, 16);
  assert.equal(full.info.duration, 2);
  assert.equal(full.next, undefined);
  const scale = Number(full.info.timeBase.split("/")[1]);
  for (const f of full.frames) assert.equal(f.time, f.pts / scale);
  verifySync(full.frames, full.audio!.data, { flash: .9, knock: .9 });
  const range = { start: .05, end: 1.4, limit: 4 };
  const a = decodeVideo(vfr, range), b = decodeVideo(vfr, { ...range, offset: a.next });
  const c = decodeVideo(vfr, { ...range, offset: b.next });
  assert.deepEqual([a, b, c].map(p => [p.start, p.end, p.next, p.audio!.first, p.audio!.last]),
    [[.05, .8, 4, 1200, 19200], [.8, 1.3, 8, 19200, 31200], [1.3, 1.4, undefined, 31200, 33600]]);
  assert.deepEqual([...a.frames, ...b.frames, ...c.frames], full.frames.slice(1, 10));
  assert.deepEqual(Buffer.concat([a, b, c].map(p => p.audio!.data.subarray(44))),
    full.audio!.data.subarray(44 + 1200 * 2, 44 + 33600 * 2));
  assert.deepEqual(previewVideo(vfr, .399), full.frames[1]);
  assert.deepEqual(previewVideo(vfr, .4), full.frames[2]);
  assert.deepEqual(previewVideo(vfr, 1.999), full.frames.at(-1));
  assert.throws(() => previewVideo(vfr, 2), /outside/);
  for (const spec of [{ start: .2, end: .4 }, { offset: 16 }, { end: 2.01 }, { start: NaN }]) {
    assert.throws(() => decodeVideo(vfr, spec), /interval/);
  }
  assert.deepEqual(vfr, original);
});

test("missing audio and ambiguous tracks require explicit choices, never synthetic silence or a mix", { skip }, () => {
  const { silent, multi } = videoEdges();
  assert.throws(() => decodeVideo(silent), /No audio track/);
  const view = decodeVideo(silent, { mode: "video" });
  assert.equal(view.next, 8);
  assert.equal(view.audio, undefined);
  assert.deepEqual(view.info.tracks, []);
  assert.throws(() => decodeVideo(multi), /Select/);
  assert.throws(() => decodeVideo(multi, { track: 0 }), /Select/);
  const a = decodeVideo(multi, { track: 1, limit: 20 });
  const b = decodeVideo(multi, { track: 2, mode: "audio" });
  assert.deepEqual(b.frames, []);
  assert.equal(b.audio!.track, 2);
  assert.deepEqual(inspectWav(b.audio!.data), { rate: 24000, channels: 1, frames: 48000 });
  verifySync(a.frames, a.audio!.data, { flash: .9, knock: .4 });
  verifySync(a.frames, b.audio!.data, { flash: .9, knock: .9 });
});

function encode(cwd: string, args: string[]) {
  execFileSync("ffmpeg", ["-v", "error", "-nostdin", ...args], { cwd, windowsHide: true, timeout: 15000 });
  return readFileSync(join(cwd, args.at(-1)!));
}

test("trailing moov, B-frames, early pipe close, stereo AAC priming and final padding", { skip }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-iso-"));
  const raw = encode(dir.path, ["-f", "lavfi", "-i", "testsrc2=s=640x360:r=20:d=5",
    "-f", "lavfi", "-i", "sine=sample_rate=24000:duration=5", "-c:v", "libx264", "-threads:v", "1",
    "-bf", "2", "-c:a", "aac", "-ac", "2", "sample.mp4"]);
  assert(raw.indexOf("moov") > raw.indexOf("mdat"));
  const original = Buffer.from(raw);
  const early = decodeVideo(raw, { limit: 1 });
  const full = decodeVideo(raw, { mode: "audio" });
  const tail = decodeVideo(raw, { offset: 99, limit: 1 });
  assert.deepEqual(inspectWav(full.audio!.data), { rate: 24000, channels: 2, frames: 120000 });
  assert.deepEqual(early.audio!.data.subarray(44), full.audio!.data.subarray(44, 44 + 1200 * 4));
  assert.deepEqual(tail.audio!.data.subarray(44), full.audio!.data.subarray(-1200 * 4));
  assert.equal(tail.frames[0].time, 4.95);
  assert.deepEqual(raw, original);
  const bad = Buffer.from(raw);
  bad.writeUInt32BE(0, bad.lastIndexOf("url ") + 4);
  assert.throws(() => probeVideo(bad), /self-contained/);
  const dwell = Buffer.from(raw);
  const edit = dwell.lastIndexOf("elst") - 4;
  dwell.writeUInt32BE(0, edit + dwell.readUInt32BE(edit) - 4);
  assert.throws(() => probeVideo(dwell), /unsupported/);
  assert.throws(() => probeVideo(raw.subarray(0, -1)), /MP4/);
});

test("rotated display and delayed audio retain distinct track starts without padding", { skip }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-offset-"));
  encode(dir.path, ["-f", "lavfi", "-i", "testsrc2=s=96x64:r=4:d=2", "-itsoffset", "0.5",
    "-f", "lavfi", "-i", "sine=sample_rate=24000:duration=1", "-c:v", "mpeg4", "-c:a", "alac", "av.mp4"]);
  const raw = encode(dir.path, ["-display_rotation:v:0", "90", "-i", "av.mp4", "-c", "copy", "turned.mp4"]);
  const { info, frames, audio } = decodeVideo(raw, { start: .25, end: .75 });
  assert.equal(info.rotation, 90);
  assert.deepEqual([frames[0].data.readUInt32BE(16), frames[0].data.readUInt32BE(20)], [64, 96]);
  assert.deepEqual(info.tracks, [{ index: 1, start: .5, samples: 24000, rate: 24000, channels: 1 }]);
  assert.deepEqual([audio!.first, audio!.last], [0, 6000]);
  assert.throws(() => decodeVideo(raw, { start: 0, end: .5 }), /No audio samples/);
});

test("preview finds local tools from the worker's case-sensitive environment", { skip }, async () => {
  const decoder = fileURLToPath(new URL("../../plugin/src/core/media/video-decode.ts", import.meta.url));
  const worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const { previewVideo } = require(workerData.decoder);
    const frame = previewVideo(Buffer.from(workerData.data), .39);
    parentPort.postMessage(frame.time);
  `, { eval: true, workerData: { decoder, data: videoEdges().vfr } });
  const [time] = await once(worker, "message");
  assert.equal(time, .1);
});
