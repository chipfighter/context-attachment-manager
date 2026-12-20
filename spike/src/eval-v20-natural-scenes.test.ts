import assert from "node:assert/strict";
import test from "node:test";
import { naturalScenes } from "./eval-v20-natural-scenes.ts";
import { script } from "./eval-v20-tight-scenes.ts";

test("independent first turns include both intermittent and continuous work", () => {
  assert.equal(new Set(naturalScenes.map(s => s.name)).size, naturalScenes.length);
  assert.equal(new Set(naturalScenes.map(s => s.seed)).size, naturalScenes.length);
  assert(naturalScenes.some(s => !s.drops.length));
  assert(naturalScenes.some(s => s.drops.length === 1));
  assert(naturalScenes.some(s => s.drops.length >= 4));
  assert(naturalScenes.some(s => s.drops.includes("log" + s.count)));
});

for (const job of naturalScenes) test(job.name + " has ordered drops and room for text and any one group", () => {
  assert(job.count >= 3 && job.count <= 12);
  assert(!job.pairs.includes(1) && job.count + job.pairs.length < 15);
  for (const at of [...job.pairs, ...Object.keys(job.logs).map(Number)]) {
    assert(Number.isInteger(at) && at >= 1 && at <= job.count);
  }
  const steps = script({ ...job, features: true, limitsKiB: [job.kib] });
  const ids = steps.map(s => s.call.call_id);
  assert.deepEqual(ids, Array.from({ length: job.count }, (_, i) => i + 1).flatMap(n =>
    job.logs[n] ? ["s" + n, "log" + n] : ["s" + n]));
  assert(!job.drops.includes(ids[0]));
  assert.deepEqual(ids.filter(id => job.drops.includes(id)), job.drops);
  const groups: number[] = [];
  for (const { call, result } of steps) {
    assert.equal(call.call_id, result.call_id);
    if (call.name === "inspect_layout") {
      assert.equal(result.output.trimEnd().split("\n").length, job.logs[Number(call.call_id.slice(3))]);
      continue;
    }
    const n = groups.length + 1;
    assert.equal(result.output.length, job.pairs.includes(n) ? 2 : 1);
    const sizes = result.output.map((part: { image_url: string }) => {
      const data = Buffer.from(part.image_url.split(",")[1], "base64");
      return data.readUInt32BE(16) + "x" + data.readUInt32BE(20);
    });
    assert.equal(new Set(sizes).size, sizes.length);
    groups.push(Buffer.byteLength(JSON.stringify(result.output)));
  }
  // Budget the complete fixture including every reply and feature line, plus
  // 24 KiB for framing and instructions. This is not a measured WS payload.
  const fixture = { prompt: job.prompt, steps };
  const reserve = 24 * 1024;
  const full = Buffer.byteLength(JSON.stringify(fixture)) + reserve;
  const text = Buffer.byteLength(JSON.stringify(fixture, (k, v) => k === "image_url" ? "" : v)) + reserve;
  assert(full <= 2048 * 1024, "fixture too large: " + full);
  assert(text + Math.max(...groups) <= job.kib * 1024, "text plus group: " + (text + Math.max(...groups)));
  assert(full > job.kib * 1024, "fixture lacks size pressure");
});
