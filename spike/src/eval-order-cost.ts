// Offline. Pass paired eval-order-acceptance run directories in report order.
// All deltas are CAM minus stock. No price or causal model is applied.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const regular = ["order", "twins", "ambiguous", "position", "absent", "unrelated"];
const revisions = ["unspecified", "middle", "last-first", "unrelated"];
const batches = ["batch1", "batch2", "batch3", "batch4", "batch5"];
const requestZero = { input: 0, cached: 0, uncached: 0, output: 0, requests: 0 };
const turnZero = { ...requestZero, ms: 0, retries: 0, fetches: 0, picturesRequested: 0 };
type Request = typeof requestZero;
type Row = Request & {
  step: string;
  ms: number;
  retries: number;
  ids: number[][];
  usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number }[];
};

function counter(value: number) {
  assert.ok(Number.isSafeInteger(value) && value >= 0, "Invalid counter");
  return value;
}

// Always iterate the output schema. A source row can contain arbitrary private fields.
function sum<K extends string>(zero: Record<K, number>, items: Record<K, number>[]) {
  const result = { ...zero };
  for (const key in zero) {
    result[key] = counter(items.reduce((n, item) => n + item[key], 0));
  }
  return result;
}

function pair<K extends string>(stock: Record<K, number>, cam: Record<K, number>) {
  const delta = { ...stock };
  for (const key in stock) delta[key] = cam[key] - stock[key];
  return { stock, cam, delta };
}

function readTurn(row: Row) {
  assert.ok(Array.isArray(row.usage) && row.usage.length > 0, "Missing usage");
  const requests = row.usage.map(({ inputTokens, cachedInputTokens, outputTokens }) => {
    const input = counter(inputTokens), cached = counter(cachedInputTokens);
    assert.ok(input > 0 && cached <= input, "Invalid request usage");
    return { input, cached, uncached: input - cached, output: counter(outputTokens), requests: 1 };
  });
  const counts = sum(requestZero, requests);
  for (const key of Object.keys(counts) as (keyof Request)[]) {
    assert.ok(counts[key] === row[key], "Usage does not match turn " + key);
  }
  assert.ok(Array.isArray(row.ids) && row.ids.every(Array.isArray), "Invalid fetch counts");
  const total = {
    ...counts, ms: counter(row.ms), retries: counter(row.retries),
    fetches: row.ids.length, picturesRequested: row.ids.flat().length,
  };
  return { total, first: requests[0], later: sum(requestZero, requests.slice(1)) };
}

function summarize(rows: Row[], uploads: number) {
  const turns = rows.filter(r => r.step !== "compact").map(readTurn);
  const followUps = turns.slice(uploads);
  // Only turn durations and turn-level fetch logs are available. Later requests
  // may include tool discovery or other work even in a turn with one fetch.
  const later = (withFetch: boolean) => sum(requestZero,
    followUps.filter(t => (t.total.fetches > 0) === withFetch).map(t => t.later));
  return {
    turns, total: sum(turnZero, turns.map(t => t.total)),
    firstUpload: turns[0].total,
    laterUploads: sum(turnZero, turns.slice(1, uploads).map(t => t.total)),
    followUps: sum(turnZero, followUps.map(t => t.total)),
    followUpFirst: sum(requestZero, followUps.map(t => t.first)),
    followUpLaterWithFetch: later(true),
    followUpLaterWithoutFetch: later(false),
  };
}

export function compareCosts(stockRows: unknown, camRows: unknown) {
  assert.ok(Array.isArray(stockRows) && Array.isArray(camRows), "Expected paired steps");
  // Accept only complete schedules from the runner. Never echo raw step names.
  const uploads = stockRows[3]?.step === "batch4" ? 5 : 3;
  const compactionExcluded = stockRows[uploads + 1]?.step === "compact";
  const revision = uploads === 3 && stockRows[uploads + 1 + Number(compactionExcluded)]?.step === "unspecified";
  const schedule = [...batches.slice(0, uploads), "text", ...(compactionExcluded ? ["compact"] : []),
    ...(revision ? revisions : regular)];
  for (const rows of [stockRows, camRows]) {
    assert.ok(rows.length === schedule.length && schedule.every((step, i) => step === rows[i]?.step),
      "Incomplete, unknown or mismatched step sequence");
  }
  const stock = summarize(stockRows, uploads), cam = summarize(camRows, uploads);
  return {
    compactionExcluded,
    total: pair(stock.total, cam.total),
    firstUpload: pair(stock.firstUpload, cam.firstUpload),
    laterUploads: pair(stock.laterUploads, cam.laterUploads),
    followUps: pair(stock.followUps, cam.followUps),
    followUpFirst: pair(stock.followUpFirst, cam.followUpFirst),
    followUpLaterWithFetch: pair(stock.followUpLaterWithFetch, cam.followUpLaterWithFetch),
    followUpLaterWithoutFetch: pair(stock.followUpLaterWithoutFetch, cam.followUpLaterWithoutFetch),
    turns: schedule.filter(s => s !== "compact").map((step, i) => {
      const a = stock.turns[i], b = cam.turns[i];
      const split = i >= uploads && (a.later.requests || b.later.requests);
      return { step, ...pair(a.total, b.total),
        ...(split ? { first: pair(a.first, b.first), later: pair(a.later, b.later) } : {}) };
    }),
  };
}

export function orderCost(dir: string) {
  const read = (arm: string) => JSON.parse(readFileSync(join(dir, arm, "steps.json"), "utf8"));
  return compareCosts(read("stock"), read("cam"));
}

if (import.meta.main) {
  const dirs = process.argv.slice(2);
  assert.ok(dirs.length, "Provide one or more paired run directories");
  console.log(JSON.stringify(dirs.map(orderCost), null, 2));
}
