// Read-only aggregation of issue33-live synthetic visual/recall trials.
// node spike/transport/issue33-ws-summary.ts [--rows] [auto-XXXXXX managed-YYYYYY ...]
// One compact JSON object per arm, or a JSON array of individual runs with --rows.
// Durations sum measured step times, including compactions, excluding fixture sleeps and restarts.
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

type Json = Record<string, any>;
const root = resolve(import.meta.dirname, "../../local/issue33-live");
const args = process.argv.slice(2);
const selected = new Set(args.filter(a => a !== "--rows"));
const stages = ["sequence", "text", "compact1", "between", "compact2", "blind"];
const sum = (numbers: number[]) => numbers.reduce((s, v) => s + v, 0);
const round = (value: number) => Math.round(value * 100) / 100;
const hitPct = (hit: number, input: number) => input ? round(100 * hit / input) : null;
const answer = (s: Json, expected: string) =>
  /^[RG]{8}$/.test(expected) && s.reply?.trim().split(/\r?\n/).at(-1)?.replace(/\s/g, "") === expected;
// Keep matched card pairs identifiable without including model replies.
const cardSeed = (colors: string) => /^[RG]{8}$/.test(colors)
  ? [...colors].reduce((value, c, i) => value | (Number(c === "R") << i), 0) : null;
const ws = (r: Json, frame: string) => r.transport === "websocket" && r.frame === frame;
const input = (r: Json) => (r.transport === "http" && r.status === 200) || ws(r, "input");

// Detect literal answers in earlier annotations, not every possible hint.
const literalClue = (reply: string, expected: string) => reply.split(/\r?\n/).slice(0, -1).join(" ")
  .replace(/red/gi, "R").replace(/green/gi, "G").replace(/[\s,]/g, "").includes(expected);

function metrics(steps: Json[], requests: Json[]) {
  // Frame bytes are post-rewrite uploads. The passive tap measured the other side of CAM.
  // Control, upgrade and connection totals would double-count payloads or count protocol traffic.
  const sent = requests.filter(r => input(r) || ws(r, "warmup"));
  const usage = steps.flatMap(s => s.usage).filter(u => u.inputTokens || u.cachedInputTokens);
  const tokens = sum(usage.map(u => u.inputTokens)), hit = sum(usage.map(u => u.cachedInputTokens));
  const inputs = sent.filter(input).length;
  return {
    inputs, warmups: sent.length - inputs, metered: usage.length,
    bytes: sum(sent.map(r => r.bytes)), tokens, hit, miss: tokens - hit, hitPct: hitPct(hit, tokens),
    ms: sum(steps.map(s => s.ms)), retries: sum(steps.map(s => s.attempts ?? 0)),
  };
}

function trial(name: string, j: Json) {
  const { args, requests, steps } = j as { args: string[]; requests: Json[]; steps: Json[] };
  if (!["auto", "managed"].includes(j.arm) || !["--visual", "--recall", "--meter"].every(f => args?.includes(f))
      || j.notArchived !== 0 || !Array.isArray(requests) || steps?.length !== stages.length
      || !steps.every((s, i) => s.name === stages[i] && s.status === "completed")) return [];
  const rebase = args.includes("--rebase"), drop = args.includes("--drop");
  const arm = j.arm + (rebase ? " --rebase" : "") + (drop ? " --drop" : "") + (args.includes("--canvas") ? " --canvas" : "");
  // One prompt, the two-card tool result and four read_stage results. A rebase can
  // complete a socket after input 1, and a drop can reopen one after input 3.
  // Neither a new socket nor the tap's connection-local firstTurn marks this boundary.
  let n = 0;
  const end = requests.findIndex(r => input(r) && ++n === 6);
  const next = requests.slice(end + 1).find(r => input(r) || ws(r, "warmup") || ws(r, "complete"));
  const first = metrics([steps[0]], requests.slice(0, end + 1));
  const all = metrics(steps, requests);
  if (end < 0 || first.metered !== 6 || (ws(requests[end], "input") && next?.frame !== "complete")
      || !requests.filter(r => input(r) || ws(r, "warmup")).every(r => Number.isSafeInteger(r.bytes) && r.bytes > 0)) {
    throw Error("Check the six-input boundary or missing outbound byte counts in " + name);
  }
  const visual = answer(steps[0], j.expected), blind = answer(steps[5], j.rightExpected);
  const returned: Json[] = j.returned ?? [];
  const matched = returned.filter(r => r.targetBytes === true).length;
  return [{
    name, arm, restart: args.includes("--restart"), cards: [cardSeed(j.expected), cardSeed(j.rightExpected)],
    visual, blind, both: visual && blind, priorClue: literalClue(steps[0].reply, j.rightExpected),
    fallback: requests.some(r => r.frame === "fallback" || r.frame === "observe-fallback"),
    first, all, fetches: j.fetched?.length ?? 0, returned: returned.length, matched,
    exact: matched > 0 && matched === returned.length, archived: j.notArchived === 0,
  }];
}
type Trial = ReturnType<typeof trial>[number];

function aggregate(parts: ReturnType<typeof metrics>[]) {
  const ms = parts.map(p => p.ms).sort((a, b) => a - b);
  const n = ms.length, mid = Math.floor(n / 2);
  const keys = ["bytes", "tokens", "hit", "miss", "ms", "retries"] as const;
  const totals = Object.fromEntries(keys.map(k => [k, sum(parts.map(p => p[k]))]));
  const means = Object.fromEntries(keys.map(k => [k, round(totals[k] / n)]));
  // Weight by token count. A short follow-up has less influence than a long initial turn.
  return { totals, means, hitPct: hitPct(totals.hit, totals.tokens), medianMs: (ms[mid] + ms[n - 1 - mid]) / 2 };
}
function summary(arm: string, group: Trial[]) {
  const count = (key: "visual" | "blind" | "both" | "exact" | "archived" | "restart" | "priorClue" | "fallback") => group.filter(t => t[key]).length;
  return {
    arm, n: group.length, restart: count("restart"), visual: count("visual"), blind: count("blind"), both: count("both"),
    priorClues: count("priorClue"), fallbacks: count("fallback"),
    first: aggregate(group.map(t => t.first)), all: aggregate(group.map(t => t.all)),
    fetches: sum(group.map(t => t.fetches)), matched: sum(group.map(t => t.matched)), returned: sum(group.map(t => t.returned)),
    exact: count("exact"), archived: count("archived"),
  };
}

// Only enumerate fixture directories. Names on the command line never become paths.
const names = readdirSync(root, { withFileTypes: true })
  .filter(d => d.isDirectory() && /^(auto|managed)-[\w-]+$/.test(d.name) && (!selected.size || selected.has(d.name)))
  .map(d => d.name).sort();
const rows = names.flatMap(name => {
  const file = join(root, name, "summary.json");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [];
  let data: Json;
  try { data = JSON.parse(readFileSync(file, "utf8")); }
  catch { console.error("Skipping unreadable summary in " + name); return []; }
  return trial(name, data);
});
if (selected.size && selected.size !== rows.length) console.error("Some named trials are missing, unfinished or ineligible.");
if (args.includes("--rows")) console.log(JSON.stringify(rows, null, 2));
else for (const arm of [...new Set(rows.map(r => r.arm))].sort()) {
  console.log(JSON.stringify(summary(arm, rows.filter(r => r.arm === arm))));
}
