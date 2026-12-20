import test from "node:test";
import assert from "node:assert/strict";
import { followups } from "./eval-v20-followups.ts";
import { journeys } from "./eval-v20-journeys.ts";
import { replayMixed, type Delivery, type Options } from "./eval-v20-mixed.ts";
import { moveDisconnect, stops, study, reconnectStudy } from "./eval-v20-revisit-report.ts";
import { deferBounded } from "./eval-v20-wire-policy.ts";
import type { WorkStep } from "./eval-v20-workloads.ts";

const opts = { incremental: true, message: true, followFrame: true, marginalFrame: true };
const task: WorkStep = { kind: "text", images: 0, text: 80, imageBytes: 0, imageTokens: 0,
  cue: "edit", targets: [], phase: "text", output: 32, prompt: "Write a note." };
const frame: WorkStep = { ...task, kind: "capture", images: 1, imageTokens: 900,
  imageBytes: 39000, cue: "capture", phase: "capture" };
const question: WorkStep = { ...task, cue: "neutral", prompt: "Was it on the left?", targets: [0], phase: "compare" };

function run(steps: WorkStep[], extra: Options = {}) {
  const delivered: Delivery[] = [];
  const r = replayMixed(steps, "window", { ...opts, ...extra, delivered: event => delivered.push(event) });
  return { ...r, delivered };
}

test("a return can buy a fresh copy at the tail, never restore the old prefix or peek at targets", () => {
  const start = [task, frame, task, { ...task, sameTurn: true, text: 3600 }];
  const settings = { tailFrame: true };
  const ref = run([...start, question]);
  const next = run([...start, question], settings);
  const wrong = run([...start, { ...question, targets: [], phase: "text" }], settings);
  assert.equal(ref.total.recalls, 1);
  assert.equal(next.total.recalls, 0);
  assert.deepEqual(next.rows, wrong.rows);
  assert.equal(next.rows.at(-1)!.input, ref.rows.at(-2)!.input! + 920);
  assert.equal(next.rows.at(-1)!.cached, ref.rows.at(-2)!.cached);
  assert.deepEqual(next.delivered.map(e => e.imageTokens), [0,900,0,0,900]);
  assert.equal(next.cost! + next.close!, run([...start, question, task], settings).cost);
  for (const extra of [{ blind: true }, { maxInput: next.rows.at(-1)!.input! }, { compactAt: 8000 }]) {
    assert(!run([...start, question], { ...settings, ...extra }).delivered.some(e => e.prefetched));
  }
  for (const step of [{ ...question, reset: true }, { ...question, prompt: "Don't check the image. Was it on the left?" }]) {
    assert(!run([...start, step], settings).delivered.some(e => e.prefetched));
  }
  assert(!run([...start, frame, task, question], settings).delivered.some(e => e.prefetched));
});

test("warm, partial and cold reconnect prices change no decision and do not charge a refusal", () => {
  const steps = [...Array<WorkStep>(15).fill(frame), { ...frame, reset: true }, frame];
  const a = run(steps, { reconnectLoss: 0 }), b = run(steps, { reconnectLoss: 0.1 }), c = run(steps, { reconnectLoss: 1 });
  assert.deepEqual(a.trace, c.trace);
  assert.deepEqual(a.delivered, b.delivered);
  assert.equal(a.total.requests, steps.length);
  assert.deepEqual(a.delivered.slice(-3).map(e => e.cause), ["rollover", "disconnect", "delta"]);
  for (const [i, row] of a.rows.entries()) {
    const reconnect = i === 14 || i === 15;
    assert.equal(c.rows[i].cached, reconnect ? 0 : row.cached);
    assert.equal(b.rows[i].cached, reconnect ? row.cached! - Math.round(row.cached! / 10) : row.cached);
  }
  assert.throws(() => run(steps, { reconnectLoss: -0.1 }));
});

