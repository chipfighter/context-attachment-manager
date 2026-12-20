import assert from "node:assert/strict";
import test from "node:test";
import { sessionPeaks } from "./eval-v20-session-peaks.ts";

function sample(position = "before") {
  const row = (turn: string, cost: number, label = turn, images: string[] = []) =>
    ({ turn, label, images, cost, input: cost, cached: cost, output: 0 });
  const evidence = { checked: 3, checkedLogs: 1, logs: 0 };
  const native = { ...evidence, logReads: 0, total: { cost: 85, requests: 5, recalls: 0 }, rows: [
    row("work", 10, "start"), row("work", 20, "s1"), row("follow1", 5), row("follow2", 10),
    row("follow3", 40, "follow3", ["s1"]),
  ] };
  const cam = { ...evidence, logReads: 1, total: { cost: 122, requests: 7, recalls: 2 }, rows: [
    row("work", 10, "start"), row("work", 20, "s1"), row("follow1", 15), row("follow1", 18, "recall", ["fetch1"]),
    row("follow2", 10), row("follow2", 9, "recall", ["fetch1"]), row("follow3", 40),
  ] };
  return { build: "test", http: false, noReader: false,
    simulation: { prices: { plain: 20, cached: 1, write: 20, output: 100 } },
    runs: [{ name: "demo", profile: "hot", position, turns: 4, withdrawn: ["follow3"], native, cam }] };
}

test("matches positions by key and charges tool results to the user turn, including both recall kinds", () => {
  const old = sample();
  old.runs.push(sample("after").runs[0]);
  const current = structuredClone(old);
  current.runs.reverse();
  const cam = current.runs[0].cam;
  cam.rows[3].input = cam.rows[3].cached = cam.rows[3].cost = 30;
  cam.total.cost += 12;
  const [r] = sessionPeaks(old, current).runs;
  assert.equal(r.position, "after");
  assert.equal(r.native.withdrawnImages, 1);
  assert.equal(r.new.withdrawnImages, 0);
  assert.equal(r.new.withdrawnCost, 40);
  assert.equal(r.new.imageFetches, 1);
  assert.equal(r.new.logReads, 1);
  assert.deepEqual(r.old.peak, { turn: "follow3", cost: 40 });
  assert.deepEqual(r.old.peakOther, { turn: "follow1", cost: 33 });
  assert.deepEqual(r.new.peak, { turn: "follow1", cost: 45 });
  assert.deepEqual(r.new.peakDelta, { turn: "follow1", cost: 40 });
  assert.deepEqual(r.worstStop,{turn:"follow1",previousPaid:63,paid:75,cost:12});
  assert.deepEqual(r.new.peakRequest, { turn: "follow3", label: "follow3", cost: 40 });
});

test("rejects mismatched runs, altered requests, incomplete checks and inconsistent bills", () => {
  assert.throws(() => sessionPeaks(sample(), sample("after")), /Unmatched run/);
  type Run = ReturnType<typeof sample>["runs"][number];
  const changes: ((run: Run) => void)[] = [
    r => r.native.rows[1].images.push("s1"),
    r => r.cam.rows[1].label = "t9",
    r => r.cam.rows[1].cost++,
    r => r.cam.total.cost--,
    r => r.cam.logReads++,
    r => r.cam.checked--,
    r => r.cam.checkedLogs--,
    r => r.cam.rows.at(-1)!.images.push("s1"),
    r => r.cam.rows.splice(0),
  ];
  for (const change of changes) {
    const current = sample();
    change(current.runs[0]);
    assert.throws(() => sessionPeaks(sample(), current), assert.AssertionError);
  }
});
