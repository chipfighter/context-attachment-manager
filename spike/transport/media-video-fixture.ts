// Original two-second C6 edits. Event times are kept out of the MP4 metadata.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderWav } from "../../plugin/src/core/media/wav.ts";
import { decodePng } from "../../plugin/src/core/png.ts";

const width = 320, height = 180, rate = 24000;
type Events = { flash: number; knock: number };

function noise(seed: number) {
  return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
}

// A view from under the eaves. Build the skyline and its reflection before
// adding the nearer, warm lanterns. A lightning strike lights up the sky.
function skyline(flash: boolean) {
  const random = noise(721);
  const rgb = new Uint8ClampedArray(width * height * 3);
  const offset = (x: number, y: number) => (y * width + x) * 3;
  function rect(x: number, y: number, w: number, h: number, color: number) {
    for (let v = y; v < y + h; v++) {
      for (let u = x; u < Math.min(width, x + w); u++) {
        const p = offset(u, v);
        rgb[p] = color >> 16;
        rgb[p + 1] = (color >> 8) & 255;
        rgb[p + 2] = color & 255;
      }
    }
  }
  for (let y = 0; y < 116; y++) {
    for (let x = 0; x < width; x++) {
      const p = offset(x, y);
      const fog = Math.exp(-((x - 148) ** 2 + (y - 110) ** 2) / 9500) + 0.02 * random();
      rgb[p] = 13 + 67 * fog + (flash ? 148 : 0);
      rgb[p + 1] = 25 + 139 * fog + (flash ? 117 : 0);
      rgb[p + 2] = 55 + 131 * fog + (flash ? 115 : 0);
    }
  }
  if (flash) {
    let x = 178;
    for (let y = 0; y < 100; y++) {
      x += (y % 25 < 17 ? -1 : 1) + Math.round(Math.sin(0.7 * y));
      rect(x, y, 3, 1, 0xffffff);
    }
  }
  for (let layer = 0; layer < 3; layer++) {
    for (let x = 0; x < width;) {
      const w = 11 + Math.floor(random() * 19);
      const y = Math.round(63 + layer * 13 + random() * 15 - Math.abs(x - 139) * random() * 0.43);
      const wall = [0x365375, 0x1b304e, 0x0e1d34][layer];
      rect(x, y, w, 116 - y, wall);
      rect(x + 4, y - 4, 6, 4, wall);
      if (w > 23) {
        rect(x + 6, y - 14, 1, 11, wall);
        rect(x + 6, y - 15, 1, 1, 0xff6861);
      }
      for (let u = x + 3; u < x + w - 3; u += 5) {
        for (let v = y + 4; v < 113; v += 6) {
          if (random() < 0.4) rect(u, v, 3, 2, random() < 0.35 ? 0xffc177 : 0x72b6d5);
        }
      }
      x += w + Math.floor(random() * 3);
    }
  }
  for (let x = 0; x < width; x += 9) rect(x, 114, 4, 1, 0xffba63);
  for (let y = 116; y < height; y++) {
    const ripple = 5 * Math.sin(y * 0.7);
    for (let x = 0; x < width; x++) {
      const p = offset(x, y), q = offset(Math.round(width + x + ripple + random() * 5) % width, 231 - y);
      for (let k = 0; k < 3; k++) rgb[p + k] = 0.58 * rgb[q + k] + 5 * k;
    }
  }
  const ink = 0x080e20;
  for (let x = 0; x < width; x++) {
    rect(x, 0, 1, Math.round(3 + x * 0.0003 * x), ink);
    const rail = Math.round(147 + x * 0.05);
    rect(x, rail, 1, 8, ink);
    rect(x, rail, 1, 1, 0x487c90);
    if (x % 44 < 5) rect(x, rail, 1, height - rail, ink);
  }
  for (const [cx, cy, radius] of [[226, 44, 11], [273, 66, 21]]) {
    rect(cx - 1, 0, 3, cy, ink);
    rect(cx - 2, cy, 5, radius * 2, 0xb72720);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = offset(x, y), d = ((x - cx) ** 2 + 0.65 * (y - cy) ** 2) / radius ** 2;
        const glow = Math.exp(-0.42 * d);
        rgb[p] += 147 * glow;
        rgb[p + 1] += 38 * glow;
        if (d < 1) {
          rgb[p] = 255 - 40 * d;
          rgb[p + 1] = 180 - 130 * d - (y % 4 ? 0 : 30);
          rgb[p + 2] = 59 - 28 * d;
        }
      }
    }
    const top = Math.round(radius * 1.2);
    for (const y of [cy - top - 2, cy + top - 1]) rect(Math.floor(cx - radius / 2), y, radius, 4, ink);
  }
  return Buffer.from(rgb);
}

