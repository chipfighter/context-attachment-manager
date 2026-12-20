// Read only synthetic summaries. No Codex, proxy or network calls.
// node spike/transport/issue33-vision-summary.ts [--rows] [--edges]
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

type Json = Record<string, any>;
type Arm = "http" | "canvas" | "rebase";
type Trial = [name: string, summary: Json | null];
const edges = ["43/27","68/9","101/5","126/198","166/111","225/42"];
const groups = {
  trackedCards: ["29/165", "135/59", "82/203"],
  heldOutCards: ["11/67", "100/17", "141/85", "244/11"],
  charts: ["73/185", "143/95", "210/217"],
};
const round = (v: number) => Math.round(v * 100) / 100;
const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);
const pct = (n: number, d: number) => d ? round(100 * n / d) : null;
const cache = (input: number, hit: number) => ({ input, hit, miss: input - hit, hitPct: pct(hit, input) });
const seed = (key: string) => typeof key === "string" && /^[RG]{8}$/.test(key)
  ? [...key].reduce((s, c, i) => s | (Number(c === "R") << i), 0) : null;
const ws = (r: Json, frame: string) => r.transport === "websocket" && r.frame === frame;
const isInput = (r: Json) => r.transport === "http" || ws(r, "input");
const natural = (n: number) => Number.isSafeInteger(n) && n >= 0;
const positive = (n: number) => natural(n) && n > 0;
const requireTrial = (ok: unknown, reason: string) => { if (!ok) throw new Error(reason); };

