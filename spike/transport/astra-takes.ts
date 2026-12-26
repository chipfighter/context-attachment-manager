// Matched listening trials. Only the WAV payload leaves the fixture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { makeScene } from "./astra-scene.ts";

const rate = 16000;
const frame = (ms: number) => ms * rate / 1000;
type Take = { data: Buffer; knocks: number; bell: "high" | "low"; rain: "loud" | "quiet" };

export function makeBank(dir: string, seed: number): Take[] {
  makeScene(dir);
  function stem(name: string) {
    const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", join(dir, name), "-ar", String(rate),
      "-ac", "1", "-f", "s16le", "pipe:1"], { windowsHide: true, timeout: 10000 });
    return new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
  }
  return mixBank(seed, stem("line.wav"), stem("knock.wav"), stem("rain.wav"));
}

function wave(samples: Float32Array) {
  const data = Buffer.alloc(44 + samples.length * 2);
  data.write("RIFF"); data.writeUInt32LE(data.length - 8, 4); data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write("data", 36); data.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((x, i) => data.writeInt16LE(Math.round(x), 44 + 2 * i));
  return data;
}

// Pure 16 kHz mixer so the offline suite needs neither WinRT voices nor FFmpeg.
export function mixBank(seed: number, line: Int16Array, knock: Int16Array, rain: Int16Array): Take[] {
  assert(line.length >= frame(1900) && knock.length >= frame(380) && rain.length >= frame(10000));
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  function shuffle<T>(values: T[]) {
    for (let i = values.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [values[i], values[j]] = [values[j], values[i]];
    }
    return values;
  }

  // Three increases and three decreases in the six historical comparisons.
  const loud = new Array<boolean>(24);
  const directions = shuffle([true, true, true, false, false, false]);
  [1, 2, 3, 5, 7, 9].forEach((v, i) => {
    loud[v - 1] = directions[i];
    loud[4 * i + 3] = !directions[i];
  });
  const rest = shuffle(Array.from({ length: 12 }, (_, i) => i < 6));
  for (let i = 0; i < 24; i++) loud[i] ??= rest.pop()!;

  // Twice each knock / pitch combination at each rain level. Avoid adjacent repeats.
  const combinations = () => shuffle([0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5]);
  let order: number[];
  do {
    const a = combinations(), b = combinations();
    order = loud.map(value => (value ? a : b).pop()!);
  } while (order.some((n, i) => n === order[i - 1] && loud[i] === loud[i - 1]));

  // Distinct portions of the same rain recording, independent of the answers.
  const offsets = shuffle(Array.from({ length: 24 }, (_, i) => frame(100 + i * 330)));
  return order.map((n, v) => {
    const knocks = 1 + n % 3, bell = n < 3 ? "low" : "high";
    const samples = new Float32Array(frame(3900));
    for (let k = 0; k < knocks; k++) {
      const start = frame(100 + 360 * k);
      for (let i = 0; i < frame(330); i++) {
        samples[start + i] = knock[frame(50) + i] * (0.87 - k * 0.05) * Math.min(1, (frame(330) - i) / frame(20));
      }
    }
    // Keep the pause after "公子，别开门" and fade before the next sentence.
    for (let i = 0; i < frame(1900); i++) {
      samples[frame(1200) + i] = line[i] * 0.88 * Math.min(1, (frame(1900) - i) / frame(40));
    }
    for (let i = 0; i < frame(2000); i++) {
      const fade = Math.min(1, i / frame(60), (frame(2000) - i) / frame(60));
      samples[frame(1150) + i] += rain[offsets[v] + i] * (loud[v] ? 0.17 : 0.017) * fade;
    }
    for (let i = 0; i < frame(700); i++) {
      const t = i / rate, phase = 2 * Math.PI * (bell === "low" ? 196 : 1320) * t;
      const env = Math.min(1, i / frame(4), (frame(700) - i) / frame(60));
      samples[frame(3200) + i] = 14500 * env * (Math.sin(phase) * Math.exp(-4 * t)
        + 0.36 * Math.sin(2.04 * phase) * Math.exp(-8 * t) + 0.18 * Math.sin(3.17 * phase) * Math.exp(-14 * t));
    }
    return { data: wave(samples), knocks, bell, rain: loud[v] ? "loud" : "quiet" };
  });
}
