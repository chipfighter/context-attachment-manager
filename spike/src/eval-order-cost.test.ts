import assert from "node:assert/strict";
import test from "node:test";
import { compareCosts } from "./eval-order-cost.ts";

function row(step: string, ms = 10, calls = [[100, 90, 5]], ids: number[][] = []) {
  const usage = calls.map(([inputTokens, cachedInputTokens, outputTokens]) =>
    ({ inputTokens, cachedInputTokens, outputTokens, privateField: "secret" }));
  const sum = (i: number) => calls.reduce((n, u) => n + u[i], 0);
  return {
    step, ms, usage, requests: calls.length, ids, retries: 0, plain: "secret", labels: [["secret", 1]],
    input: sum(0), cached: sum(1), uncached: sum(0) - sum(1), output: sum(2),
  };
}

const regular = () => ["batch1", "batch2", "batch3", "text", "order", "twins",
  "ambiguous", "position", "absent", "unrelated"].map(name => row(name));

test("CAM minus stock reconciles across uploads, follow-up starts and continuations", () => {
  const stock = regular(), cam = regular();
  cam[0] = row("batch1", 20, [[100, 50, 20]]);
  cam[1] = row("batch2", 8, [[60, 55, 7]]);
  // Two further requests but only one recorded fetch. Stock also continues
  // on a different turn, without fetching images.
  cam[4] = row("order", 70, [[60, 55, 3], [61, 58, 8], [120, 60, 5]], [[1, 2]]);
  stock[5] = row("twins", 12, [[100, 90, 5], [101, 99, 3]]);
  stock[5].retries = 1;
  const report = compareCosts(stock, cam);
  assert.deepEqual(report.total.delta, {
    input: 0, cached: -91, uncached: 91, output: 25, requests: 1, ms: 66,
    retries: -1, fetches: 1, picturesRequested: 2,
  });
  const { firstUpload, laterUploads, followUps, followUpFirst,
    followUpLaterWithFetch, followUpLaterWithoutFetch } = report;
  assert.equal(firstUpload.delta.uncached, 40);
  assert.equal(laterUploads.delta.uncached, -5);
  assert.equal(followUps.delta.ms, 58);
  assert.equal(followUpFirst.delta.uncached, -5);
  assert.equal(followUpLaterWithFetch.delta.uncached, 63);
  assert.equal(followUpLaterWithoutFetch.delta.uncached, -2);
  assert.equal("ms" in followUpFirst.cam, false);
  for (const key of ["input", "cached", "uncached", "output", "requests"] as const) {
    for (const side of ["stock", "cam", "delta"] as const) {
      const parts = [firstUpload, laterUploads, followUpFirst, followUpLaterWithFetch, followUpLaterWithoutFetch];
      assert.equal(parts.reduce((n, part) => n + part[side][key], 0), report.total[side][key]);
    }
  }
  const order = report.turns[4];
  assert.equal(order.delta.ms, 60);
  assert.equal(order.delta.uncached, 58);
  assert.equal(order.first?.delta.uncached, -5);
  assert.equal(order.later?.delta.uncached, 63);
  assert.equal(order.cam.fetches, 1);
  assert.equal(order.cam.requests, 3);
  assert.doesNotMatch(JSON.stringify(report), /secret|privateField|labels|plain|\bids\b/);
});

test("excludes compaction time and usage, supports the revision and five-batch runs", () => {
  const compact = regular();
  compact.splice(4, 0, row("compact", 999, [[0, 0, 0]]));
  const report = compareCosts(compact, compact);
  assert.equal(report.compactionExcluded, true);
  assert.equal(report.total.cam.ms, 100);
  assert.equal(report.total.cam.requests, 10);
  assert.equal(report.turns.length, 10);
  const revisions = [...regular().slice(0, 4), row("unspecified"), row("middle"), row("last-first"), row("unrelated")];
  assert.equal(compareCosts(revisions, revisions).followUps.cam.requests, 5);
  const large = regular();
  large.splice(3, 0, row("batch4"), row("batch5"));
  assert.equal(compareCosts(large, large).laterUploads.stock.requests, 4);
});

test("rejects incomplete, mismatched or untrusted step names even if both sides agree", () => {
  const rows = regular();
  assert.throws(() => compareCosts(rows, rows.slice(0, -1)));
  rows.splice(5, 1);
  assert.throws(() => compareCosts(rows, rows));
  const bad = regular();
  bad[1].step = "batch2 secret";
  assert.throws(() => compareCosts(bad, bad), error => !String(error).includes("secret"));
  assert.throws(() => compareCosts(regular(), regular().reverse()));
});

test("rejects missing, inconsistent or nonnumeric counters before producing a report", () => {
  for (const change of [
    { requests: 2 }, { usage: [] }, { input: 101 }, { cached: 91 }, { output: 6 },
    { uncached: 11 }, { ms: -1 }, { retries: "secret" }, { ids: ["secret"] },
    row("order", 10, [[10, 11, 1]]), row("order", 10, [[10, 0, 0.2]]),
  ]) {
    const bad = regular();
    Object.assign(bad[4], change);
    assert.throws(() => compareCosts(regular(), bad));
  }
});
