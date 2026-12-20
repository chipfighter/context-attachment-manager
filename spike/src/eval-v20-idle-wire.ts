// One actual transport replay per arm. Vary cache availability only after
// delivery, so the simulated provider cannot influence a selection decision.
import assert from "node:assert/strict";
import { idleScenes, type IdleScene } from "./eval-v20-idle-scenes.ts";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";
import { switchWire } from "./eval-v20-switch-wire.ts";
import { relative } from "./eval-v20-upload.ts";

type Arm = Awaited<ReturnType<typeof switchWire>>["cam"];
const windows = [null, 2, 5, 15, 30, 60];

// A window measures inactivity since the preceding response. Only the
// opening request after a user pause can lose the prefix here. In particular
// a following HTTP tool response can reuse its just-accepted prompt.
export function idleCost(rows: Arm["rows"], minutes: number | null, coldReconnect: boolean) {
  let misses = 0;
  const events: LedgerEvent[] = rows.map((row, i) => {
    const opening = row.turn !== rows[i - 1]?.turn;
    const expired = minutes !== null && (row.pauseMs ?? 0) >= minutes * 60_000;
    const lost = opening && (expired || (coldReconnect && row.reconnect));
    if (lost && row.cached > 0) misses++;
    return { step: i + 1, attemptId: "r" + i, status: "completed", source: "estimate",
      input: row.input, cached: lost ? 0 : row.cached, output: row.output, write: 0, bytes: row.encoded,
      kind: row.label === "recall" ? "recall" : "request" };
  });
  const bill = ledger(events, relative);
  const turns = new Map<string, number>();
  let peakRequest = 0;
  for (const [i, entry] of bill.rows.entries()) {
    const { turn } = rows[i];
    assert(entry.cost !== null);
    turns.set(turn, (turns.get(turn) ?? 0) + entry.cost);
    peakRequest = Math.max(peakRequest, entry.cost);
  }
  const peak = Math.max(...turns.values());
  const peakFollowup = Math.max(0, ...[...turns].filter(([id]) => id !== "work").map(([, cost]) => cost));
  const { cost, cached, uncached } = bill.total;
  return { minutes, coldReconnect, cost, cached, uncached, misses, peak, peakFollowup, peakRequest };
}

function price(arm: Arm) {
  const rates = windows.flatMap(minutes => [false, true].map(cold => idleCost(arm.rows, minutes, cold)));
  assert.equal(rates[0].cost, arm.total.cost);
  return { ...arm, windows: rates };
}

export async function idleWire(job: IdleScene, options: { http?: boolean; explicit?: boolean } = {}) {
  const result = await switchWire(job, { ...options, timeline: job.followups });
  return { ...result, native: price(result.native), cam: price(result.cam) };
}

// Vary only the pause before the second writing request. These three
// continuations end in writing, explicit release and a later visual lookup.
export function pauseSweep(): IdleScene[] {
  const selected = idleScenes.filter(j=>["piano-loops","retouch-queue","trail-miles"].includes(j.name));
  return selected.flatMap(job=>[1,3,6,9,12,18,25,40].map(minutes=>({
    ...job, name:job.name+"-"+minutes,
    followups:job.followups.map((entry,i)=>i===1?{...entry,pauseMs:minutes*60_000}:entry)
  })));
}

if (import.meta.main) {
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const http = process.argv.includes("--http"), explicit = process.argv.includes("--explicit");
  const runs = [];
  const sweep=process.argv.includes("--sweep"),holdout=process.argv.includes("--holdout");
  if(sweep&&holdout)throw new Error("Select one set of tasks");
  const jobs=holdout?(await import("./eval-v20-return-scenes.ts")).returnScenes:sweep?pauseSweep():idleScenes;
  for (const job of jobs) runs.push(await idleWire(job, { http, explicit }));
  console.log(JSON.stringify({ build: buildOf(), node: process.version, http, explicit,sweep,holdout,
    simulation: { commonBytes: 28 * 1024, deferredExtraBytes: explicit ? 0 : 33,
      compression: http ? "zstd" : "permessage-deflate", imageTokens: 520, prices: relative.base,
      inactivityMinutes: windows, reconnect: "follow-up only", peak: "user turn including tool calls" }, runs },
    (key, value) => key === "rows" && !process.argv.includes("--full") ? undefined : value, 2));
}
