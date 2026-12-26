import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inspectWav } from "../../plugin/src/core/media/wav.ts";
import { makeVideoBank, verifySync, videoEdges } from "./c6-scene.ts";

const requiresVideo = { skip: process.env.CAM_TEST_VIDEO !== "1" };

// Decode fixture files outside the product path. Keep actual frame PTS, including gaps.
function inspect(data: Buffer, tracks: number) {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-c6-check-"));
  const options = { cwd: dir.path, windowsHide: true, timeout: 15000 };
  writeFileSync(join(dir.path, "cut.mp4"), data);
  const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries",
    "stream=codec_name,duration:frame=media_type,pts_time", "-of", "json", "cut.mp4"], options).toString());
  assert.deepEqual(probe.streams.map((s: { codec_name: string }) => s.codec_name), ["h264", ...Array(tracks).fill("alac")]);
  assert(probe.streams.every((s: { duration: string }) => Number(s.duration) === 2));
  const audio = Array.from({ length: tracks }, (_, i) => `${i}.wav`);
  execFileSync("ffmpeg", ["-v", "error", "-i", "cut.mp4", "-map", "0:v", "-fps_mode", "passthrough", "%d.png",
    ...audio.flatMap((name, i) => ["-map", `0:a:${i}`, "-c:a", "pcm_s16le", name])], options);
  const video: { pts_time: string }[] = probe.frames.filter((f: { media_type: string }) => f.media_type === "video");
  const frames = video.map(({ pts_time }, i) => ({
    time: Number(pts_time), data: readFileSync(join(dir.path, `${i + 1}.png`)),
  }));
  const wavs = audio.map(name => readFileSync(join(dir.path, name)));
  for (const wav of wavs) assert.deepEqual(inspectWav(wav), { rate: 24000, channels: 1, frames: 48000 });
  return { frames, wavs };
}

test("C6 edits reproduce 24 combinations with exactly six pictures and four soundtracks", requiresVideo, () => {
  const bank = makeVideoBank();
  assert.equal(bank.length, 24);
  assert.equal(new Set(bank.map(c => `${c.flash}/${c.knock}`)).size, 24);
  const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const hashes = bank.map(cut => digest(cut.data));
  assert.equal(new Set(hashes).size, 24);
  assert.deepEqual(makeVideoBank().map(cut => digest(cut.data)), hashes);
  const pictures = new Set<string>(), sounds = new Set<string>();
  for (const cut of bank) {
    const { frames, wavs: [wav] } = inspect(cut.data, 1);
    assert.deepEqual(frames.map(f => f.time), Array.from({ length: 20 }, (_, i) => i / 10));
    assert.deepEqual(verifySync(frames, wav, cut), { flash: cut.flash, knock: cut.knock });
    pictures.add(digest(Buffer.concat(frames.map(f => f.data))));
    sounds.add(digest(wav));
  }
  assert.equal(pictures.size, 6);
  assert.equal(sounds.size, 4);
  assert.deepEqual(bank.slice(0, 4).map(c => [c.flash, c.knock]), [[0.4, 0.4], [0.4, 0.9], [0.9, 0.4], [0.9, 0.9]]);
});

test("C6 edge cuts keep the time gaps and distinguish a missing frame or the wrong track", requiresVideo, () => {
  const edges = videoEdges();
  const { frames, wavs } = inspect(edges.multi, 2);
  assert.deepEqual(inspect(edges.silent, 0).frames, frames);
  const sync = { flash: 0.9, knock: 0.9 };
  verifySync(frames, wavs[0], { flash: 0.9, knock: 0.4 });
  verifySync(frames, wavs[1], sync);
  assert.throws(() => verifySync(frames, wavs[0], sync), /Unexpected knock/);
  const muted = Buffer.from(wavs[1]);
  muted.fill(0, muted.length - 48000 * 2);
  assert.throws(() => verifySync(frames, muted, sync), /Expected one knock/);
  assert.throws(() => verifySync(frames.filter(f => f.time !== 0.9), wavs[1], sync), /lightning/);
  const vfr = inspect(edges.vfr, 1);
  assert.deepEqual(vfr.frames.map(f => f.time), frames.filter((_, i) => ![2, 3, 7, 12].includes(i)).map(f => f.time));
  verifySync(vfr.frames, vfr.wavs[0], sync);
  assert.throws(() => verifySync(vfr.frames.map((f, i) => ({ ...f, time: i / 10 })), vfr.wavs[0], sync), /Unexpected flash/);
});
