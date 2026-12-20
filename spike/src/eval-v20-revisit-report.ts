// New scripts, unchanged round-six arms. Group only after replay. Keep the
// optional append experiment and the WS counterfactual separate.
import { measureTask, comparePairs } from "./eval-v20-automation-report.ts";
import { followups } from "./eval-v20-followups.ts";
import { journeys } from "./eval-v20-journeys.ts";
import { session } from "./eval-v20-field.ts";
import type { Options, Policy } from "./eval-v20-mixed.ts";
import { deferBounded } from "./eval-v20-wire-policy.ts";
import { crossing, decompose } from "./eval-v20-ws-cost.ts";
import type { Workload } from "./eval-v20-workloads.ts";

const detail = { followFrame: true, marginalFrame: true };
const arms = {
  native: {}, early: {}, window: {}, detail, tail: { ...detail, tailFrame: true },
  bounded: { ...detail, defer: deferBounded },
  fit: { ...detail, fitReplay: true },
};
type Arm = keyof typeof arms;
type Trial = { settings?: Options; tokens?: number; tools?: number };
const simple: [Arm, Arm][] = [["native", "early"], ["native", "window"], ["native", "detail"],
  ["early", "detail"], ["window", "detail"], ["native", "tail"], ["detail", "tail"]];
const extended: [Arm, Arm][] = [["native", "early"], ["native", "detail"], ["native", "bounded"],
  ["early", "detail"], ["detail", "bounded"]];

function score(task: Workload, arm: Arm, settings: Options) {
  const mode: Policy = arm === "native" || arm === "early" ? arm : "window";
  let rollovers = 0, drops = 0, imageInput = 0, prefetched = 0, unused = 0, emergency = 0;
  const result = measureTask(task, mode, { incremental: true, ...settings, ...arms[arm],
    delivered(event) {
      if (event.cause === "rollover") rollovers++;
      if (event.cause === "disconnect") drops++;
      imageInput += event.imageTokens * event.attempts;
      emergency += event.emergency;
      if (event.prefetched) {
        prefetched++;
        const needed = task.steps[event.step].targets.includes(0) &&
          task.steps.slice(0, event.step).filter(s => s.targets.includes(0)).length < (settings.uses ?? Infinity);
        if (!needed) unused++;
      }
    } }, true);
  return { ...result, rollovers, drops, imageInput, prefetched, unused, emergency };
}
type Score = ReturnType<typeof score>;
type Pair = { name: string; family: string; base: Score; test: Score };

function summarize(pairs: Pair[]) {
  const comparison = comparePairs(pairs);
  const ok = pairs.filter(p => p.test.cost !== null && p.base.cost !== null);
  if (!ok.length) return comparison;
  const sum = (key: Exclude<keyof Score, "failure">, side: "base" | "test") =>
    ok.reduce((n, p) => n + p[side][key]!, 0);
  const delta = (key: Exclude<keyof Score, "failure">) => sum(key, "test") - sum(key, "base");
  const totals = (key: Exclude<keyof Score, "failure">) => [sum(key, "base"), sum(key, "test")];
  const worst = ok.reduce((a,b) => a.test.cost! / a.base.cost! > b.test.cost! / b.base.cost! ? a : b);
  const changed = ok.filter(p => p.test.cost !== p.base.cost);
  return { ...comparison, costs: totals("cost"), worstName: worst.name,
    aboveFive: ok.filter(p => p.test.cost! > p.base.cost! * 1.05).length,
    closedPairs: ok.filter(p => p.test.closed !== null && p.base.closed !== null).length,
    rollovers: totals("rollovers"), drops: totals("drops"), extraImageInput: delta("imageInput"),
    prefetched: totals("prefetched"), unused: totals("unused"),
    affected: changed.length, costParts: decompose(delta("input"), delta("input") - delta("cached"),
      // Each synthetic request has fixed output except recalls and summary
      // generation. Use the actual total instead of inferring from requests.
      delta("output"), delta("cost")) };
}

export function study(tasks: Workload[], long: boolean, trial: Trial = {}, full = false) {
  const configs: [Arm, Arm][] = !long ? simple : trial.settings?.maxBytes === undefined ? extended :
    [...extended, ["native", "fit"], ["detail", "fit"]];
  const rows = tasks.map(task => {
    const steps = task.steps.map(s => ({ ...s, imageTokens: Math.round(s.imageTokens * (trial.tokens ?? 1)),
      text: s.sameTurn ? Math.round(s.text * (trial.tools ?? 1)) : s.text }));
    const arms = new Set(configs.flat());
    return { name: task.name, family: task.family, scores: new Map([...arms].map(arm =>
      [arm, score({ ...task, steps }, arm, trial.settings ?? {})])) };
  });
  const result = configs.map(([base, test]) => {
    const paired = rows.map(r => ({ name: r.name, family: r.family, base: r.scores.get(base)!, test: r.scores.get(test)! }));
    const families = [...new Set(tasks.map(t => t.family))];
    return { base, test, overall: summarize(paired), byFamily: Object.fromEntries(families.map(f =>
      [f, summarize(paired.filter(r => r.family === f))])) };
  });
  return { tasks: tasks.length, steps: tasks.reduce((n,t) => n + t.steps.length, 0), result,
    ...(full ? { scores: rows.map(r => ({ ...r, scores: Object.fromEntries(r.scores) })) } : {}) };
}

