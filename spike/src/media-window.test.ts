import assert from "node:assert/strict";
import test from "node:test";
import { planWindow, type WindowGroup } from "../../plugin/src/core/media/window.ts";
import { replayWindow } from "../transport/media-window-fixture.ts";

const group = (n: number, confirmed = true): WindowGroup => ({ id: String(n), cost: 10, decoded: 4, confirmed });
const options = { policy: "batch", available: 100, decoded: 40, since: 6 } as const;
const six = Array.from({ length: 6 }, (_, i) => group(i + 1));

test("a full batch stays through text requests, retries and released locks until the next arrival boundary", () => {
  const groups: WindowGroup[] = six.map(g => ({ ...g, protected: g.id === "1" }));
  const wait = planWindow(groups, options);
  assert.deepEqual(wait.exit, []);
  assert.equal(wait.since, 6);
  groups.push(group(7, false));
  const before = structuredClone(groups);
  const result = planWindow(groups, options);
  assert.deepEqual(result, { keep: ["1", "5", "6", "7"], exit: ["2", "3", "4"],
    since: 3, reason: "batch", fits: true });
  assert.deepEqual(planWindow(groups, options), result);
  assert.deepEqual(groups, before);
  const active = [group(1), group(5), group(6), group(7)];
  let since = result.since;
  for (let n = 8; n <= 11; n++) {
    const next = planWindow([...active, group(n, false)], { ...options, since });
    assert.deepEqual(next.exit, n === 11 ? ["1", "5", "6", "7", "8"] : []);
    active.push(group(n));
    since = next.since;
  }
  assert.equal(since, 3);
});

test("a comparison reuses versions, never positions, and all fresh groups survive even under latest", () => {
  const pair = { ...group(8, false), cost: 20, decoded: 8 };
  const first = planWindow([...six, group(7, false), pair], options);
  assert.deepEqual(first.keep, ["5", "6", "7", "8"]);
  assert.equal(first.since, 4);
  const latest = planWindow([...six, group(7, false), pair], { ...options, policy: "latest" });
  assert.deepEqual(latest.keep, ["7", "8"]);
  assert.equal(latest.since, 2);
  const wider = planWindow([group(7), { ...pair, confirmed: true }, group(9, false)],
    { ...options, policy: "wide", since: latest.since });
  assert.deepEqual(wider.keep, ["7", "8", "9"]);
});

test("exact budgets keep locks and whole new actions or reject without advancing the checkpoint", () => {
  const groups = [{ ...group(1), protected: true }, group(2), group(3, false),
    { ...group(4, false), cost: 20, decoded: 8 }];
  const exact = { ...options, since: 2, available: 40, decoded: 16 };
  assert.deepEqual(planWindow(groups, exact), { keep: ["1", "3", "4"], exit: ["2"],
    reason: "capacity", fits: true, since: 4 });
  for (const [available, decoded, reason] of [[39, 16, "cost"], [40, 14, "decoded"], [39, 14, "both"]] as const) {
    assert.deepEqual(planWindow(groups, { ...exact, available, decoded }), {
      keep: ["1", "2", "3", "4"], exit: [], since: 2, reason, fits: false });
  }
  for (const confirmed of [false, true]) {
    const active = [...six, group(7, confirmed)];
    const limit = { ...options, available: 10, decoded: 4 };
    assert.deepEqual(planWindow(active, limit).keep, ["7"]);
    assert.equal(planWindow(active, { ...limit, decoded: 2 }).fits, false);
  }
});

test("emergency exits follow chronological order and reserve a whole next action only when feasible", () => {
  const groups = [group(1), { ...group(2), cost: 40 }, group(3), group(4, false)];
  const policy = "keep";
  const reserve = { cost: 10, decoded: 4 };
  const limit = { ...options, policy, since: 3, reserve } as const;
  assert.deepEqual(planWindow(groups, { ...limit, available: 70 }).exit, []);
  assert.deepEqual(planWindow(groups, { ...limit, available: 60 }).exit, ["1", "2"]);
  assert.deepEqual(planWindow(groups, { ...limit, decoded: 12 }).exit, ["1", "2"]);
  assert.deepEqual(planWindow(groups, { ...limit, available: 60, reserve: { cost: 51, decoded: 4 } }).exit, ["1"]);
  assert.deepEqual(planWindow(groups, { ...limit, available: 50 }).keep, ["3", "4"]);
});

test("a long turn under repeated 64 MiB pressure preserves locked and new groups across every exit", () => {
  const mib = 1024 ** 2;
  const pinned = { ...group(1), decoded: 8 * mib, protected: true };
  const reserve = { cost: 10, decoded: 12 * mib };
  let active: WindowGroup[] = [pinned], since = 1;
  for (let n = 2; n <= 60; n++) {
    const fresh = { ...group(n, false), decoded: 12 * mib };
    const plan = planWindow([...active, fresh], { policy: "keep", available: 1000, decoded: 64 * mib, since, reserve });
    assert(plan.fits);
    assert.equal(plan.since, n);
    assert.deepEqual(plan.exit, n >= 6 && n % 2 === 0 ? [String(n - 4), String(n - 3)] : []);
    assert.equal(plan.keep[0], pinned.id);
    assert.equal(plan.keep.at(-1), fresh.id);
    active = [...active.filter(g => plan.keep.includes(g.id)), { ...fresh, confirmed: true }];
    assert(active.reduce((sum, g) => sum + g.decoded, 0) <= 64 * mib);
    since = plan.since;
  }
});

test("ambiguous positions or unsafe prices cannot authorize exits", () => {
  for (const groups of [[...six, group(1, false)], [...six, { ...group(7, false), cost: -1 }],
    [...six, { ...group(7, false), decoded: NaN }]]) {
    const plan = planWindow(groups, options);
    assert.equal(plan.fits, false);
    assert.deepEqual(plan.exit, []);
  }
});

test("four policies replay identical short and long turns, including five ordered recalls", () => {
  const short = replayWindow(8, 48), long = replayWindow(60, 48);
  assert.deepEqual(short.map(s => s.repeats), [56, 44, 56, 7]);
  assert.deepEqual(long.map(s => [s.policy, s.rotations, s.repeats]), [
    ["keep", 0, 3820], ["batch", 14, 995], ["wide", 7, 1203], ["latest", 54, 614],
  ]);
  for (const s of short) assert.deepEqual([s.requests, s.first], [15, 8]);
  for (const s of long) assert.deepEqual([s.requests, s.first], [119, 65]);
  assert.equal(short[0].json, short[2].json);
  assert.equal(short[0].zstd, short[2].zstd);
  const [all, six, ten, latest] = long;
  assert(all.json > ten.json && ten.json > six.json && six.json > latest.json);
  assert.equal(six.peakDecoded, 15 * 48 * 3);
  assert.equal(ten.peakDecoded, 19 * 48 * 3);
  assert.equal(latest.peakDecoded, 11 * 48 * 3);
});
