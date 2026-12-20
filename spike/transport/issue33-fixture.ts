// The same deterministic PNGs and tool timeline drive both #33 replays.
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { png } from "../src/testkit.ts";

export type Image = { step: number; bytes: number; height?: number; version?: number };
type Item = Record<string, any>;

export const schedule = [345, 332, 331, 274, 273, 272, 256, 69].map((n, i) => ({
  step: 427 - n, bytes: Math.round([2.80, 2.99, 3.08, 2.35, 2.38, 2.24, 2.25, 3.36][i] * 1e6),
}));

// Reproducible high entropy RGB, padded to the exact Base64 length with one small
// private ancillary chunk just before IEND. Each full PNG is valid and unique.
function fixture({ step, bytes, height: sameHeight }: Image) {
  const target = bytes * 3 / 4;
  const width = 900;
  const height = sameHeight ?? Math.floor((target - 4096) / (3 * width + 1));
  let state = 0x2545f491 ^ (sameHeight ? 0 : step);
  function next() { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state & 255; }
  const base = png(width, height, (x, y) => sameHeight && x < 32 && y < 32
    ? [step & 255, step >>> 8, 128] : [next(), next(), next()]);
  if (sameHeight) return { type: "input_image", image_url: "data:image/png;base64," + base.toString("base64") };
  const chunk = Buffer.alloc(target - base.length);
  chunk.writeUInt32BE(chunk.length - 12);
  chunk.write("caMb", 4);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const data = Buffer.concat([base.subarray(0, -12), chunk, base.subarray(-12)]).toString("base64");
  assert.equal(data.length, bytes);
  return { type: "input_image", image_url: "data:image/png;base64," + data };
}

// Same background and geometry. Only a 32px square changes per revision.
export const uniform = () => schedule.map(s => {
  const item = { ...s, height: 744 };
  return { ...item, bytes: fixture(item).image_url.split(",")[1].length };
});

// Three genuine multi-image tool outputs, retaining the same eight originals.
export const packs = () => uniform().map((s,i)=>({
  ...s,version:s.step,step:schedule[i<2?0:i<6?3:7].step,
}));

export function itemsAt(t: number, schedule: Image[]): Item[] {
  if (!t) return [{ type: "message", role: "user", content: [{ type: "input_text", text: "Create an animation." }] }];
  const call_id = "call_" + t, incoming = schedule.filter(g => g.step === t);
  return [
    { type: "custom_tool_call", call_id, name: "exec", input: incoming.length ? "generatedImage(await tools.image_gen__imagegen({}))" : "text('render')" },
    { type: "custom_tool_call_output", call_id, output: incoming.length ? incoming.map(v => fixture({...v,step:v.version??v.step})) : [{ type: "input_text", text: "frame " + t }] },
  ];
}
