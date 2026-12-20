import assert from "node:assert/strict";
import test from "node:test";
import { canSync, compare, flat, simulate, type Scene } from "./eval-v20-timing.ts";
import { groups, single } from "./eval-v20-timing-report.ts";

test("same initial choice regardless of endpoint, first change and cumulative payback differ", () => {
  const { first, payback, final, b } = compare({ steps: single() }, "early");
  assert.equal(first?.delta, 1260);
  assert.equal(payback, 3);
  assert.equal(final, -6580);
  assert.equal(b.rows[1].reason, "placeholder");
  assert.equal(b.rows[1].first, 3);
  for (const steps of [single(300, 1), single(300, 9, [2]), single(300, 9, [9])])
    assert.deepEqual(simulate({ steps }, "early").rows.slice(0, 2), b.rows.slice(0, 2));
  assert.deepEqual(simulate({ steps: single() }, "v019").rows, b.rows);
  assert.equal(compare({ steps: single(300, 0) }, "early").first, null);
  assert.equal(compare({ steps: single() }, "compact").first, null);
  assert.equal(compare({ steps: single() }, "delay").first?.step, 2);
  assert.equal(compare({ steps: single() }, "five").first?.step, 6);
  for (const text of [3000, 30000]) assert.equal(compare({ steps: single(text) }, "early").payback, null);
});

test("only demand-driven recalls can disappear, and a late recall can reverse payback", () => {
  const steps = single(300, 9, [9]);
  const need = compare({ steps }, "early");
  assert.equal(need.payback, 3);
  assert.equal(need.final, 4390);
  assert.equal(need.a.total.recalls, 0);
  assert.equal(need.b.total.recalls, 1);
  const fixed = compare({ steps, fixedCalls: true }, "early");
  assert.equal(fixed.a.total.recalls, 1);
  assert.equal(fixed.b.total.recalls, 1);
  const twice = simulate({ steps: single(300, 9, [8, 9]) }, "early");
  assert.equal(twice.total.recalls, 2);
  assert.equal(twice.rows.at(-2)?.reason, "placeholder");
});

test("compaction may be earlier, extra or absent, depending on which history the host counts", () => {
  function boundaries(limit: number, raw = false) {
    const { a, b } = compare({ steps: single(300, 14), compact: { limit, raw, keep: 1 } }, "early");
    return [a, b].map(run => run.rows.filter(r => r.kind === "compact").map(r => r.step));
  }
  assert.deepEqual(boundaries(2800), [[8], [13]]);
  assert.deepEqual(boundaries(2400), [[6, 11], [11]]);
  assert.deepEqual(boundaries(5000), [[], []]);
  assert.deepEqual(boundaries(2800, true), [[8], [8]]);
});

test("interruption charges usage but cannot commit a snapshot or retire a group", () => {
  const scene = { steps: single(), compact: { at: [3, 6], interrupt: 3, keep: 1 } };
  const { a, b, first } = compare(scene, "compact");
  assert.equal(first?.step, 6);
  assert.equal(b.total.compactions, 2);
  assert.equal(b.total.incomplete, 1);
  const [failed, done] = b.rows.filter(r => r.kind === "compact");
  assert.equal(failed.completedAt, null);
  assert.ok(failed.cost! > 0);
  assert.deepEqual([done.completedAt, done.retainedFrom, done.retainedTo], [6, 5, 5]);
  assert.equal(b.rows[8].reason, "summary");
  assert.equal(b.rows[8].first, a.rows[8].first);
  assert.deepEqual(b.changes.map(c => c.step), [6]);
});

test("same-turn batches, pressure, full replay on disconnect and reverse cross-batch recall", () => {
  const shots = simulate({ steps: groups(30, 1), screenshots: true }, "v019");
  assert.deepEqual(shots.changes.map(c => [c.step, c.groups.length]), [[14, 10], [24, 10]]);
  const steps = [...groups(5, 10), { text: 200, look: [3, 0] }];
  const scene = { steps, incremental: true, retryAt: 3 };
  assert.equal(compare({ ...scene, pressure: 10 }, "pressure", "v019").first, null);
  const { a, b, final } = compare({ ...scene, pressure: 20 }, "pressure", "v019");
  assert.equal(a.changes.length, 5);
  assert.equal(b.changes.length, 2);
  assert.deepEqual(b.fetched, [[5, [3, 0]]]);
  assert.equal(b.total.failed, 1);
  assert.equal(b.total.retries, 1);
  assert.equal(b.rows[3].input, b.rows[4].input);
  assert.ok(b.rows[3].bytes! < b.rows[4].bytes!);
  assert.ok(final! > 0);
});

test("no extra removal on temporary, later, unknown or unreconstructable changes, cold misses or retries", () => {
  const steps = groups(3, 2);
  const edit: Scene["edit"] = { position: "before", basis: "saved", at: 2 };
  const skipped: Scene[] = [
    { steps }, { steps, coldAt: 2 }, { steps, retryAt: 2 },
    { steps, edit: { ...edit, position: "after" } },
    ...(["temporary", "unknown", "unreconstructed"] as const).map(basis => ({ steps, edit: { ...edit, basis } })),
  ];
  for (const scene of skipped) assert.equal(compare(scene, "sync").first, null);
  const { a, b } = compare({ steps, edit }, "sync");
  // The later failure cannot invalidate a persistent change that was
  // already required on the initial attempt. Neither can it trigger one.
  const retry=simulate({steps,edit,retryAt:2},"sync");
  assert.deepEqual(retry.changes,b.changes);
  assert.equal(retry.rows[2].input,b.rows[2].input);
  assert.equal(retry.rows[3].input,b.rows[2].input);
  assert.deepEqual(b.changes, [{ step: 2, groups: [0, 1], forced: false }]);
  assert.equal(a.rows[2].first, b.rows[2].first);
  const tools = { id: "tool", kind: "tools" as const, tokens: 10 };
  const before = [tools, { ...tools, id: "old" }, tools];
  assert.equal(canSync(before, [tools, tools, tools], [{ ...tools, id: "new" }], 2, true), false);
});

test("hard limits respect first sends and protected groups, while a price tier never forces removal", () => {
  const steps = single(300, 1);
  for (const limits of [{ context: 1650 }, { bytes: 18000 }]) {
    const run = simulate({ steps, ...limits }, "keep");
    assert.equal(run.failure, null);
    assert.deepEqual(run.changes, [{ step: 1, groups: [0], forced: true }]);
    for (const guard of [undefined, "active", "manual", "fixed", "unrecoverable", "incomplete"] as const) {
      const scene = { steps: [{ ...steps[0], guard }, steps[1]], ...limits };
      const result = compare(scene, "early");
      assert.equal(result.b.changes.length, 0);
      assert.equal(result.b.failure, "context" in limits ? "context" : "bytes");
      assert.equal(result.final, null);
    }
  }
  assert.equal(simulate({ steps: groups(1, 10), context: 5000 }, "early").rows.length, 0);
  const tiered = simulate({ steps, rates: { ...flat, above: { limit: 1709, mode: "whole", prices: flat.base } } }, "keep");
  assert.equal(tiered.rows[1].tier, "whole");
  assert.equal(tiered.changes.length, 0);
});
