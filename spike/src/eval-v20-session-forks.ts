// Alternate endings of the same rollout. Never add these bills together:
// each ending pays for its own copy of the entire shared history.
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { profiles } from "./eval-v20-feedback-wire.ts";
import { sessions, sessionWire } from "./eval-v20-session-wire.ts";
import { relative } from "./eval-v20-upload.ts";

type Session = typeof sessions[number];
type Options = Parameters<typeof sessionWire>[1];
type Run = Awaited<ReturnType<typeof sessionWire>>;
type Check = { source: string; recall: number; prompt: string; answer: string };

// After a visual check, consider every subsequent prompt until more work
// or withdrawal. A second visual check is itself a possible stopping point.
// Reuse only questions already answered in this stretch of the conversation.
export function forkPoints(job: Session) {
  const points: { after: string; count: number; targets: Check[] }[] = [];
  let batch = job.steps, last: Check | undefined, recent: Check | undefined;
  for (const [i, f] of job.followups.entries()) {
    if (f.work || f.withdraw) {
      batch = f.work?.steps ?? [];
      last = recent = undefined;
      continue;
    }
    const after = "follow" + (i + 1);
    const previous = last;
    if (f.recall) {
      last = { source: after, recall: f.recall, prompt: f.prompt, answer: f.answer };
      if (batch.some(s => s.call.call_id === "s" + f.recall)) recent = last;
    }
    if (!previous) continue;
    const targets = new Map<number, Check>();
    for (const check of [last, previous, recent]) {
      if (check && !targets.has(check.recall)) targets.set(check.recall, check);
    }
    points.push({ after, count: i + 1, targets: [...targets.values()] });
  }
  return points;
}

function summarize(run: Run, noReader: boolean) {
  function arm({ rows, total, checked, checkedLogs, logs, logReads }: Run["cam"]) {
    const imageFetches = rows.filter(r => r.label === "recall" && r.images.includes(r.turn.replace(/^follow/, "fetch"))).length;
    assert.equal(imageFetches + logReads, total.recalls);
    assert.equal(total.requests, rows.length);
    if (noReader) assert(logs === 0 && logReads === 0);
    const final = rows.at(-1)!.turn;
    let cost = 0, lastTurnCost = 0;
    const prices = relative.base;
    for (const r of rows) {
      assert.equal(r.cost, (r.input - r.cached) * prices.plain + r.cached * prices.cached + r.output * prices.output);
      cost += r.cost;
      if (r.turn === final) lastTurnCost += r.cost;
    }
    assert.equal(cost, total.cost);
    return { cost, lastTurnCost, requests: total.requests, imageFetches, logReads, checked, checkedLogs: checkedLogs ?? 0 };
  }
  assert.equal(run.native.total.recalls, 0);
  assert.deepEqual(run.cam.rows.filter(r => r.label !== "recall").map(r => [r.turn, r.label]),
    run.native.rows.map(r => [r.turn, r.label]));
  return { native: arm(run.native), cam: arm(run.cam) };
}

export async function sessionForks(job: Session, options: Options = { profile: "hot" }) {
  // sessionWire audits decoded inputs, checks original pixels and exact
  // log lines, and records usage per accepted request in each isolated arm.
  const full = await sessionWire(job, options);
  const runs = [];
  for (const { after, count, targets } of forkPoints(job)) {
    const followups = job.followups.slice(0, count);
    const stopped = await sessionWire({ ...job, followups }, options);
    for (const arm of ["native", "cam"] as const) {
      const rows = full[arm].rows;
      assert.deepEqual(stopped[arm].rows, rows.slice(0, rows.findLastIndex(r => r.turn === after) + 1));
    }
    const stop = summarize(stopped, !!options.noReader);
    const rechecks = [];
    for (const { source, ...question } of targets) {
      const repeat = { ...question, pauseMs: 0, work: undefined };
      const again = await sessionWire({ ...job, followups: [...followups, repeat] }, options);
      const bill = summarize(again, !!options.noReader);
      for (const arm of ["native", "cam"] as const) {
        const past = stopped[arm].rows;
        assert.deepEqual(again[arm].rows.slice(0, past.length), past);
        assert.equal(bill[arm].checked, stop[arm].checked + 1);
        assert.equal(bill[arm].checkedLogs, stop[arm].checkedLogs);
        assert.equal(bill[arm].logReads, stop[arm].logReads);
        assert.equal(bill[arm].cost, stop[arm].cost + bill[arm].lastTurnCost);
      }
      rechecks.push({ source, target: "s" + question.recall, ...bill });
    }
    runs.push({ name: job.name, after, stop, rechecks });
  }
  return runs;
}

if (import.meta.main) {
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const flag = { type: "boolean", default: false } as const;
  const { values: { http, "no-reader": noReader, profile: requested } } = parseArgs({
    options: { http: flag, "no-reader": flag, profile: { type: "string", default: "hot" } },
  });
  const profile = profiles.find(p => p === requested);
  if (!profile) throw new Error("Select --profile " + profiles.join(" | "));
  const runs = [];
  for (const job of sessions) runs.push(...await sessionForks(job, { http, noReader, profile }));
  console.log(JSON.stringify({ build: buildOf(), node: process.version, http, noReader, profile,
    simulation: { prices: relative.base, imageTokens: 520, repeatPauseMs: 0, missingUsageBilling: "ttl2", switchAt: "follow3" },
    runs }));
}
