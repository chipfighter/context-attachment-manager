import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compare } from "./c4-report.ts";
import { prompt } from "./c4-scene.ts";

const names = ["run-AAAAAA", "run-BBBBBB"];
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const root = () => mkdtempDisposableSync(join(tmpdir(), "cam-c4-report-"));

// The test stores only dummy payloads. Generate the two windows independently
// of the report and keep all comparison groups pinned across each rotation.
function fixture(base: string, change?: (rows: Record<string, any>[]) => void) {
  const targets = Array.from({ length: 24 }, (_, i) =>
    (i + 1) % 4 ? [i + 1] : [[1, 2, 3, 5, 7, 9][Math.floor(i / 4)], i + 1]);
  const answers = targets.map(t => t.length === 1 ? "1L-" : "2HV");
  const hashes = targets.map((_, i) => sha("wav-" + i));
  writeFileSync(join(base, "c4-test-0.sha256"), sha(JSON.stringify([hashes, prompt])));
  for (const [index, name] of names.entries()) {
    const dir = join(base, name), arm = index ? "batch" : "c3";
    const save = (file: string, data: unknown) => writeFileSync(join(dir, file), JSON.stringify(data));
    const lines = (file: string, data: unknown[]) => writeFileSync(join(dir, file), data.map(r => JSON.stringify(r)).join("\n"));
    mkdirSync(join(dir, "data", "proxy"), { recursive: true });
    mkdirSync(join(dir, "reference"));
    targets.forEach((_, i) => writeFileSync(join(dir, "reference", i + 1 + ".wav"), "wav-" + i));
    save("job.json", { arm, seed: 0, targets, hashes, answers });
    save("active.json", { open: false, targets });
    let kept: {id: number; clips: number[]}[] = [];
    const rows = Array.from({ length: 25 }, (_, heard) => {
      const cut = index && [7, 11, 15, 19, 23].includes(heard);
      if (cut) kept = kept.filter(g => g.clips.length === 2 || g.id >= heard - 2);
      if (heard) kept.push({ id: heard, clips: targets[heard - 1] });
      return { n: heard + 1, heard, fresh: Number(heard > 0), groups: structuredClone(kept),
        hint: true, observed: !!index, encoding: "zstd", events: ["response.completed"],
        wire: 1 + kept.length, json: 2 + kept.length, firstMs: 1, elapsedMs: 2,
        usage: { input: 100, cached: !heard ? 0 : cut ? 80 : 99, output: 1 },
        scores: heard ? [[heard, answers[heard - 1]]] : [] };
    });
    if (index) change?.(rows);
    lines("out.jsonl", rows);
    save("summary.json", { arm, status: "completed", inline: 0, heard: 24, ms: 80, requests: rows.length,
      groups: rows.map(r => r.groups.length), scores: rows.flatMap(r => r.scores) });
    lines("data/plugin-server.jsonl", targets.map(() => ({ event: "tools/call", name: "cam_listen", fromModel: true })));
    lines("data/proxy/test.jsonl", rows.map(r => ({ transport: "http", path: "/backend-api/codex/responses",
      status: 200, threadId: name, turnId: "a", model: "gpt-6.3-astra",
      rewrite: { encodedAfter: r.wire, decodedAfter: r.json, audio: {
        groups: r.groups.length, clips: r.groups.flatMap(g => g.clips).length, missing: 0,
        omitted: r.heard - r.groups.length } } })));
  }
}

test("count required A/B clips once, retained copies separately, and cache misses on actual cuts", () => {
  using temp = root();
  fixture(temp.path);
  const { arms: [a, b], deltas: [delta] } = compare(names, temp.path);
  assert.deepEqual([a.metrics.first, a.metrics.repeats, a.metrics.zstd, a.metrics.json], [30, 336, 325, 350]);
  assert.deepEqual([b.metrics.first, b.metrics.rotations, b.metrics.missOnCuts], [30, 5, 100]);
  assert.deepEqual([b.metrics.miss, b.metrics.warmMiss, b.metrics.hitPercent], [219, 119, 91.24]);
  assert.equal(delta.miss, 95);
  assert(delta.repeats < 0 && delta.zstd < 0);
  assert.deepEqual([b.scores.knocks.correct, b.scores.bell.correct, b.scores.rain.correct], [24, 24, 6]);
});

test("flag a final retraction even when the intermediate scores are all correct", () => {
  using temp = root();
  fixture(temp.path);
  const file = join(temp.path, names[1], "summary.json");
  const summary = JSON.parse(readFileSync(file, "utf8"));
  for (const [answer, expected] of [["此前两版未收到原声，评分应更正", "check-retraction"],
    ["最后一版雨声更响", "no-flag"], ["", "missing"]]) {
    writeFileSync(file, JSON.stringify({ ...summary, answer }));
    const arm = compare(names, temp.path).arms[1];
    assert.equal(arm.scores.knocks.correct, 24);
    assert.equal(arm.finalReview, expected);
  }
});

test("no credit for early, late or duplicate scores, distinguish unanswered components from wrong ones", () => {
  using temp = root();
  fixture(temp.path, rows => {
    rows[0].scores = [[1, "1L-"]];
    rows[1].scores = [];
    rows[2].scores = [[1, "1L-"]];
    rows[3].scores.push([3, "1L-"]);
    rows[4].scores = [[4, "1?R"]];
    rows[24].scores = [[24, "2H-"]];
  });
  const { scores, ignoredScores } = compare(names, temp.path).arms[1];
  assert.equal(ignoredScores, 4);
  assert.deepEqual(scores.knocks, { correct: 20, missing: [1, 2, 3], wrong: [4] });
  assert.deepEqual(scores.bell, { correct: 20, missing: [1, 2, 3, 4], wrong: [] });
  assert.deepEqual(scores.rain, { correct: 4, missing: [24], wrong: [4] });
});

test("reject incomplete, non-comparable or reintroduced groups even when totals look plausible", () => {
  for (const change of [
    (r: any[]) => r.pop(),
    (r: any[]) => r[4].groups.at(-1).clips.reverse(),
    (r: any[]) => r[8].groups.unshift(r[1].groups[0]),
    (r: any[]) => r[7].groups.shift(),
    (r: any[]) => r[3].usage.cached = null,
    (r: any[]) => r[2].encoding = "identity",
    (r: any[]) => r[5].observed = false,
  ]) {
    using dir = root();
    fixture(dir.path, change);
    assert.throws(() => compare(names, dir.path));
  }
});

test("check both audio banks, answer keys and the original prompt lock", () => {
  using temp = root();
  fixture(temp.path);
  const path = join(temp.path, names[1], "job.json");
  const job = JSON.parse(readFileSync(path, "utf8"));
  job.answers[0] = "2H-";
  writeFileSync(path, JSON.stringify(job));
  assert.throws(() => compare(names, temp.path), /answer key/);
  writeFileSync(join(temp.path, names[1], "reference", "4.wav"), "another");
  assert.throws(() => compare(names, temp.path), /WAV/);
  writeFileSync(join(temp.path, "c4-test-0.sha256"), "different");
  assert.throws(() => compare(names, temp.path), /prompt/);
});
