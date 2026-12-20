import assert from "node:assert/strict";
import test from "node:test";
import { ledger, type LedgerEvent, type Rates } from "./eval-v20-ledger.ts";

const event: LedgerEvent = {
  attemptId: "private-attempt", responseId: "private-response", source: "server",
  step: 0, status: "completed", input: 100, cached: 0, write: 10, output: 5,
};
const rates: Rates = {
  version: 1, base: { plain: 8, cached: 1, write: 10, output: 40 },
  above: { limit: 100, mode: "whole", prices: { plain: 16, cached: 2, write: 20, output: 60 } },
};

test("one terminal usage per response, including zero hits, retry, failed attempt and compaction", () => {
  const extra = { ...event, private: "sensitive" };
  const result = ledger([
    { ...event, responseId: undefined, cached: undefined }, extra, { ...extra, attemptId: "also-private" },
    { ...event, step: 1, attemptId: "2", responseId: undefined, status: "failed" },
    { ...event, step: 1, attemptId: "3", responseId: "a", input: 300, cached: 230, retry: true },
    { ...event, step: 2, attemptId: "4", responseId: "b", kind: "compact", completedAt: 3 },
  ], rates);
  const { rows, total } = result;
  assert.equal(total.requests, 4);
  assert.equal(total.retries, 1);
  assert.equal(total.failed, 1);
  assert.equal(total.compactions, 1);
  assert.equal(rows[3].completedAt, 3);
  assert.equal(total.hitRate, 230 / 600);
  assert.equal(total.uncached, 370);
  assert.equal(total.cost, 3 * (90 * 8 + 10 * 10 + 5 * 40) + 60 * 16 + 230 * 2 + 10 * 20 + 5 * 60);
  assert.doesNotMatch(JSON.stringify(result), /private|sensitive|attemptId|responseId/);
});

test("missing counters and interrupted calls stay unknown, with coverage and cause", () => {
  const result = ledger([event, { ...event, attemptId: "b", responseId: undefined, kind: "compact",
    status: "incomplete", input: null, cached: undefined, write: null, output: undefined }], rates);
  assert.equal(result.rows[1].missing, "incomplete");
  assert.equal(result.total.incomplete, 1);
  assert.equal(result.total.coverage.cached, 1);
  for (const k of ["input", "cached", "uncached", "output", "hitRate", "cost"] as const)
    assert.equal(result.total[k], null);
  const { total } = ledger([{ ...event, write: undefined }], rates);
  assert.equal(total.hitRate, 0);
  assert.equal(total.cost, null);
  assert.equal(ledger([event]).total.cost, null);
  assert.equal(ledger([]).total.hitRate, null);
});

test("threshold applies to each response, including output on whole-request repricing", () => {
  const events = [99, 100, 101].map(input => ({ ...event, attemptId: String(input),
    responseId: undefined, input, cached: 20 }));
  const whole = ledger(events, rates);
  const at = 70 * 8 + 20 + 10 * 10 + 5 * 40;
  assert.deepEqual(whole.rows.map(r => r.tier), ["base", "base", "whole"]);
  assert.deepEqual(whole.rows.map(r => r.cost), [at - 8, at, 71 * 16 + 40 + 200 + 300]);
  const split = ledger(events, { ...rates, above: { ...rates.above!, mode: "split" } });
  assert.equal(split.total.cost, 3 * at - 8 + 16);
  assert.equal(ledger(events, { ...rates, above: undefined }).total.cost, 3 * at);
});

test("reject conflicting observations, mixed evidence, invalid counts and untrusted categories", () => {
  for (const patch of [{ input: 10.1 }, { cached: 91 }, { write: -1 }, { output: NaN },
    { step: Infinity }, { attemptId: "" }, { reason: "private" }, { source: "private" }])
    assert.throws(() => ledger([{ ...event, ...patch } as LedgerEvent]), e => !String(e).includes("private"));
  assert.throws(() => ledger([event, { ...event, cached: 1 }]));
  assert.throws(() => ledger([event, { ...event, attemptId: "x", responseId: "y", source: "estimate" }]));
});
