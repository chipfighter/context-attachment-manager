import assert from "node:assert/strict";
import { mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prompt, scene } from "./c4-scene.ts";

const pairs = [[4, 1], [8, 2], [12, 3], [16, 5], [20, 7], [24, 9]];

test("one blind brief fixes all six comparisons and separates scores from receipts", () => {
  const schedule = [...prompt.matchAll(/第 (\d+) 版对第 (\d+) 版/g)].map(m => m.slice(1).map(Number));
  assert.deepEqual(schedule, pairs);
  assert.match(prompt, /cam_listen.*text\(result\.content\[0\]\.text\)/);
  assert.match(prompt, /先放旧参考 R .*revision:旧版号.*再放当前版 V \{file:"take\.wav"\}/);
  assert.match(prompt, /第一行.*\/\/ NN XYZ.*最终回复第一行只写 24 XYZ/);
  assert.doesNotMatch(prompt, /[123][HL][-RV]|seed|196|1320|render_next|audio\(/);
});

test("refuse a reused listening project without touching the existing file", () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "cam-c4-test-"));
  const file = join(work.path, "take.wav");
  writeFileSync(file, "existing");
  assert.throws(() => scene(work.path, 2173), /empty listening project/);
  assert.equal(readFileSync(file, "utf8"), "existing");
});

test("Windows blind runs reproduce the same 24 distinct mixes and expose only the current take",
  { skip: process.env.CAM_TEST_ASTRA_VOICE !== "1" }, () => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "cam-c4-test-"));
    const work = join(temp.path, "a");
    const a = scene(work, 2173), b = scene(join(temp.path, "b"), 2173);
    const { targets, key, takes } = a;
    assert.equal(a.prompt, b.prompt);
    assert.deepEqual(takes, b.takes);
    assert.equal(takes.length, 24);
    const file = join(work, "take.wav");
    const winners: string[] = [];
    for (const [i, take] of takes.entries()) {
      const n = i + 1, ref = pairs.find(([v]) => v === n)?.[1];
      if (i) writeFileSync(file, take.data);
      assert.deepEqual(readdirSync(work), ["take.wav"]);
      assert(readFileSync(file).equals(take.data));
      assert.equal(take.data.length, 44 + 2 * 16000 * 3.9);
      assert.deepEqual(targets(n), ref ? [ref, n] : [n]);
      let rain = "-";
      if (ref) {
        assert.notEqual(take.rain, takes[ref - 1].rain);
        rain = take.rain === "loud" ? "V" : "R";
        winners.push(rain);
      }
      assert.equal(key(n), String(take.knocks) + (take.bell === "high" ? "H" : "L") + rain);
    }
    assert.equal(winners.sort().join(""), "RRRVVV");
  });
