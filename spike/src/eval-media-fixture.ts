// Generate all inputs from scratch. Run from the repository root with ffmpeg on PATH.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";

const parent = resolve("local/av-cache");
mkdirSync(parent, { recursive: true });
const cwd = mkdtempSync(resolve(parent, "fixture-"));
const ff = (...args: string[]) => execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", ...args], { cwd, windowsHide: true });
ff("-f", "lavfi", "-i", "testsrc2=duration=12:size=320x180:rate=20",
  "-f", "lavfi", "-i", "aevalsrc=0.7*sin(2*PI*880*t)*between(t\\,5\\,5.15):s=16000:d=12",
  "-vf", "negate=enable='gte(t,5)'", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-c:a", "aac", "-shortest", "clip.mp4");
ff("-i", "clip.mp4", "-vn", "-c:a", "libmp3lame", "tone.mp3");
ff("-i", "clip.mp4", "-vn", "-ac", "1", "-ar", "16000", "-t", "12", "tone.wav");
ff("-i", "tone.wav", "-ss", "3", "-t", "4", "segment.wav");
ff("-i", "tone.wav", "-ss", "4.75", "-t", "0.5", "detail.wav");
ff("-i", "clip.mp4", "-ss", "3", "-vf", "fps=4:start_time=0:round=near", "-frames:v", "16", "f%02d.png");
ff("-i", "tone.mp3", "-filter_complex", "showwavespic=s=704x140:colors=cyan", "-frames:v", "1", "wave.png");
ff("-i", "tone.mp3", "-filter_complex", "showspectrumpic=s=704x200:legend=0", "-frames:v", "1", "spectrum.png");

const pcm = ff("-i", "tone.wav", "-f", "s16le", "pipe:1");
const loud = Array.from({ length: pcm.length / 2 }, (_, i) => Math.abs(pcm.readInt16LE(2 * i)) > 6000);
assert(Math.abs(loud.indexOf(true) / 16000 - 5) < 0.01 && Math.abs(loud.lastIndexOf(true) / 16000 - 5.15) < 0.01);
const sample = (name: string) => ff("-i", name, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1")[3 * (30 * 320 + 235)];
assert(sample("f08.png") > 160 && sample("f09.png") < 100);
// Both recall questions use the upper right quadrant.
function quadrant(name: string) {
  const rgb = ff("-i", name, "-vf", "crop=160:90:160:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1");
  let yellow = 0, blue = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    if (rgb[i] > 160 && rgb[i + 1] > 160 && rgb[i + 2] < 100) yellow++;
    if (rgb[i] < 100 && rgb[i + 1] < 100 && rgb[i + 2] > 160) blue++;
  }
  return { yellow, blue };
}
const first = quadrant("f08.png"), second = quadrant("f09.png");
assert(second.yellow > 5 * first.yellow && first.blue > 5 * second.blue);
console.log(cwd);
