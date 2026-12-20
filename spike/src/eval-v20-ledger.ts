// One run, one source. Callers normalize input to include both cached reads and
// writes. Supply terminal counters, never cumulative snapshots or stream deltas.
import assert from "node:assert/strict";

type Count = number | null;
export type LedgerEvent = {
  attemptId: string;
  responseId?: string;
  step: number;
  source: "server" | "host" | "estimate";
  status: "completed" | "failed" | "incomplete";
  kind?: "request" | "recall" | "compact";
  retry?: boolean;
  input?: Count;
  cached?: Count;
  write?: Count;
  output?: Count;
  bytes?: Count;
  ms?: Count;
  // Zero-based outbound item and the cause of a changed prefix.
  first?: Count;
  reason?: "tools" | "instruction" | "image" | "placeholder" | "text" | "summary" | "copy";
  // For a completed compaction, inclusive positions of retained messages.
  completedAt?: Count;
  retainedFrom?: Count;
  retainedTo?: Count;
};

// Integer units per token. For split pricing the contract here is reads,
// writes, then ordinary input, with output always at the base price.
type Prices = { plain: number; cached: number; write: number; output: number };
export type Rates = {
  version: number;
  base: Prices;
  above?: { limit: number; mode: "whole" | "split"; prices: Prices };
};

function count(n: number) {
  assert.ok(Number.isSafeInteger(n) && n >= 0, "Invalid ledger count");
  return n;
}

function choice<T extends string>(value: T, values: readonly T[]) {
  assert.ok(values.includes(value), "Invalid ledger category");
  return value;
}

function price(input: Count, cached: Count, write: Count, output: Count, rates?: Rates) {
  const version = rates ? count(rates.version) : null;
  if (!rates || input === null) return { version, tier: null, cost: null };
  const high = rates.above;
  const tier = high && input > count(high.limit) ? choice(high.mode, ["whole", "split"]) : "base";
  if (cached === null || write === null || output === null) return { version, tier, cost: null };
  let remaining = tier === "base" ? input : tier === "whole" ? 0 : high!.limit;
  let cost = output * count(tier === "whole" ? high!.prices.output : rates.base.output);
  const amounts = { cached, write, plain: input - cached - write };
  for (const key of ["cached", "write", "plain"] as const) {
    const low = Math.min(remaining, amounts[key]);
    cost += low * count(rates.base[key]);
    if (amounts[key] > low) cost += (amounts[key] - low) * count(high!.prices[key]);
    remaining -= low;
  }
  return { version, tier, cost: count(cost) };
}

// Resolve the response id even when only a later notification carries it.
// Neither local attempt ids nor upstream response ids leave this function.
function unique(events: LedgerEvent[]) {
  const ids = new Map<string, string>();
  for (const e of events) {
    assert.ok(typeof e.attemptId === "string" && e.attemptId.trim(), "Missing attempt identity");
    if (e.responseId == null) continue;
    assert.ok(typeof e.responseId === "string" && e.responseId.trim(), "Invalid response identity");
    assert.ok(!ids.has(e.attemptId) || ids.get(e.attemptId) === e.responseId, "Ambiguous attempt");
    ids.set(e.attemptId, e.responseId);
  }
  const seen = new Map<string, LedgerEvent>();
  for (const e of events) {
    assert.ok(e.source === events[0].source, "Report different sources separately");
    const id = ids.get(e.attemptId);
    const key = id ? "r:" + id : "a:" + e.attemptId;
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, { ...e });
      continue;
    }
    assert.ok(e.step === prev.step && e.status === prev.status &&
      (e.kind ?? "request") === (prev.kind ?? "request") && !!e.retry === !!prev.retry &&
      (!e.reason || !prev.reason || e.reason === prev.reason), "Conflicting response events");
    prev.reason ??= e.reason;
    for (const k of ["input", "cached", "write", "output", "bytes", "ms", "first",
      "completedAt", "retainedFrom", "retainedTo"] as const) {
      assert.ok(prev[k] == null || e[k] == null || prev[k] === e[k], "Conflicting counters");
      prev[k] ??= e[k];
    }
  }
  return [...seen.values()];
}

function row(e: LedgerEvent, rates?: Rates) {
  const optional = (n?: Count) => n == null ? null : count(n);
  const input = optional(e.input), cached = optional(e.cached), write = optional(e.write);
  const output = optional(e.output);
  assert.ok(input === null || (cached ?? 0) + (write ?? 0) <= input, "Invalid cache counters");
  const uncached = input === null || cached === null ? null : input - cached;
  const status = choice(e.status, ["completed", "failed", "incomplete"]);
  const missing = input === null || cached === null || output === null || write === null;
  // Whitelist every exported field, including metadata.
  return {
    step: count(e.step), source: choice(e.source, ["server", "host", "estimate"]), status,
    kind: choice(e.kind ?? "request", ["request", "recall", "compact"]), retry: e.retry === true,
    input, cached, uncached, write, output, bytes: optional(e.bytes), ms: optional(e.ms),
    missing: missing ? status === "completed" ? "unreported" : status : null,
    first: optional(e.first), reason: e.reason == null ? null :
      choice(e.reason, ["tools", "instruction", "image", "placeholder", "text", "summary", "copy"]),
    completedAt: optional(e.completedAt), retainedFrom: optional(e.retainedFrom), retainedTo: optional(e.retainedTo),
    ...price(input, cached, write, output, rates),
  };
}

export function ledger(events: LedgerEvent[], rates?: Rates) {
  const rows = unique(events).map(e => row(e, rates));
  type Measure = "input" | "cached" | "uncached" | "write" | "output" | "cost" | "bytes" | "ms";
  const coverage = {} as Record<Measure, number>;
  function sum(key: Measure) {
    const values = rows.map(r => r[key]).filter(v => v !== null);
    coverage[key] = values.length;
    return values.length && values.length === rows.length ? count(values.reduce((a, b) => a + b)) : null;
  }
  const input = sum("input"), cached = sum("cached");
  const total = {
    requests: rows.length, failed: rows.filter(r => r.status === "failed").length,
    incomplete: rows.filter(r => r.status === "incomplete").length, retries: rows.filter(r => r.retry).length,
    compactions: rows.filter(r => r.kind === "compact").length, recalls: rows.filter(r => r.kind === "recall").length,
    input, cached, uncached: sum("uncached"), output: sum("output"), write: sum("write"),
    bytes: sum("bytes"), ms: sum("ms"), cost: sum("cost"), coverage,
    hitRate: input && cached !== null ? cached / input : null,
  };
  return { rows, total };
}
