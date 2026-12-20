// Offline. Pass complete results.json files, or use the published CSV. --csv prints validated rows only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

type Row = {
  mode: string; run: number; arm: string; step: number; input: number | null; cached: number | null;
  bytes: number; wire: number; correct: boolean | null;
};
const arms = ["keep", "immediate", "threshold", "compact"];
const steps = [1, 2, 3, 4, 5, 0, 6, 7, 8];
const windows = [
  ["all", steps], ["3–8 + compact", steps.slice(2)], ["1–8", steps.filter(s => s !== 0)],
  ["2–8", steps.filter(s => s >= 2)], ["3–5", [3, 4, 5]], ["compact cost", [0]], ["6–8", [6, 7, 8]],
] as const;
const columns = ["mode", "run", "arm", "step", "input", "cached", "uncached", "bytes", "wire", "correct"] as const;
const header = columns.join(",");
const uncached = (row: Row) => row.input === null || row.cached === null ? null : row.input - row.cached;
function archived(): Row[] {
  const path = new URL("../../eval/archive/media-cache/policies.csv", import.meta.url);
  const [first, ...lines] = readFileSync(path, "utf8").trim().split(/\r?\n/);
  assert.equal(first, header);
  return lines.map(line => {
    const fields = line.split(",");
    const [mode, run, arm, step, input, cached, missed, bytes, wire, correct] = fields;
    assert(fields.length === columns.length && run && step && bytes && wire && ["true", "false", ""].includes(correct));
    const row = { mode, run: +run, arm, step: +step, input: input === "" ? null : +input,
      cached: cached === "" ? null : +cached, bytes: +bytes, wire: +wire, correct: correct === "" ? null : correct === "true" };
    assert.equal(missed, String(uncached(row) ?? ""));
    return row;
  });
}

const args = process.argv.slice(2);
const files = args.filter(arg => arg !== "--csv");
const models = new Map<string, string>();
const rows: Row[] = files.length ? files.flatMap(file => {
  const { mode, model, rows } = JSON.parse(readFileSync(file, "utf8").trim());
  assert(typeof model === "string" && model && Array.isArray(rows) && rows.length, file);
  assert(!models.has(mode) || models.get(mode) === model, "Mixed models for " + mode);
  models.set(mode, model);
  return rows.map((row: Row) => ({ ...row, mode }));
}) : archived();
const keys = new Set<string>();
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
assert(rows.length, "No results");
for (const r of rows) {
  const key = [r.mode, r.run, r.arm, r.step].join("/");
  assert(["frames", "native"].includes(r.mode) && [1, 2].includes(r.run) && arms.includes(r.arm) && steps.includes(r.step), key);
  assert(!keys.has(key), "Duplicate " + key);
  keys.add(key);
  assert(count(r.bytes) && count(r.wire) && (r.step === 0 ? r.correct === null : typeof r.correct === "boolean"), key);
  assert((r.input === null || count(r.input)) && (r.cached === null || count(r.cached)), key);
  assert(r.input === null || r.cached === null || r.cached <= r.input, key);
}
const modes = [...new Set(rows.map(r => r.mode))].sort();
for (const mode of modes) for (const arm of arms) for (const run of [1, 2]) {
  const group = rows.filter(r => r.mode === mode && r.arm === arm && r.run === run);
  assert.deepEqual(group.map(r => r.step), steps, `Incomplete or out of order for ${mode}/${run}/${arm}`);
}

function stats(group: Row[]) {
  const sum = (key: "input" | "cached" | "bytes" | "wire") =>
    group.some(r => r[key] === null) ? null : group.reduce((n, r) => n + r[key]!, 0);
  const input = sum("input"), cached = sum("cached");
  const missing = group.filter(r => r.input === null || r.cached === null).length;
  const later = group.filter(r => r.step > 1 && r.cached !== null);
  const scored = group.filter(r => r.correct !== null);
  return { n: group.length, missing, input, cached, hitPct: input && cached !== null ? +(100 * cached / input).toFixed(2) : null,
    uncached: input === null || cached === null ? null : input - cached, bytes: sum("bytes"), wire: sum("wire"),
    laterZero: later.filter(r => r.cached === 0).length, correct: scored.filter(r => r.correct).length + "/" + scored.length };
}

if (args.includes("--csv")) {
  console.log(header);
  for (const row of rows) console.log(columns.map(key => key === "uncached" ? uncached(row) : row[key]).join(","));
} else {
  console.log("Step 0 = compaction after step 5. Missing usage leaves affected totals null. laterZero counts known zeros in steps 2–8.");
  for (const mode of modes) {
    console.log(mode, models.get(mode) ?? "");
    console.table(windows.flatMap(([window, included]) => arms.map(arm => {
      const group = rows.filter(r => r.mode === mode && r.arm === arm && included.some(s => s === r.step));
      return { window, arm, ...stats(group) };
    })));
  }
}
