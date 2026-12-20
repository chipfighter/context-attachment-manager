import test from "node:test";
import assert from "node:assert/strict";
import { Meter, priceFrames, crossing, decompose } from "./eval-v20-ws-cost.ts";
import { wirePolicy } from "./eval-v20-wire-policy.ts";

test("a delta inherits input and the preceding call, a local refusal is not another upstream request", () => {
  const meter = new Meter();
  const action = (id: number) => ({ type: "function_call", call_id: "s" + id });
  const result = (id: number) => ({ type: "function_call_output", call_id: "s" + id,
    output: [{ type: "input_image", image_url: "x".repeat(3000) + id }] });
  const first = [action(1), result(1)];
  const next = [action(2), result(2)];
  const last = [action(3), result(3)];
  const row = { call: "s1", originals: 1, encoded: 64, decoded: 3120 };
  const start = { mode: "current", interrupted: false } as const;
  meter.accept({ ...start, row: { ...row, step: 1, kind: "full" }, call: first[0], items: first });
  meter.accept({ ...start, row: { ...row, call: "s2", step: 2, kind: "delta" }, call: next[0], items: next.slice(1) });
  meter.accept({ ...start, row: { ...row, call: "s3", step: 3, kind: "rollover", originals: 3, encoded: 177,
    refusedDelta: { encoded: 48, decoded: 3100 } }, call: last[0], items: [...first, ...next, ...last] });
  const [a,b,c] = meter.frames;
  assert(a.input.text < 7200);
  assert.equal(a.output, Math.ceil(Buffer.byteLength(JSON.stringify(next[0])) / 4));
  assert.equal(c.output, 0);
  assert.deepEqual(b.prefix, { text: a.input.text + a.output, images: 1 });
  assert.deepEqual(c.prefix, { text: b.input.text + b.output, images: 2 });
  const warm = priceFrames(meter.frames, 700, 0, 177)!;
  const cold = priceFrames(meter.frames, 700, 1)!;
  assert.equal(warm.requests, 3);
  assert.equal(warm.bytes, 305);
  assert.equal(warm.output, a.output + b.output);
  assert.equal(warm.input! - priceFrames(meter.frames, 0, 0)!.input!, 6 * 700);
  assert.equal(cold.cost! - warm.cost!, (c.prefix.text + 1400) * 19);
  assert.equal(priceFrames(meter.frames, 700, 0, 176), null);
});

test("the same number of images with a different URL invalidates the suffix", () => {
  const m = new Meter();
  for (const step of [1,2]) {
    const row = { call: "s" + step, originals: 1, encoded: 80, decoded: 120, step };
    m.accept({ mode: "native", interrupted: true, row: { ...row, kind: step === 1 ? "full" : "drop" },
      call: { type: "function_call" }, items: [{ image_url: "u" + step }, { text: "after" }] });
  }
  assert.deepEqual(m.frames[1].prefix, { text: 7000, images: 0 });
  assert.equal(crossing(10, -90), 0.1);
  assert.equal(crossing(-1, -2), null);
  assert.equal(crossing(0, 0), null);
  assert.deepEqual(decompose(200, -10, 1, 110), { volume: 200, miss: -190, generation: 100, cost: 110 });
  assert.throws(() => decompose(200, -10, 1, 109));
});

test("masked WS replays count inherited images once per request and exclude all probes", async () => {
  const native = new Meter(), current = new Meter(), bounded = new Meter();
  const r = await wirePolicy({ screens: 19, observe(event) {
    if (event.interrupted && event.mode !== "absolute") ({ native, current, bounded })[event.mode].accept(event);
  } });
  for (const [name,m] of Object.entries({ native, current, bounded })) {
    const arm = r.interrupted[name as "native"|"current"|"bounded"];
    assert.equal(m.frames.length, r.scene.steps);
    assert.equal(m.frames.reduce((n,f) => n + f.input.images, 0), arm.originalSteps);
    assert.equal(priceFrames(m.frames, 700, 0)!.bytes, arm.totalEncoded);
  }
  assert.equal(current.frames.filter(f => f.kind === "rollover").length, 1);
  assert.equal(bounded.frames.filter(f => f.kind === "rollover").length, 0);
  assert.equal(bounded.frames.at(-1)!.kind, "drop");
  assert(current.sameEnd(bounded));
});