function trial(name: string, j: Json, arm: Arm, pair: string, chart: boolean, legacy: boolean) {
  const first = j.steps?.[0], usage: Json[] = first?.usage, requests: Json[] = j.requests;
  const http = arm === "http";
  requireTrial(j.model === "gpt-6.2-sol" && name.startsWith(j.arm + "-"), "model or arm mismatch");
  requireTrial(first?.name === "sequence" && first.status === "completed" && !first.error, "first turn failed or missing");
  requireTrial(j.notArchived === 0, "archive unconfirmed");
  requireTrial(!first.attempts && Array.isArray(usage) && usage.length === 6 && usage.every(u =>
    positive(u.inputTokens) && natural(u.outputTokens) && natural(u.cachedInputTokens) && u.cachedInputTokens <= u.inputTokens),
    "expected six CLI usage entries without retries");
  requireTrial(j.actions?.join() === "read_stage,read_stage,read_stage,read_stage" && first.tools?.length === 5 &&
    first.tools.every((t: string) => t.endsWith(":completed")), "unexpected tool sequence");
  requireTrial(Array.isArray(requests), "missing outbound measurements");

  // A rebase may end a socket after input 1. Count model responses across
  // sockets. Only add the outbound warmup and input payloads once.
  let count = 0;
  const end = requests.findIndex(r => isInput(r) && ++count === 6);
  requireTrial(end >= 0, "fewer than six outbound inputs");
  const turn = requests.slice(0, end + 1), inputs = turn.filter(isInput);
  const warmups = turn.filter(r => ws(r, "warmup"));
  requireTrial(!turn.some(r => ["fallback", "observe-fallback"].includes(r.frame)) &&
    inputs.every(r => r.path === "responses" && r.auto === true && !r.omitted && positive(r.bytes) &&
      (http ? r.transport === "http" && r.status === 200 : ws(r, "input") && r.managed === true)) &&
    warmups.every(r => !http && positive(r.bytes)), "fallback, mixed transport or invalid upload");
  if (!http) {
    const next = requests.slice(end + 1).find(r => isInput(r) || ws(r, "warmup") || ws(r, "complete"));
    requireTrial(next?.frame === "complete", "unconfirmed websocket turn boundary");
  }
  requireTrial(inputs[1].images === 2 && (arm === "canvas"
    ? ws(inputs[1], "input") && inputs[1].canvas === true && inputs[1].wireImages === 2 && inputs[1].delta === false
    : !inputs.some(r => r.canvas)), "two-image upload or canvas flag mismatch");
  if (!http) requireTrial(inputs[1].delta === false && inputs[1].wireImages === 2 &&
    inputs.slice(2).every(r => r.delta === true && r.wireImages === 0), "images resent or no incremental continuation");

  // Audit observes originals before CAM rewrites them. A CLI usage event
  // survives a lost HTTP trailer in older audit logs. Check both when present.
  const frames: Json[] = legacy ? [] : j.frames?.filter((r: Json) => r.generate === true).slice(0, 6) ?? [];
  const hashes: string[] | null = frames[1]?.imageDetails?.map((v: Json) => v.hash) ?? null;
  if (!legacy) {
    requireTrial(frames.length === 6 && frames.every(f => f.transport === (http ? "http" : "ws")) &&
      hashes?.length === 2 && hashes.every(h => /^[a-f0-9]{12}$/.test(h)), "missing original image digests or audit inputs");
    requireTrial(frames.every(({ usage: u }, i) => !u || (u.input_tokens === usage[i].inputTokens &&
      u.output_tokens === usage[i].outputTokens && u.input_tokens_details?.cached_tokens === usage[i].cachedInputTokens)),
      "audit and CLI usage disagree");
  }
  const answer = first.reply?.trim().split(/\r?\n/).at(-1)?.replace(/\s/g, "");
  const score = chart ? j.chart?.correct : Number(answer === j.expected);
  const points = j.args.includes("--edges") ? 9 : 8;
  if (chart) requireTrial(j.chart?.total === points && j.chart.points?.length === points &&
    j.chart.points.filter((p: boolean) => p === true).length === score, "missing or inconsistent chart score");
  else requireTrial(typeof first.reply === "string" && /^[RG]{8}$/.test(j.expected), "missing card answer or key");
  const input = sum(usage.map(u => u.inputTokens)), hit = sum(usage.map(u => u.cachedInputTokens));
  const warmupBytes = sum(warmups.map(r => r.bytes));
  const [one, two] = usage;
  return { name, arm, pair, kind: chart ? "chart" : "cards", hashes, legacy,
    auditCompleted: legacy ? null : frames.filter(f => f.completed).length,
    score, maxScore: chart ? points : 1, format: chart ? j.chart.format : /^[RG]{8}$/.test(answer),
    bytes: sum(inputs.map(r => r.bytes)) + warmupBytes, warmupBytes, ...cache(input, hit),
    afterImage: cache(input - one.inputTokens, hit - one.cachedInputTokens),
    input1: one.inputTokens, output1: one.outputTokens, input2: two.inputTokens,
    increase: two.inputTokens - one.inputTokens - one.outputTokens };
}
type Row = ReturnType<typeof trial>;

function totals(rows: Row[]) {
  const total = (key: "bytes" | "input" | "hit" | "miss" | "increase" | "score" | "maxScore") => sum(rows.map(r => r[key]));
  return { n: rows.length, bytes: total("bytes"), ...cache(total("input"), total("hit")),
    afterImage: cache(sum(rows.map(r => r.afterImage.input)), sum(rows.map(r => r.afterImage.hit))),
    increase: total("increase"),
    meanIncrease: rows.length ? round(total("increase") / rows.length) : null,
    score: total("score"), maxScore: total("maxScore") };
}

