// node spike/transport/c4-report.ts run-AAAAAA run-BBBBBB [run-CCCCCC ...]
// Offline only. Compare each arm with the first one. Never print prompt,
// replies, local identifiers, paths, audio, hashes or raw parse failures.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { anchor, firstGroup, policies, type Policy } from "./astra-cycle.ts";
import { prompt } from "./c4-scene.ts";

type Json = Record<string, any>;
type Arm = Policy | "c3";
const base = join(import.meta.dirname, "../../local/c3");
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const lines = (path: string): Json[] => readFileSync(path, "utf8").trim().split(/\r?\n/).map(s => JSON.parse(s));
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const versions = Array.from({ length: 24 }, (_, i) => i + 1);
const targets = versions.map(n => n % 4 ? [n] : [anchor[n / 4 - 1], n]);

class InvalidTrial extends Error {}
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new InvalidTrial(reason);
}

function trial(root: string, name: string) {
  check(/^run-[a-zA-Z0-9]{6}$/.test(name), "Expected a run-XXXXXX directory name");
  const dir = join(root, name);
  const read = (file: string): Json => JSON.parse(readFileSync(join(dir, file), "utf8"));
  const { arm, seed, hashes, answers, targets: schedule } = read("job.json") as {
    arm: Arm; seed: number; hashes: string[]; answers: string[]; targets: number[][];
  };
  check((arm === "c3" || policies.includes(arm)) && count(seed) && seed <= 0xffffffff, "Invalid arm or seed");
  check(equal(schedule, targets) && Array.isArray(answers) && answers.length === 24 &&
    answers.every((s, i) => typeof s === "string" && ((i + 1) % 4 ? /^[123][HL]-$/ : /^[123][HL][RV]$/).test(s)),
    "Invalid schedule or answer key");
  check(new Set(hashes).size === 24 && equal(hashes, versions.map(n =>
    sha(readFileSync(join(dir, "reference", n + ".wav"))))), "Reference WAV mismatch");
  // c4-live locks [all reference hashes, prompt] before opening a turn. The
  // legacy job lacks a batch ID, so conflicting locks for a seed are ambiguous.
  const token = sha(JSON.stringify([hashes, prompt]));
  const locks = readdirSync(root).filter(f => /^c4-[a-z0-9-]{1,20}-\d+\.sha256$/.test(f) && f.endsWith("-" + seed + ".sha256"));
  check(locks.length && locks.every(f => readFileSync(join(root, f), "utf8") === token), "Missing or conflicting prompt lock");
  const active = read("active.json"), summary = read("summary.json");
  const rows = lines(join(dir, "out.jsonl"));
  check(active.open === false && equal(active.targets, targets) && summary.arm === arm && summary.status === "completed" &&
    summary.inline === 0 && summary.heard === 24 && count(summary.ms) && summary.ms > 0 &&
    summary.requests === rows.length && rows.length >= 25 && rows.length <= 35 &&
    equal(summary.groups, rows.map(r => r.groups.length)) && equal(summary.scores, rows.flatMap(r => r.scores)),
    "Incomplete or inconsistent turn");
  const calls = lines(join(dir, "data", "plugin-server.jsonl")).filter(e => e.event === "tools/call" && e.name === "cam_listen");
  check(calls.length === 24 && calls.every(e => e.fromModel === true), "Expected 24 model listens");
  const proxy = join(dir, "data", "proxy");
  const audit = readdirSync(proxy).filter(n => n.endsWith(".jsonl")).sort().flatMap(n => lines(join(proxy, n)))
    .filter(e => e.transport === "http" && e.path === "/backend-api/codex/responses");
  check(audit.length === rows.length && audit[0].threadId && audit[0].turnId &&
    audit.every(e => e.threadId === audit[0].threadId && e.turnId === audit[0].turnId && e.model === "gpt-6.3-astra"),
    "Expected one complete HTTP turn");

  const policy = arm === "c3" ? "keep" : arm;
  const cuts: { version: number; miss: number }[] = [];
  const replies: string[] = [];
  let heard = 0, first = 0, repeats = 0, ignoredScores = 0;
  let previous: number[] = [];
  for (const [i, r] of rows.entries()) {
    const e = audit[i], audio = e.rewrite?.audio;
    const step = " at request " + (i + 1);
    // Legacy C3 predates the completion observer. It still has the upstream
    // terminal event, billed usage, proxy status and completed client turn.
    check(r.n === i + 1 && (r.fresh === 0 || (i > 0 && r.fresh === 1)) && r.heard === heard + r.fresh &&
      r.heard <= 24 && r.hint === true && r.encoding === "zstd" && e.status === 200 &&
      Array.isArray(r.events) && r.events.at(-1) === "response.completed" &&
      (arm === "c3" || r.observed === true), "Invalid delivery" + step);
    const { input, cached, output } = r.usage;
    check([input, cached, output, r.wire, r.json, r.firstMs, r.elapsedMs].every(count) && input > 0 &&
      cached <= input && r.wire > 0 && r.json > 0 && r.firstMs <= r.elapsedMs, "Incomplete metering" + step);
    heard = r.heard;
    // A/B groups remain pinned even after the normal exit boundary. Check
    // their original call IDs, including every old reference inside a new pair.
    const start = firstGroup(heard, policy);
    const expected = versions.filter(id => id <= heard && (id >= start || id % 4 === 0));
    check(equal(r.groups.map((g: Json) => g.id), expected) &&
      r.groups.every((g: Json) => equal(g.clips, targets[g.id - 1])), "Missing, reintroduced or misordered group" + step);
    const clips = expected.reduce((s, id) => s + targets[id - 1].length, 0);
    check(audio?.groups === expected.length && audio.clips === clips && audio.missing === 0 &&
      (audio.omitted ?? 0) === heard - expected.length &&
      e.rewrite.encodedAfter === r.wire && e.rewrite.decodedAfter === r.json, "Proxy mismatch" + step);
    if (previous.some(id => !expected.includes(id))) cuts.push({ version: heard, miss: input - cached });
    previous = expected;
    const fresh = r.fresh ? targets[heard - 1].length : 0;
    first += fresh;
    repeats += clips - fresh;
    check(Array.isArray(r.scores) && r.scores.every((s: unknown) => Array.isArray(s) && s.length === 2 &&
      count(s[0]) && typeof s[1] === "string" && /^[123?][HL?][RV?-]$/.test(s[1])), "Invalid score log" + step);
    // Never join on revision alone. Early, late and ambiguous answers cannot
    // substitute for a missing answer on the response that heard that take.
    if (r.fresh && r.scores.length === 1 && r.scores[0][0] === heard) replies[heard - 1] = r.scores[0][1];
    else ignoredScores += r.scores.length;
  }
  check(heard === 24, "Missing deliveries");
  function score(position: number) {
    const wrong: number[] = [], missing: number[] = [];
    let correct = 0;
    for (const [i, key] of answers.entries()) {
      if (key[position] === "-") continue;
      const value = replies[i]?.[position];
      if (!value || value === "?" || value === "-") missing.push(i + 1);
      else if (value !== key[position]) wrong.push(i + 1);
      else correct++;
    }
    return { correct, wrong, missing };
  }
  // summary.usage is batch-wide. Sum only this arm's actual completed requests.
  const sum = (fn: (r: Json) => number) => rows.reduce((n, r) => n + fn(r), 0);
  const input = sum(r => r.usage.input), cached = sum(r => r.usage.cached);
  const warmInput = input - rows[0].usage.input, warmCached = cached - rows[0].usage.cached;
  const metrics = {
    requests: rows.length, first, repeats,
    zstd: sum(r => r.wire), json: sum(r => r.json),
    peakZstd: Math.max(...rows.map(r => r.wire)), peakJson: Math.max(...rows.map(r => r.json)),
    input, cached, hitPercent: 100 * cached / input, output: sum(r => r.usage.output),
    miss: input - cached, warmInput, warmCached, warmHitPercent: 100 * warmCached / warmInput, warmMiss: warmInput - warmCached,
    rotations: cuts.length, missOnCuts: cuts.reduce((s, c) => s + c.miss, 0),
    ms: summary.ms, upstreamMs: sum(r => r.elapsedMs), meanFirstMs: sum(r => r.firstMs) / rows.length,
  };
  const scores = { knocks: score(0), bell: score(1), rain: score(2) };
  // Correct in-turn answers do not rule out a later retraction. Keep this
  // separate from immediate accuracy. A negative match is not a quality gate.
  const tail = typeof summary.answer === "string" ? summary.answer : "";
  const finalReview = !tail ? "missing" :
    /未(?:收到|听到|提供)|没(?:有)?(?:收到|听到)|撤回|更正|作废|\?\?[-?RV]|retract|did not (?:receive|hear)/i.test(tail)
      ? "check-retraction" : "no-flag";
  return { seed, token, answers, report: { arm, metrics, cuts, scores, ignoredScores, finalReview } };
}

