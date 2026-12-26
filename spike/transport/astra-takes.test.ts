import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { makeBank, mixBank } from "./astra-takes.ts";

function fixture(seed: number) {
  const line = new Int16Array(32000);
  line.fill(4000, 1600, 9600);
  const knock = new Int16Array(16000);
  knock.fill(12000, 800, 1600);
  // A second, unwanted impact must stay outside the single-knock excerpt.
  knock.fill(12000, 6880, 7680);
  const rain = Int16Array.from({ length: 160000 }, (_, i) => 3000 + (i % 2017));
  return mixBank(seed, line, knock, rain);
}

function verify(bank: ReturnType<typeof makeBank>) {
  assert.equal(bank.length, 24);
  const combinations = new Map<string, number>();
  let previous = "";
  for (const [v, { data, knocks, bell, rain }] of bank.entries()) {
    assert.equal(data.length, 124844);
    assert.deepEqual(data.subarray(0, 44), bank[0].data.subarray(0, 44));
    assert.equal(data.toString("ascii", 0, 4), "RIFF");
    assert.equal(data.toString("ascii", 8, 16), "WAVEfmt ");
    assert.equal(data.toString("ascii", 36, 40), "data");
    assert.equal(data.readUInt32LE(4), data.length - 8);
    assert.equal(data.readUInt32LE(40), data.length - 44);
    assert.equal(data.readUInt32LE(24), 16000);
    assert.deepEqual([20, 22, 32, 34].map(i => data.readUInt16LE(i)), [1, 1, 2, 16]);
    assert(!bank.slice(0, v).some(t => t.data.equals(data)));

    // Check audible features directly, independently of the answer key.
    const pcm = new Int16Array(data.buffer, data.byteOffset + 44, (data.length - 44) / 2);
    const segment = (a: number, b: number) => pcm.subarray(a * 16, b * 16);
    const rms = (s: Int16Array) => Math.sqrt(s.reduce((sum, x) => sum + x * x, 0) / s.length);
    const impacts = [100, 460, 820].map(ms => rms(segment(ms, ms + 80)) > 4000);
    assert.deepEqual(impacts, [true, knocks >= 2, knocks >= 3]);
    for (const ms of [430, 790, 3150]) assert.equal(rms(segment(ms, ms + 30)), 0);
    const noise = rms(segment(1920, 2120));
    assert(noise > 30 && noise < 1000);
    assert.equal(rain, noise > 250 ? "loud" : "quiet");
    assert(rms(segment(1300, 1800)) > 2 * noise);
    const cycles = segment(3600, 3800).reduce((count, x, i, samples) =>
      count + Number(samples[i - 1] < 0 && x >= 0), 0);
    assert(Math.abs(cycles * 5 - (bell === "high" ? 1320 : 196)) <= 5);
    const key = [knocks, bell, rain].join("-");
    assert.notEqual(key, previous);
    combinations.set(key, (combinations.get(key) ?? 0) + 1);
    previous = key;
  }
  assert.deepEqual([...combinations.values()], Array(12).fill(2));
  [1, 2, 3, 5, 7, 9].forEach((v, i) => assert.notEqual(bank[v - 1].rain, bank[i * 4 + 3].rain));
}

test("24 balanced, distinct, reproducible mixes keep their blind comparisons", () => {
  for (const seed of [0, 42, 0xffffffff]) verify(fixture(seed));
  assert.deepEqual(fixture(42), fixture(42));
  assert(!fixture(42)[0].data.equals(fixture(43)[0].data));
});

test("installed Windows Mandarin voice and FFmpeg reproduce the entire bank",
  { skip: process.env.CAM_TEST_ASTRA_VOICE !== "1" }, () => {
    using a = mkdtempDisposableSync(join(tmpdir(), "astra-takes-"));
    using b = mkdtempDisposableSync(join(tmpdir(), "astra-takes-"));
    const bank = makeBank(a.path, 42);
    verify(bank);
    assert.deepEqual(makeBank(b.path, 42), bank);
  });