export function summarize(trials: Trial[], details = false, edgeTest = false) {
  const plan = edgeTest ? { edges } : groups;
  const issues: Json[] = [], rows: Row[] = [];
  for (const [name, j] of trials) {
    if (!j) { issues.push({ name, reason: "missing or unreadable summary" }); continue; }
    const args: string[] = j.args;
    if (!Array.isArray(args) || !args.includes("--visual") || !["auto", "managed"].includes(j.arm)) continue;
    const pair = seed(j.expected) + "/" + seed(j.rightExpected);
    const legacy = !args.includes("--audit");
    if (legacy && !(j.arm === "auto" && groups.trackedCards.includes(pair) && args.includes("--meter") && args.includes("--recall"))) continue;
    if (edgeTest !== args.includes("--edges") || (edgeTest && legacy)) continue;
    const chart = edgeTest || args.includes("--chart");
    if (j.arm === "managed" && !args.includes("--rebase")) continue;
    const arm: Arm = j.arm === "auto" ? "http" : args.includes("--canvas") ? "canvas" : "rebase";
    try {
      const allowed = ["--visual", "--recall", "--restart", legacy ? "--meter" : "--audit", edgeTest ? "--edges" : "--chart",
        ...(j.arm === "managed" ? ["--rebase", "--canvas"] : [])];
      requireTrial(args.every(a => allowed.includes(a)) && (arm !== "canvas" || args.includes("--rebase")), "unexpected variant");
      requireTrial((edgeTest ? edges : chart ? groups.charts : [...groups.trackedCards, ...groups.heldOutCards]).includes(pair), "outside planned pairs");
      rows.push(trial(name, j, arm, pair, chart, legacy));
    } catch (e) {
      issues.push({ name, arm, pair, reason: e instanceof TypeError ? "invalid summary shape" : (e as Error).message });
    }
  }
  const fresh: Row[] = [];
  const summaries = Object.entries(plan).map(([group, pairs]) => {
    const http: Row[] = [], canvas: Row[] = [], rebase: Row[] = [], matched: Json[] = [];
    for (const pair of pairs) {
      const pick = (arm: Arm) => {
        const candidates = rows.filter(r => r.pair === pair && r.arm === arm);
        if (candidates.length === 1) return candidates[0];
        issues.push({ group, pair, arm, reason: candidates.length ? "duplicate trials" : "missing eligible trial",
          names: candidates.map(r => r.name) });
      };
      const h = pick("http"), c = pick("canvas"), w = pick("rebase");
      if (!h || !c || !w) continue;
      if (w.hashes?.join() !== c.hashes?.join() || (!h.legacy && h.hashes?.join() !== c.hashes?.join())) {
        issues.push({ group, pair, reason: "ordered original digests differ", names: [h.name, w.name, c.name] });
        continue;
      }
      http.push(h); canvas.push(c); rebase.push(w);
      if (group !== "trackedCards") fresh.push(h, w, c);
      matched.push({ pair, evidence: h.legacy ? "same seeds only (legacy HTTP)" : "ordered original digests" });
    }
    const a = totals(http), b = totals(canvas);
    return { group, planned: pairs.length, matched, http: a, rebase: totals(rebase), canvas: b, savedBytesPct: pct(a.bytes - b.bytes, a.bytes) };
  });
  // Aggregate only transport metrics. A whole color sequence and one answer
  // on a multi-question chart are not comparable scoring units.
  const newTasks = Object.fromEntries(["http", "rebase", "canvas"].map(arm => {
    const { score, maxScore, ...metrics } = totals(fresh.filter(r => r.arm === arm));
    return [arm, metrics];
  }));
  return { summaries, newTasks, issues, ...(details ? { rows } : {}) };
}

if (import.meta.main) {
  const edgeTest = process.argv.includes("--edges");
  const root = resolve(import.meta.dirname, edgeTest ? "../../local/issue33-edges" : "../../local/issue33-live");
  const names = existsSync(root) ? readdirSync(root, { withFileTypes: true })
    .filter(d => d.isDirectory() && /^(auto|managed)-[\w-]+$/.test(d.name)).map(d => d.name).sort() : [];
  const trials: Trial[] = names.map(name => {
    const path = join(root, name, "summary.json");
    try { if (lstatSync(path).isFile()) return [name, JSON.parse(readFileSync(path, "utf8"))]; } catch { /* unconfirmed */ }
    return [name, null];
  });
  console.log(JSON.stringify(summarize(trials, process.argv.includes("--rows"), edgeTest), null, 2));
}
