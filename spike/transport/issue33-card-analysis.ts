// Offline, synthetic two-card trials only. No app-server, rollout, credentials or network.
// node spike/transport/issue33-card-analysis.ts [--rows]
// The observable is the input-token increase after accounting for the previous
// response. It includes tool formatting and CAM instructions, not just image tokens.
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

type Json = Record<string, any>;
type Arm = "nativeHTTP" | "nativeWS" | "auto" | "append" | "rebase";
const base = resolve(import.meta.dirname, "../../local/issue33-live");
const mean = (xs: number[]) => xs.reduce((a,b) => a + b, 0) / xs.length;
const round = (n: number) => Number(n.toFixed(5));
function histogram(xs: number[]) {
  const counts: Record<number, number> = {};
  for (const x of xs) counts[x] = (counts[x] ?? 0) + 1;
  return counts;
}
function increase(first: Json, next: Json) {
  return next.inputTokens - first.inputTokens - first.outputTokens;
}
function correct(step: Json, key: string) {
  return step.reply?.trim().split(/\r?\n/).at(-1)?.replace(/\s/g, "") === key;
}

// Reconstruct the original issue33-live card() geometry. The RNG starts at
// 967 on each card and consumes exactly the same number of values per row.
// The only different pixels are in the opposite notches and unequal squares.
// 32 is a candidate grid width for this diagnostic, not a backend assumption.
function changes(left: string, right: string) {
  const tiles = new Set<number>();
  function rectangle(x: number, y: number, w: number, h: number) {
    for (let row = y >> 5; row <= (y + h - 1) >> 5; row++) {
      for (let col = x >> 5; col <= (x + w - 1) >> 5; col++) tiles.add(row * 20 + col);
    }
  }
  const different = [...left].flatMap((v, i) => v === right[i] ? [] : [i + 1]);
  for (const i of different) rectangle(60 + 70 * (i - 1), 554, 32, 32);
  const bottom = tiles.size;
  rectangle(131, 281, 79, 79);
  rectangle(431, 281, 79, 79);
  return { different, bottom, total: tiles.size };
}