// Stop at the first optional wave, vary only work after that point. Revisit
// a single early image in the same tool turn, or finish without inspecting it.
export function stops() {
  const results = [];
  for (const tools of [0, 4, 7, 8, 10, 11, 20]) for (const inspect of [false, true]) {
    const { capture, steps, tool } = session(32);
    for (let i = 0; i < 15; i++) {
      capture("Read panel");
      Object.assign(steps.at(-1)!, { text: 80, imageTokens: 900, imageBytes: 39000 });
    }
    for (let i = 0; i < tools; i++) tool(80, 36);
    if (inspect) {
      tool(80, 36);
      steps.at(-1)!.targets = [0];
      steps.at(-1)!.phase = "compare";
    }
    const task = { name: "stopping", family: "stopping", seed: 1, steps };
    const base = score(task, "detail", {}), test = score(task, "bounded", {});
    results.push({ tools, inspect, avoided: base.rollovers - test.rollovers, extra: test.imageInput - base.imageInput,
      calls: [base.calls, test.calls], difference: test.cost! - base.cost!, closed: test.closed! - base.closed! });
  }
  return results;
}

export function reconnectStudy(tasks: Workload[]) {
  function row(group: Workload[]) {
    function diff(loss: number) {
      return group.reduce((n,t) => {
        const opts = { reconnectLoss: loss };
        const current = score(t, "detail", opts), bounded = score(t, "bounded", opts);
        if (current.cost === null || bounded.cost === null) throw Error("Need completed pairs");
        return n + bounded.cost - current.cost;
      }, 0);
    }
    const warm = diff(0), cold = diff(1);
    return { warm, cold, equalLoss: crossing(warm, cold) };
  }
  return { total: row(tasks), tasks: Object.fromEntries(tasks.map(t => [t.name, row([t])])) };
}

// Replace all scheduled outages with exactly one reconnect. Do not count
// these correlated perturbations as additional independent projects.
export function moveDisconnect(tasks: Workload[], maxBytes: number) {
  const pairs: { task: string; at: number; native: boolean; current: boolean; detail: boolean; fit: boolean }[] = [];
  for (const t of tasks) for (const [at, step] of t.steps.entries()) {
    if (step.kind !== "capture") continue;
    const task = { ...t, steps: t.steps.map((s, i) => ({ ...s, reset: i === at })) };
    const finishes = (arm: Arm) => score(task, arm, { maxBytes }).failure === null;
    pairs.push({ task: t.name, at, native: finishes("native"), current: finishes("early"),
      detail: finishes("detail"), fit: finishes("fit") });
  }
  return { maxBytes, positions: pairs.length, native: pairs.filter(p => p.native).length,
    current: pairs.filter(p => p.current).length, fit: pairs.filter(p => p.fit).length,
    detail: pairs.filter(p => p.detail).length,
    gains: pairs.filter(p => !p.detail && p.fit).length, regressions: pairs.filter(p => p.detail && !p.fit) };
}

if (import.meta.main) {
  const full = process.argv.includes("--full"), maxBytes = 5 * 1024 ** 2;
  const short = followups(), long = journeys();
  function sweep(tasks: Workload[], extended: boolean, trials: Record<string, Trial>) {
    return Object.fromEntries(Object.entries(trials).map(([key, trial]) => [key, study(tasks, extended, trial, full)]));
  }
  const sensitivity = { main: {}, once: { settings: { uses: 1 } }, records: { settings: { uses: 0 } },
    small: { tokens: 0.5 }, large: { tokens: 2 }, tools: { tools: 2 } };
  const limits = { maxInput: 48000, compactAt: 32000 };
  console.log(JSON.stringify({
    short: sweep(short, false, { ...sensitivity, http: { settings: { incremental: false } } }),
    long: sweep(long, true, { ...sensitivity,
      warm: { settings: { reconnectLoss: 0 } }, partial: { settings: { reconnectLoss: 0.1 } },
      cold: { settings: { reconnectLoss: 1 } }, http: { settings: { incremental: false, maxBytes } },
      ws: { settings: { maxBytes } }, hard: { settings: { maxInput: limits.maxInput } },
      both: { settings: limits }, reopen: { settings: { ...limits, reopen: true } } }),
    ceilings: Object.fromEntries([4, 4.5, 5.5, 6, 8].map(mib => [mib, study(long, true,
      { settings: { maxBytes: mib * 1024 ** 2 } }, full)])),
    shifted: [4, 4.5, 5, 6, 8].map(mib => moveDisconnect(long.filter(t => t.family === "gear-gallery"), mib * 1024 ** 2)),
    reconnect: reconnectStudy(long), stops: stops(),
  }, null, 2));
}
