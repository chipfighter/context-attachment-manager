// node spike/transport/media-window-fixture.ts
// Offline synthetic HTTP bodies only. No host, cache model, files or network.
import assert from "node:assert/strict";
import { zstdCompressSync } from "node:zlib";
import { planWindow, type WindowGroup } from "../../plugin/src/core/media/window.ts";

// Deterministic high entropy PCM16, mono at 16 kHz.
function wave(seed: number, frames: number) {
  const data = Buffer.alloc(44 + frames * 2);
  data.write("RIFF"); data.writeUInt32LE(data.length - 8, 4); data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(16000, 24); data.writeUInt32LE(32000, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write("data", 36); data.writeUInt32LE(data.length - 44, 40);
  for (let i = 44; i < data.length; i += 2) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data.writeUInt16LE(seed & 65535, i);
  }
  return data;
}

export function replayWindow(count: 8 | 60, frames = 80000) {
  const takes = Array.from({ length: count }, (_, i) => wave(i + 1, frames));
  const actions = takes.map((take, i) => {
    const id = String(i + 1);
    // In the long turn, ask to hear an early version again alongside
    // the current one just after the first six-to-two rotation and every 12 thereafter.
    const clips = count === 60 && i % 12 === 7 ? [takes[i - 7], take] : [take];
    const result = { type: "custom_tool_call_output", call_id: id };
    const reference = JSON.stringify({ ...result, output: "Reference " + id });
    const output = clips.map(b => ({ type: "input_audio", audio_url: "data:audio/wav;base64," + b.toString("base64") }));
    const full = JSON.stringify({ ...result, output });
    const decoded = clips.length * Math.max(take.length, 2 * Math.ceil(frames * 24000 / 16000));
    const group = { id, confirmed: false, protected: clips.length > 1,
      cost: Buffer.byteLength(full) - Buffer.byteLength(reference), decoded };
    return { group, clips, reference, full };
  });
  const policies = ["keep", "batch", "wide", "latest"] as const;
  return policies.map(policy => {
    let active: WindowGroup[] = [], since = 0, rotations = 0, repeats = 0, first = 0;
    let json = 0, zstd = 0, peakJson = 0, peakZstd = 0, peakDecoded = 0;
    const input: string[] = [];
    for (const [i, action] of actions.entries()) {
      active.push(action.group);
      input.push(action.reference);
      for (const text of i === count - 1 ? [false] : [false, true]) {
        if (text) input.push(JSON.stringify({ type: "custom_tool_call_output", call_id: "edit_" + i, output: "OK" }));
        const options = { policy, since, available: 256 * 1024 ** 2, decoded: 64 * 1024 ** 2 };
        const plan = planWindow(active, options);
        assert(plan.fits && plan.keep.includes(action.group.id));
        if (text) assert.deepEqual(plan.exit, []);
        if (plan.exit.length) rotations++;
        for (const id of plan.exit) input[2 * (Number(id) - 1)] = actions[Number(id) - 1].reference;
        input[2 * i] = action.full;
        active = active.filter(g => plan.keep.includes(g.id)).map(g => ({ ...g, confirmed: true }));
        since = plan.since;
        for (let j = 0; j <= i; j++) {
          const entry = actions[j];
          if (!plan.keep.includes(entry.group.id)) {
            assert.equal(input[2 * j], entry.reference);
            continue;
          }
          assert.equal(input[2 * j], entry.full);
          if (text || j < i) repeats += entry.clips.length;
          else {
            const parts = JSON.parse(input[2 * j]).output;
            assert.deepEqual(parts.map((p: { audio_url: string }) => Buffer.from(p.audio_url.split(",")[1], "base64")),
              entry.clips);
            first += parts.length;
          }
        }
        const body = Buffer.from('{"input":[' + input.join(",") + "]}");
        const wire = zstdCompressSync(body).length;
        json += body.length;
        zstd += wire;
        peakJson = Math.max(peakJson, body.length);
        peakZstd = Math.max(peakZstd, wire);
        peakDecoded = Math.max(peakDecoded, active.reduce((n, g) => n + g.decoded, 0));
      }
    }
    return { policy, requests: input.length, first, repeats, rotations, json, zstd, peakJson, peakZstd, peakDecoded };
  });
}

if (import.meta.main) {
  assert.equal(process.argv.length, 2);
  console.log(JSON.stringify({ zstdVersion: process.versions.zstd, cachedTokens: null,
    eight: replayWindow(8), sixty: replayWindow(60) }, null, 2));
}
