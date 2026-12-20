// Compare two --full session-wire or session-context reports without replaying the jobs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ledger, type Rates } from "./eval-v20-ledger.ts";

type Row = { turn: string; label: string; input: number; cached: number; output: number; cost: number;
  images: string[]; logRefs?: string[] };
type Arm = { checked: number; checkedLogs?: number; logs: number; logReads: number; rows: Row[];
  total: { requests: number; recalls: number; cost: number | null } };
type Run = { name: string; profile: string; position?: string; turns: number; withdrawn: string[]; native: Arm; cam: Arm };
type Report = { build: string; http: boolean; noReader: boolean; explicit?: boolean;
  simulation: { prices: Rates["base"] }; runs: Run[] };

function peak<T extends { cost: number }>(rows: T[]) {
  return rows.reduce((best, row) => row.cost > best.cost ? row : best);
}

function measure(run: Run, arm: Arm, report: Report, baseline?: Map<string, number>) {
  const { rows, total, checked, checkedLogs, logs, logReads } = arm;
  assert(rows?.length, "Use --full to include request rows");
  // Both fixtures and their position controls require three pixel checks and one exact line.
  assert.equal(checked, 3, "Incomplete image checks");
  assert.equal(checkedLogs, 1, "Incomplete line check");
  const bill = ledger(rows.map((r, step) => ({
    step, attemptId: String(step), source: "estimate", status: "completed",
    input: r.input, cached: r.cached, output: r.output, write: 0,
    kind: r.label === "recall" ? "recall" : "request",
  })), { version: 1, base: report.simulation.prices });
  assert(bill.total.cost !== null, "Missing request counters");
  for (const k of ["cost", "requests", "recalls"] as const) assert.equal(bill.total[k], total[k], k);
  const turns = new Map<string, number>();
  let imageFetches = 0, withdrawnImages = 0;
  for (const [i, r] of rows.entries()) {
    assert.equal(r.cost, bill.rows[i].cost, `Request cost at ${r.turn}/${r.label}`);
    turns.set(r.turn, (turns.get(r.turn) ?? 0) + r.cost);
    if (run.withdrawn.includes(r.turn)) withdrawnImages += r.images.length;
    // Earlier fetch copies may still be visible. Count only this follow-up's own fetch.
    if (r.label === "recall" && r.images.includes(r.turn.replace(/^follow/, "fetch"))) imageFetches++;
  }
  assert.equal(total.recalls, imageFetches + logReads, "Recall breakdown");
  assert.equal(logs, new Set(rows.flatMap(r => r.logRefs ?? [])).size, "Log references");
  if (report.noReader) assert(logs === 0 && logReads === 0, "Log reader disabled");
  if (baseline) {
    assert.equal(withdrawnImages, 0, "CAM sent images during withdrawal");
    assert.deepEqual([...turns.keys()], [...baseline.keys()], "User turns changed");
    const ordinary = (a: Arm) => a.rows.filter(r => r.label !== "recall").map(r => [r.turn, r.label]);
    assert.deepEqual(ordinary(arm), ordinary(run.native), "Ordinary requests changed");
  } else {
    assert.equal(total.recalls, 0);
    assert.deepEqual([...turns.keys()], Array.from({ length: run.turns }, (_, i) => i ? "follow" + i : "work"));
    assert(run.withdrawn.length && run.withdrawn.every(t => turns.has(t)), "Missing withdrawal");
  }
  const costs = [...turns].map(([turn, cost]) => ({ turn, cost }));
  const request = peak(rows);
  const summary = {
    cost: total.cost, requests: total.requests, imageFetches, logReads, checked, checkedLogs, withdrawnImages,
    peak: peak(costs), peakRequest: { turn: request.turn, label: request.label, cost: request.cost },
    withdrawnCost: costs.reduce((n, r) => n + (run.withdrawn.includes(r.turn) ? r.cost : 0), 0),
    peakOther: peak(costs.filter(r => !run.withdrawn.includes(r.turn))),
    peakDelta: peak(costs.map(({ turn, cost }) => ({ turn, cost: cost - (baseline ?? turns).get(turn)! }))),
  };
  return { turns, summary };
}

export function sessionPeaks(old: Report, current: Report) {
  for (const k of ["http", "noReader", "explicit", "simulation"] as const) assert.deepEqual(old[k], current[k], k);
  assert(old.runs.length && old.runs.length === current.runs.length, "Mismatched run count");
  const key = (r: Run) => JSON.stringify([r.name, r.profile, r.position]);
  const previous = new Map(old.runs.map(r => [key(r), r]));
  assert.equal(previous.size, old.runs.length, "Duplicate run");
  const runs = current.runs.map(run => {
    const id = key(run), before = previous.get(id);
    assert(before, "Unmatched run " + id);
    previous.delete(id);
    for (const k of ["turns", "withdrawn", "native"] as const) assert.deepEqual(before[k], run[k], id + " " + k);
    const { name, profile, position, turns, withdrawn } = run;
    const native = measure(run, run.native, current);
    const oldArm=measure(run,before.cam,old,native.turns);
    const newArm=measure(run,run.cam,current,native.turns);
    // Any completed turn might have been the user's last. Keep the
    // largest cumulative overspend, even if the final bill is lower.
    let paid=0,previousPaid=0;
    const stops=[...newArm.turns].map(([turn,cost])=>{
      paid+=cost;
      previousPaid+=oldArm.turns.get(turn)!;
      return {turn,previousPaid,paid,cost:paid-previousPaid};
    });
    return { name, profile, position, turns, withdrawn, native: native.summary,
      old:oldArm.summary, new:newArm.summary, worstStop:peak(stops) };
  });
  return { oldBuild: old.build, newBuild: current.build, http: current.http, noReader: current.noReader,
    explicit: !!current.explicit, prices: current.simulation.prices, runs };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  assert.equal(args.length, 2, "Usage: node spike/src/eval-v20-session-peaks.ts <old.json> <new.json>");
  const read = (path: string) => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  console.log(JSON.stringify(sessionPeaks(read(args[0]), read(args[1]))));
}
