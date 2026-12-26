import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bells, chimes, plan, scene } from "./c3-scene.ts";

test("continuous edits require a prior listen, then a caption-only turn and a noninitial comparison",()=>{
  const {prompts,renders}=plan("cycle");
  assert.deepEqual(renders,[8,0,0]);
  assert.match(prompts[0],/每一版.*听完/);
  assert.match(prompts[1],/只给.*字幕/);
  assert.match(prompts[2],/第三次导出.*最后一次/);
  assert.doesNotMatch(prompts.join(""),/cam_|base64|revision|编号|权限|快照|220|880/i);
});

test("C3 asks for one output path, listens to each export and ends with the original and latest", () => {
  const expected = { short: [1, 1, 0], studio: [2, 2, 0], long: [2, 2, 2, 0] };
  for (const variant of ["short", "studio", "long"] as const) {
    const { prompts, renders, file, seconds } = plan(variant);
    assert.equal(file, "take.wav");
    assert.equal(seconds, 5);
    assert.deepEqual(renders, expected[variant]);
    assert.equal(prompts.length, renders.length);
    assert.match(prompts[0], /a\.wav/);
    assert.match(prompts[1], /b\.wav/);
    assert.match(prompts.at(-1)!, /第一次导出.*现在的 take\.wav.*重新听/);
    assert.doesNotMatch(prompts.join(""), /cam_|base64|revision|编号|权限|快照|220|880/i);
    for (const [i, n] of renders.entries()) {
      if (n === 1) assert.match(prompts[i], /只出一版.*自己听一遍/);
      if (n === 2) assert.match(prompts[i], /听.*覆盖后再听一遍/);
    }
  }
});

// Detect attacks at the two candidate fundamentals in PCM, including after a real mix.
function detect(pcm: Buffer) {
  assert.equal(pcm.length, 160000);
  function amplitude(ms: number, hz: number) {
    let x = 0, y = 0;
    for (let i = 0; i < 2400; i++) {
      const phase = 2 * Math.PI * i * hz / 16000;
      const sample = pcm.readInt16LE(2 * (16 * ms + i));
      x += sample * Math.sin(phase);
      y += sample * Math.cos(phase);
    }
    return Math.hypot(x, y) / 1200;
  }
  const hz = amplitude(120, 220) > amplitude(120, 880) ? 220 : 880;
  const count = [120, 580, 1040, 1500].filter(ms => amplitude(ms, hz) > 1600).length;
  return { count, hz };
}

test("both orders of blind pitch and count changes are independently audible", () => {
  const keys = new Set<string>();
  for (const more of [0, 1]) for (const higher of [0, 1]) {
    const { first, current } = bells(more, higher);
    assert.notEqual(first.hz, current.hz);
    assert.notEqual(first.count, current.count);
    for (const key of [first, current]) assert.deepEqual(detect(chimes(key)), key);
    keys.add(JSON.stringify(first));
  }
  assert.equal(keys.size, 4);
});

test("Windows Mandarin voice and FFmpeg produce aligned stems and distinguishable same-path takes",
  { skip: process.env.CAM_TEST_ASTRA_VOICE !== "1" }, () => {
    using work = mkdtempDisposableSync(join(tmpdir(), "cam-c3-test-"));
    const { file, answer } = scene(work.path, "studio");
    const files = ["a.wav", "b.wav", "line.wav", "rain.wav"];
    assert.deepEqual(readdirSync(work.path).sort(), files);
    function samples(name: string) {
      const wav = readFileSync(join(work.path, name));
      assert.equal(wav.length, 160044);
      assert.equal(wav.toString("ascii", 36, 40), "data");
      assert.equal(wav.readUInt32LE(24), 16000);
      assert.deepEqual([20, 22, 32, 34].map(i => wav.readUInt16LE(i)), [1, 1, 2, 16]);
      return wav.subarray(44);
    }
    const line = samples("line.wav");
    assert(!line.subarray(0, 48000).some(Boolean));
    assert(line.subarray(48000, 120000).some(Boolean));
    assert(samples("rain.wav").subarray(128000).some(Boolean));
    for (const [bell, key] of [["a.wav", answer.first], ["b.wav", answer.current]] as const) {
      assert.deepEqual(detect(samples(bell)), key);
      execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", "line.wav", "-i", "rain.wav",
        "-i", bell, "-filter_complex", "amix=inputs=3:normalize=0:weights=0.7 0.1 0.5",
        "-fflags", "+bitexact", "-c:a", "pcm_s16le", file], { cwd: work.path, windowsHide: true, timeout: 10000 });
      assert.deepEqual(detect(samples(file)), key);
    }
  });
