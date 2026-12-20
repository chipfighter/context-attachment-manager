// Offline. Read the anonymized, fixed-column CSV, or pass complete results.json files from the live runner.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

type Row = {
  mode: string; run: number; arm: string; step: number; input: number; cached: number;
  bytes: number; wire: number; firstMs: number; ms: number; answer: string;
};
function archived(): Row[] {
  const [header, ...lines] = readFileSync(new URL("../../eval/archive/media-cache/results.csv", import.meta.url), "utf8").trim().split(/\r?\n/);
  assert.equal(header, "mode,run,arm,step,input,cached,bytes,wire,firstMs,ms,answer");
  return lines.map(line => {
    const [mode, run, arm, step, input, cached, bytes, wire, firstMs, ms, answer] = line.split(",");
    return { mode, run: +run, arm, step: +step, input: +input, cached: +cached, bytes: +bytes, wire: +wire,
      firstMs: +firstMs, ms: +ms, answer };
  });
}
const files = process.argv.slice(2);
const rows = files.length ? files.flatMap(file => {
  const { mode, rows } = JSON.parse(readFileSync(file, "utf8"));
  return (rows as Row[]).map(row => ({ ...row, mode }));
}) : archived();
const expected = ["9", "1", "ALPHA", "BRAVO", "CHARLIE", "SECOND", "DELTA", "ECHO"];
function stats(rows: Row[]) {
  const sum = (key: "input" | "cached" | "bytes" | "wire") => rows.reduce((n, row) => n + row[key], 0);
  const input = sum("input"), cached = sum("cached");
  const later = rows.filter(r => r.step > 1);
  const times = later.map(r => r.firstMs).sort((a, b) => a - b);
  return { n: rows.length, input, cached, hitPct: (100 * cached / input).toFixed(2), uncached: input - cached,
    bytes: sum("bytes"), wire: sum("wire"), laterZero: later.filter(r => !r.cached).length,
    laterFirstMs: (times[(times.length - 1) >> 1] + times[times.length >> 1]) / 2,
    correct: rows.filter(r => expected[r.step - 1] === r.answer).length };
}
for (const mode of new Set(rows.map(r => r.mode))) {
  const data = rows.filter(r => r.mode === mode);
  assert(["frames", "native"].includes(mode));
  const runs = Array.from(new Set(data.map(r => r.run))).sort();
  assert.deepEqual(runs.slice(0, 4), [1, 2, 3, 4]);
  console.log(mode);
  console.table(runs.map(run => {
    const group = data.filter(r => r.run === run);
    const arm = ["keep", "batch", "batch", "keep", "keep"][run - 1];
    assert.deepEqual(group.map(r => r.step), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert(group.every(r => r.arm === arm && r.cached >= 0 && r.input >= r.cached && r.firstMs > 0 && r.ms >= r.firstMs));
    return { run, arm, ...stats(group) };
  }));
  console.table(["keep", "batch"].flatMap(arm => {
    const primary = data.filter(r => r.run <= 4 && r.arm === arm);
    return [1, 2, 3].map(from => ({ arm, from, ...stats(primary.filter(r => r.step >= from)) }));
  }));
}