export function compare(names: string[], root = base) {
  check(names.length >= 2, "Expected two or more C4 runs");
  const trials = names.map(name => trial(root, name));
  const [ref] = trials;
  check(new Set(trials.map(t => t.report.arm)).size === trials.length, "Duplicate arm");
  check(trials.every(t => t.seed === ref.seed && t.token === ref.token && equal(t.answers, ref.answers)),
    "Different prompt, takes or answer key");
  const baseline = ref.report.metrics;
  const keys = Object.keys(baseline) as (keyof typeof baseline)[];
  const deltas = trials.slice(1).map(({ report: { arm, metrics, scores } }) => ({
    arm, versus: ref.report.arm,
    ...Object.fromEntries(keys.map(k => [k, metrics[k] - baseline[k]])) as typeof baseline,
    zstdPercent: 100 * (metrics.zstd / baseline.zstd - 1),
    knocks: scores.knocks.correct - ref.report.scores.knocks.correct,
    bell: scores.bell.correct - ref.report.scores.bell.correct,
    rain: scores.rain.correct - ref.report.scores.rain.correct,
  }));
  return { arms: trials.map(t => t.report), deltas };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(compare(process.argv.slice(2)), (_, v) => typeof v === "number" ? +v.toFixed(2) : v, 2));
  } catch (e) {
    console.error(e instanceof InvalidTrial ? e.message : "Missing or malformed C4 data");
    process.exitCode = 1;
  }
}