test("extra retention can reverse sign when work continues or the next user asks for text", () => {
  const data = stops();
  const find = (n: number, inspect = false) => data.find(r => r.tools === n && r.inspect === inspect)!;
  assert.equal(find(0).difference, -91536);
  assert.equal(find(8).closed, 4044);
  assert(find(8).difference < 0 && find(11).difference > 0 && find(7).closed < 0);
  assert(find(8, true).closed < 0 && find(20, true).closed > 0);
  const steps = [...Array<WorkStep>(15).fill(frame), ...Array<WorkStep>(8).fill({ ...task, output: 36, sameTurn: true })];
  for (const defer of [undefined, deferBounded]) {
    const first = run(steps, { defer });
    assert.equal(first.cost! + first.close!, run([...steps, task], { defer }).cost);
  }
});

test("a full replay sheds only as many already sent tool groups as needed and keeps the last five", () => {
  const steps = Array<WorkStep>(8).fill(frame);
  const opts = { fitReplay: true, maxBytes: 270000 };
  const last = { ...task, reset: true, sameTurn: true };
  const complete = [...steps, last];
  assert.equal(run(complete, { maxBytes: opts.maxBytes }).failure?.limit, "bytes");
  const r = run(complete, opts);
  assert.equal(r.failure, null);
  assert(r.trace.slice(0,-1).every(t => !t.retired.length));
  assert.deepEqual(r.trace.at(-1)!.retired, [0,1]);
  assert.equal(r.delivered.at(-1)!.emergency, 2);
  assert.deepEqual(run(complete, { ...opts, maxBytes: 231000 }).trace.at(-1)!.retired, [0,1,2]);
  assert.equal(run(complete, { ...opts, maxBytes: 218000 }).failure?.limit, "bytes");
  assert.equal(run(complete, { ...opts, ingress: opts.maxBytes }).failure?.limit, "ingress");
  assert.equal(run([{ ...frame, kind: "upload", images: 8 }], opts).failure?.limit, "bytes");
  assert.equal(run([{ ...frame, images: 8 }], opts).failure?.limit, "bytes");
  const back = run([...complete, { ...last, reset: false, targets: [0] }], opts);
  assert.equal(back.total.recalls, 1);
  assert.equal(back.delivered.at(-1)!.imageTokens, 7 * frame.imageTokens);
  const wave = run([...complete, ...Array<WorkStep>(7).fill(frame)], opts);
  assert.equal(wave.delivered.at(-1)!.cause, "rollover");
  assert.deepEqual(wave.trace.at(-1)!.retired, [2,3,4,5,6,7,8,9]);
  assert.equal(wave.delivered.at(-1)!.imageTokens, 5 * frame.imageTokens);
});

test("charged image volume also covers compaction and attempts billed before a retry", () => {
  const r = run([task, { ...frame, retry: true }, task], { compactAt: 8000 });
  assert.equal(r.total.compactions, 1);
  assert.equal(r.delivered.reduce((n,e) => n + e.attempts, 0), r.total.requests);
  assert.equal(r.delivered.reduce((n,e) => n + e.imageTokens * e.attempts, 0), 2700);
});

test("fixed short strategy, end debt, independent failure denominators and selective WS deferral", () => {
  const primary = study(followups(), false).result.find(r => r.base === "native" && r.test === "detail")!;
  assert.equal(primary.overall.paired, 30);
  assert(primary.byFamily.direct.change! < 5 && primary.byFamily.tools.change! < 5);
  assert("closed" in primary.byFamily.tools && primary.byFamily.tools.closed! > 5);
  assert(primary.byFamily["return"].change! > 5);
  const tasks = journeys();
  const limit = study(tasks, true, { settings: { maxBytes: 5 * 1024 ** 2 } });
  const pair = limit.result.find(r => r.base === "native" && r.test === "fit")!;
  assert.equal(pair.overall.paired, 3);
  assert.equal(pair.overall.testDone, 9);
  assert.equal(pair.byFamily["gear-gallery"].change, null);
  const shifts = moveDisconnect(tasks.filter(t => t.family === "gear-gallery"), 5 * 1024 ** 2);
  assert.equal(shifts.gains, 73);
  assert.deepEqual(shifts.regressions, []);
  const ws = reconnectStudy(tasks);
  assert(ws.total.warm > 0 && ws.total.cold < 0 && ws.total.equalLoss! < 0.01);
});
