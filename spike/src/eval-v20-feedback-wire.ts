// Independent synthetic providers. Each arm starts with an empty thread and
// an isolated data directory. A response can report fewer reads than the
// actual common prefix, or omit usage altogether. No live service is used.
import assert from "node:assert/strict";
import { feedbackScenes } from "./eval-v20-feedback-scenes.ts";
import type { IdleScene } from "./eval-v20-idle-scenes.ts";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";
import { switchWire, type AcceptedPrompt } from "./eval-v20-switch-wire.ts";
import { relative } from "./eval-v20-upload.ts";

export const profiles = ["hot", "ttl2", "cold", "hot-cold", "cold-hot", "model", "missing", "intermittent",
  "mixed", "jitter", "ttl5"] as const;
type Profile = typeof profiles[number];
type Arm = Awaited<ReturnType<typeof switchWire>>["cam"];

// Use a fixed user-turn boundary, independent of extra tool calls.
// The model profile changes models at the same boundary as the cold-to-hot
// profile. Only the new model gets reuse, starting after its first prompt.
export function provider(profile: Profile, prompt: AcceptedPrompt) {
  const follow = prompt.turn === "work" ? 0 : Number(prompt.turn.slice("follow".length));
  const later = follow >= 3;
  // Do not turn partial hits into full reads. The next profiles vary
  // only the provider's observable share, never the task or its labels.
  if (profile==="mixed"||profile==="jitter") {
    const fraction=profile==="mixed"?(later?0.12:0.91):[0.9,0.08,0.5][follow%3];
    return {cached:Math.floor(prompt.shared*fraction),report:true};
  }
  const hit = profile === "hot" ? true : profile === "cold" ? false :
    profile==="ttl5" ? prompt.pauseMs<300_000 :
    profile === "hot-cold" ? !later : profile === "cold-hot" || profile === "model" ? later :
      prompt.pauseMs < 120_000;
  // Suppress every other follow-up receipt and one in three initial tool
  // receipts. Both missing profiles have exactly the ttl2 billing rule.
  const gap = follow ? follow % 2 === 0 : prompt.step % 3 === 0;
  const report = profile !== "missing" && !(profile === "intermittent" && gap);
  return { cached: hit ? prompt.shared : 0, report };
}

function measure(arm: Arm) {
  const events: LedgerEvent[] = arm.rows.map((r, i) => ({
    step: i + 1, attemptId: "r" + i, status: "completed", source: "estimate",
    input: r.input, cached: r.cached, output: r.output, write: 0, bytes: r.encoded,
    kind: r.label === "recall" ? "recall" : "request",
  }));
  const bill = ledger(events, relative);
  assert.equal(bill.total.cost, arm.total.cost);
  const turns = new Map<string, number>();
  const rows = arm.rows.map((r, i) => {
    assert(r.shared !== undefined && r.usage !== undefined);
    const cost = bill.rows[i].cost!;
    turns.set(r.turn, (turns.get(r.turn) ?? 0) + cost);
    return { ...r, shared: r.shared, usage: r.usage, cost };
  });
  const hot = ledger(events.map((e, i) => ({ ...e, cached: rows[i].shared })), relative).total.cost!;
  const peak = Math.max(...turns.values());
  const peakFollowup = Math.max(0, ...[...turns].filter(([id]) => id !== "work").map(([, cost]) => cost));
  const peakRequest = Math.max(...rows.map(r => r.cost));
  const reported = rows.filter(r => r.usage).length;
  const shared = rows.reduce((sum, r) => sum + r.shared, 0);
  const visible = rows.reduce((sum, r) => sum + r.images.length, 0);
  return { ...arm, rows, total: { ...arm.total, hot, peak, peakFollowup, peakRequest, reported, shared, visible } };
}

export async function feedbackWire(job: IdleScene, options: { profile: Profile; http?: boolean; explicit?: boolean; noReader?:boolean }) {
  const { profile, http, explicit, noReader } = options;
  const timeline = job.followups.map((f, i) => profile === "model" && i === 2 ? { ...f, change: "model" as const } : f);
  const result = await switchWire(job, { http, explicit, noReader, timeline, feedback: p => provider(profile, p) });
  return { ...result, profile, native: measure(result.native), cam: measure(result.cam) };
}

function aggregate(arms: ReturnType<typeof measure>[]) {
  const sum = (key: keyof ReturnType<typeof measure>["total"]) => arms.reduce((n, a) => n + a.total[key]!, 0);
  const input = sum("input"), cached = sum("cached");
  return { requests: sum("requests"), reported: sum("reported"), checked: arms.reduce((n, a) => n + a.checked, 0),
    recalls: sum("recalls"), visible: sum("visible"), bytes: sum("bytes"), decoded: sum("decoded"),
    input, cached, uncached: sum("uncached"), shared: sum("shared"), hitRate: input ? cached / input : null,
    output: sum("output"), cost: sum("cost"), hot: sum("hot"), allCold: sum("allCold"),
    peak: Math.max(...arms.map(a => a.total.peak)), peakFollowup: Math.max(...arms.map(a => a.total.peakFollowup)),
    peakRequest: Math.max(...arms.map(a => a.total.peakRequest)) };
}

// Vary review pace on the same jobs. Preserve the later requests including
// explicit exits, so delaying the cost by one request cannot count as a win.
export function cadence(job:IdleScene):IdleScene {
  return {...job,followups:job.followups.map((f,i)=>({...f,pauseMs:(i<2?240:i<5?336:360)*1000}))};
}

if (import.meta.main) {
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const http = process.argv.includes("--http"), explicit = process.argv.includes("--explicit");
  const pos = process.argv.indexOf("--profile");
  const paced=process.argv.includes("--cadence");
  const validation=process.argv.includes("--validation");
  if(paced&&validation)throw new Error("Select one variation");
  const jobs=validation?[...(await import("./eval-v20-idle-scenes.ts")).idleScenes,
    ...(await import("./eval-v20-return-scenes.ts")).returnScenes]:feedbackScenes;
  const selected = profiles.filter(p => pos < 0 || p === process.argv[pos + 1]);
  if (!selected.length) throw new Error("Select --profile " + profiles.join(" | "));
  const runs: Awaited<ReturnType<typeof feedbackWire>>[] = [], summary = [];
  for (const profile of selected) {
    const tasks = [];
    for (const job of jobs) tasks.push(await feedbackWire(paced?cadence(job):job, { profile, http, explicit }));
    runs.push(...tasks);
    summary.push({ profile, native: aggregate(tasks.map(r => r.native)), cam: aggregate(tasks.map(r => r.cam)) });
  }
  console.log(JSON.stringify({ build: buildOf(), node: process.version, http, explicit, paced,validation,
    simulation: { commonBytes: 28 * 1024, deferredExtraBytes: explicit ? 0 : 33, prices: relative.base,
      imageTokens: 520, compression: http ? "zstd" : "permessage-deflate", switchAt: "follow3",
      missingUsageBilling: "ttl2", peak: "user turn including tool calls" }, summary, runs },
    (k, v) => k === "rows" && !process.argv.includes("--full") ? undefined : v, 2));
}