// An exact allowlist keeps later instrumentation, alternate layouts and unrelated
// test arms out of the comparison. Restart happens after the first question.
function armOf(j: Json): Arm | undefined {
  const args: string[] = j.args;
  if (!Array.isArray(args) || !args.includes("--visual") || !args.includes("--meter")) return;
  const accepts = (...extra: string[]) => args.every(a => ["--meter", "--visual", ...extra].includes(a));
  if (j.arm === "native" && accepts("--http")) return args.includes("--http") ? "nativeHTTP" : "nativeWS";
  if (!args.includes("--recall")) return;
  if (j.arm === "auto" && accepts("--recall", "--restart")) return "auto";
  if (j.arm === "managed" && accepts("--recall", "--restart", "--rebase")) return args.includes("--rebase") ? "rebase" : "append";
}
function trial(name: string, j: Json) {
  const arm = armOf(j);
  if (!arm || j.model !== "gpt-6.2-sol" || j.notArchived !== 0 || !Array.isArray(j.requests)
      || ![j.expected, j.rightExpected].every(s => /^[RG]{8}$/.test(s))) return [];
  const native = arm.startsWith("native");
  const stages = native ? ["sequence", "text"] : ["sequence", "text", "compact1", "between", "compact2", "blind"];
  const steps: Json[] = j.steps;
  if (!Array.isArray(steps) || stages.length !== steps.length
      || steps.some((s, i) => s.name !== stages[i] || s.status !== "completed" || s.error)
      || j.actions?.join() !== "read_stage,read_stage,read_stage,read_stage" || steps[0].usage?.length !== 6) return [];
  const left: string = j.expected, right: string = j.rightExpected;
  const [first, second] = steps[0].usage;
  const blind = native ? undefined : steps[5];
  // The blind step first discovers the tool. Image delivery is between the
  // second and third requests, not between the first and second.
  const single = blind?.usage?.length === 3 && j.fetched?.length === 1 && j.returned?.length === 1
    && j.returned[0].targetBytes === true ? increase(blind.usage[1], blind.usage[2]) : null;
  return [{
    name, arm, pair: left + "/" + right, ...changes(left, right),
    input1: first.inputTokens, input2: second.inputTokens, output1: first.outputTokens, increase: increase(first, second),
    text: steps[0].usage.slice(2).map((u: Json, i: number) => increase(steps[0].usage[i + 1], u)),
    visual: correct(steps[0], left), blind: blind && correct(blind, right), single,
  }];
}
type Trial = ReturnType<typeof trial>[number];
const rows: Trial[] = [];
for (const d of readdirSync(base, { withFileTypes: true })) {
  if (!d.isDirectory() || !/^(native|auto|managed)-[\w-]+$/.test(d.name)) continue;
  const path = join(base, d.name, "summary.json");
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
  let j: Json;
  try { j = JSON.parse(readFileSync(path, "utf8")); } catch { continue; }
  rows.push(...trial(d.name, j));
}
const arms: Arm[] = ["nativeHTTP", "nativeWS", "auto", "append", "rebase"];
const summaries = arms.map(arm => {
  const matches = rows.filter(r => r.arm === arm);
  return { arm, trials: matches.length, distinctPairs: new Set(matches.map(r => r.pair)).size,
    correct: matches.filter(r => r.visual).length, increases: histogram(matches.map(r => r.increase)),
    blindCorrect: matches.filter(r => r.blind).length, single: histogram(matches.flatMap(r => r.single == null ? [] : [r.single])) };
});
function paired(ws: Arm, http: Arm) {
  const gaps = rows.filter(r => r.arm === ws).flatMap(r => {
    const same = rows.filter(h => h.arm === http && h.pair === r.pair);
    return same.length ? [round(mean(same.map(h => h.increase)) - r.increase)] : [];
  });
  return { ws, http, matched: gaps.length, httpMinusWs: histogram(gaps) };
}

// Weight each distinct ordered pair once, including pairs tested in both WS arms.
const managed = rows.filter(r => r.arm === "append" || r.arm === "rebase");
const table = [...new Set(managed.map(r => r.pair))].map(pair => {
  const same = managed.filter(r => r.pair === pair);
  const { different, bottom, total } = same[0];
  return { pair, different, bottom, total, repeats: same.length, ws: mean(same.map(r => r.increase)) };
}).sort((a,b) => a.total - b.total || a.pair.localeCompare(b.pair));
if (new Set(table.map(r => r.total)).size < 2) throw Error("Need at least two distinct card geometries");
const x = mean(table.map(r => r.total)), y = mean(table.map(r => r.ws));
const slope = mean(table.map(r => (r.total - x) * (r.ws - y))) / mean(table.map(r => (r.total - x) ** 2));
const intercept = y - slope * x;
const residual = (total: number, actual: number) => actual - intercept - slope * total;
const r2 = 1 - mean(table.map(r => residual(r.total, r.ws) ** 2)) / mean(table.map(r => (r.ws - y) ** 2));
console.log(JSON.stringify({
  summaries, paired: [paired("nativeWS", "nativeHTTP"), paired("append", "auto"), paired("rebase", "auto")],
  single: histogram(rows.flatMap(r => r.single == null ? [] : [r.single])),
  text: Array.from({ length: 4 }, (_, i) => histogram(rows.map(r => r.text[i]))),
  fit: { distinctPairs: table.length, blockPixels: 32, slope: round(slope), intercept: round(intercept), r2: round(r2) },
  table: table.map(r => ({ ...r, residual: round(residual(r.total, r.ws)) })),
  ...(process.argv.includes("--rows") ? { rows } : {}),
}, null, 2));
