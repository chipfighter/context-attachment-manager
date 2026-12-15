// Offline study only. Never omit or fetch an original from these hints.
import { decodePng, type DecodedPng } from "../../plugin/src/core/png.ts";
import { shrink } from "../../plugin/src/core/thumbnail.ts";

export type Frame = { id: string; bytes: Buffer | null };
export type Hints = { changes: string[]; hues: { color: string; ids: string[] }[] };

// Reference method: largest two changes in 96px previews relative to the
// typical change. Keep both sides. A popup can easily overshadow a small icon.
function transitions(previews: Buffer[], frames: Frame[]) {
  const changes = previews.slice(1).map((pixels, i) => {
    let sum = 0;
    const prev = previews[i];
    for (let j = 0; j < pixels.length; j += 4) {
      sum += Math.max(Math.abs(pixels[j] - prev[j]), Math.abs(pixels[j+1] - prev[j+1]), Math.abs(pixels[j+2] - prev[j+2]));
    }
    return { at: i, delta: sum / (pixels.length / 4) };
  }).sort((a,b) => b.delta - a.delta);
  const threshold = Math.max(0.05, 3 * changes[Math.floor(changes.length / 2)].delta);
  const selected = new Set(changes.slice(0,2).filter(c => c.delta > threshold).flatMap(c => [c.at,c.at+1]));
  return frames.filter((_, i) => selected.has(i)).map(f => f.id);
}

// A rare color within a region need not be rare across the screen. Count
// opaque, saturated pixels at full resolution before averaging small marks away.
const palette = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink"];
function hue(r: number, g: number, b: number) {
  const high = Math.max(r,g,b), span = high - Math.min(r,g,b);
  if (span < 64 || high < 96) return -1;
  const h = ((high === r ? (g-b)/span : high === g ? (b-r)/span+2 : (r-g)/span+4) * 60 + 360) % 360;
  return h < 15 || h >= 345 ? 0 : h < 45 ? 1 : h < 75 ? 2 : h < 165 ? 3 : h < 195 ? 4 : h < 255 ? 5 : h < 285 ? 6 : 7;
}

function countColors({width,height,pixels}: DecodedPng) {
  const counts = new Uint32Array(64 * palette.length);
  for (let y=0; y<height; y++) {
    const row = Math.floor(8*y/height)*8;
    for (let x=0; x<width; x++) {
      const j = (y*width+x)*4;
      if (pixels[j+3] < 240) continue;
      const c = hue(pixels[j],pixels[j+1],pixels[j+2]);
      if (c >= 0) counts[c * 64 + row + Math.floor(8*x/width)]++;
    }
  }
  return counts;
}

export function visualHints(frames: Frame[]): Hints {
  const none = { changes: [], hues: [] };
  if (frames.length < 6 || frames.length > 100 || new Set(frames.map(f=>f.id)).size !== frames.length) return none;
  const previews: Buffer[] = [], counts: Uint32Array[] = [];
  let size = "";
  for (const {bytes} of frames) {
    if (!bytes || bytes.length < 33 || bytes.length > 8 * 1024**2 || bytes.toString("ascii",12,16) !== "IHDR") return none;
    const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
    if (!w || !h || w*h > 4_000_000 || w*h*frames.length > 40_000_000) return none;
    if (size && size !== w+"x"+h) return none;
    size = w+"x"+h;
    try {
      const decoded = decodePng(bytes);
      previews.push(shrink(w,h,decoded.pixels,96).pixels);
      counts.push(countColors(decoded));
    } catch { return none; }
  }
  const limit = Math.min(4, Math.floor(frames.length / 4));
  const hues = palette.flatMap((color,c) => {
    const hits = new Set<number>();
    for (let cell = c * 64; cell < (c+1) * 64; cell++) {
      const seen = counts.flatMap((row,i) => row[cell] >= 8 ? [i] : []);
      if (seen.length <= limit) for (const i of seen) hits.add(i);
    }
    if (!hits.size || hits.size > limit) return [];
    return [{ color, ids: frames.filter((_,i)=>hits.has(i)).map(f=>f.id) }];
  });
  return { changes: transitions(previews,frames), hues };
}