function rainFrame(base: Buffer, frame: number) {
  const rgb = Buffer.from(base), random = noise(141 + frame);
  for (let i = 0; i < 400; i++) {
    const x = Math.floor(random() * (width - 3)), y = Math.floor(random() * (height - 9));
    const length = 3 + Math.floor(random() * 7);
    for (let j = 0; j < length; j++) {
      const p = 3 * ((y + j) * width + x + 2 - Math.floor(j / 4));
      for (let k = 0; k < 3; k++) rgb[p + k] = Math.min(255, rgb[p + k] + 6 * j);
    }
  }
  return rgb;
}

function soundtrack(knock: number) {
  const pcm = Buffer.alloc(4 * rate), random = noise(8925);
  let rain = 0;
  for (let i = 0; i < rate * 2; i++) {
    rain = 0.62 * rain + 780 * (random() - 0.5);
    const t = (i - Math.round(knock * rate)) / rate;
    const impact = t < 0 ? 0 : 13000 * Math.cos(2 * Math.PI * 143 * t) * Math.exp(-22 * t)
      + 8200 * Math.cos(2 * Math.PI * 237 * t) * Math.exp(-34 * t)
      + 4800 * Math.cos(2 * Math.PI * 617 * t) * Math.exp(-69 * t);
    pcm.writeInt16LE(Math.round(impact + rain), i * 2);
  }
  return pcm;
}

function editor(dir: string) {
  const night = skyline(false), strike = skyline(true);
  const frames = Array.from({ length: 20 }, (_, i) => rainFrame(night, i));
  return (flash: number, knocks: number[], vfr = false) => {
    const cut = frames.slice();
    const index = Math.round(flash * 10);
    cut[index] = rainFrame(strike, index);
    const inputs = knocks.flatMap((knock, i) => {
      writeFileSync(join(dir, `track${i}.pcm`), soundtrack(knock));
      return ["-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", `track${i}.pcm`];
    });
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
      "-s", `${width}x${height}`, "-framerate", "10", "-i", "pipe:0", ...inputs,
      "-map", "0:v", ...knocks.flatMap((_, i) => ["-map", `${i + 1}:a`]),
      ...(vfr ? ["-vf", "select='not(between(n,2,3)+eq(n,7)+eq(n,12))'", "-fps_mode", "vfr"] : []),
      "-c:v", "libx264", "-preset", "ultrafast", "-threads:v", "1", "-crf", "15", "-pix_fmt", "yuv420p",
      "-c:a", "alac", "-movflags", "+faststart", "take.mp4"],
    { cwd: dir, input: Buffer.concat(cut), timeout: 15000, windowsHide: true });
    return readFileSync(join(dir, "take.mp4"));
  };
}

export function makeVideoBank() {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-video-edits-"));
  const encode = editor(dir.path);
  // The first square isolates a half-second edit of either stream or both.
  const bank = [];
  for (const times of [[0.4, 0.9], [1.4, 0.6]]) {
    for (const flash of [0.4, 0.9, 1.4, 0.6, 1.1, 1.6]) {
      for (const knock of times) bank.push({ flash, knock, data: encode(flash, [knock]) });
    }
  }
  return bank;
}

export function videoEdges() {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-video-edges-"));
  const encode = editor(dir.path);
  return { silent: encode(0.9, []), multi: encode(0.9, [0.4, 0.9]), vfr: encode(0.9, [0.9], true) };
}

// Inspect the supplied pixels and samples independently of the edit schedule.
// Times are source seconds. A full mono WAV starts at zero.
export function verifySync(frames: { time: number; data: Buffer }[], wav: Buffer, expected: Events): Events {
  const flashes = frames.filter(({ data }) => {
    const { pixels } = decodePng(data);
    let green = 0;
    for (let i = 1; i < pixels.length; i += 4) green += pixels[i];
    // The two rendered exposures average about 51 and 77 on the green channel.
    return green / (pixels.length / 4) > 64;
  });
  assert.equal(flashes.length, 1, "Expected one lightning frame");
  const { data, channels, rate: hz, frames: count } = renderWav(wav);
  assert.equal(channels, 1);
  const start = data.length - 2 * count;
  const hits: number[] = [];
  for (let i = 0; i < count; i++) {
    if (Math.abs(data.readInt16LE(start + i * 2)) > 11000) {
      hits.push(i / hz);
      i += Math.ceil(hz * 0.08);
    }
  }
  assert.equal(hits.length, 1, "Expected one knock");
  const flash = flashes[0].time, knock = hits[0];
  assert(Math.abs(flash - expected.flash) <= 0.001, `Unexpected flash at ${flash}s`);
  assert(Math.abs(knock - expected.knock) <= 0.001, `Unexpected knock at ${knock}s`);
  return { flash, knock };
}
