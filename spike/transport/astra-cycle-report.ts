import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { anchor, firstGroup } from "./astra-cycle.ts";
type Json = Record<string, any>;
export function measure(trial: Json) {
  const rows: Json[] = trial.rows.filter((r: Json) => r.completed);
  const turns = new Set(rows.map(r => r.turn));
  assert(turns.size === 1 && !trial.failed && trial.archived);
  const count = (f: (r: Json) => number) => rows.reduce((s, r) => s + f(r), 0);
  const usage = (r: Json, key: string) => {
    const n = r.usage[key];
    assert(Number.isSafeInteger(n) && n >= 0);
    return n;
  };
  const input = count(r => usage(r, "input")), cached = count(r => usage(r, "cached"));
  const uncached = (r: Json) => usage(r, "input") - usage(r, "cached");
  const cuts = rows.filter((r, i) => i > 0 && r.first > rows[i - 1].first);
  const costs = { requests: rows.length, bytes: count(r => r.bytes), wire: count(r => r.wire),
    peakWire: Math.max(...rows.map(r => r.wire)), input, cached, miss: input - cached,
    warmMiss: input - cached - uncached(rows[0]), hit: +(100 * cached / input).toFixed(2),
    output: count(r => usage(r, "output")), cuts: cuts.length, missOnCuts: cuts.reduce((s,r) => s + uncached(r), 0) };
  if (!trial.reviews) {
    const clips = rows.flatMap(r => r.fresh);
    const primary = clips.filter(c => c.path === "cam");
    const files = trial.turns[0].files;
    const names = Array.from({ length: 24 }, (_, i) => "m" + String(i + 1).padStart(2, "0") + ".wav");
    const played = names.map(name => rows.findIndex(r => r.fresh.some((c: Json) => c.path === "cam" &&
      c.file === name && c.sourceHash === files[name])));
    const compared = [[1,8],[3,16],[5,24]].map(([ref, n]) => ({
      ref, n, bothFresh: rows.some(r => [ref,n].every(k => r.fresh.some((c: Json) =>
        c.file === names[k-1] && c.sourceHash === files[names[k-1]]))),
    }));
    const versions = new Set(names.map(name => files[name]).filter(Boolean)).size;
    const prompts = trial.turns.length;
    return { ...costs, versions: new Set(primary.map(c => c.sourceHash)).size, cam: primary.length,
      prompts, rendered: versions, firstListen: played.map(i => i + 1),
      sequential: played.every((s,i) => s >= 0 && (i === 0 || s > played[i-1])), compared,
      exactFiles: primary.filter(c => c.hash === c.sourceHash && c.hash === files[c.file]).length,
      renderOperations: trial.turns[0].commands.filter((c: Json) => c.ffmpeg && c.code === 0).length,
      native: clips.length - primary.length, expanded: count(r => r.expanded), keepWire: count(r => r.keepWire),
      keepBytes: count(r => r.keepBytes), history: trial.history };
  }
  assert.equal(trial.reviews.length, 24);
  const delivered = new Set<number>();
  for (const r of rows) {
    assert.equal(r.first, firstGroup(r.n, trial.policy));
    const ids: number[] = [];
    for (let i = r.first; i <= r.n; i++) {
      if (!(i % 4)) ids.push(anchor[i / 4 - 1]);
      ids.push(i);
    }
    assert.deepEqual(r.sent, ids);
    delivered.add(r.n);
  }
  for (let i = 1; i <= 24; i++) assert(delivered.has(i));
  const a = trial.reviews as Json[];
  const good = (k: string) => a.filter(x => x[k] === true).length;
  return { ...costs, heard: count(r => r.sent.length), knocks: good("knocks"), bell: good("bell"), rain: good("rain"),
    missed: a.filter(x => !x.knocks || !x.bell || x.rain === false).map(x => [x.n, x.review, x.key]) };
}
if (import.meta.main) {
  const batch = process.argv[2];
  assert(/^[a-z0-9-]{1,30}$/.test(batch) && batch);
  const dir = join(import.meta.dirname, "../../local/astra-audio");
  let first: string[] | undefined;
  const runs = readdirSync(dir).filter(name => name.startsWith("cycle-" + batch + "-") && existsSync(join(dir,name,"result.json")));
  for (const name of runs) {
    const trial = JSON.parse(readFileSync(join(dir, name, "result.json"), "utf8"));
    if (!trial.archived || trial.failed) { console.log(name, "incomplete", trial.rows.length); continue; }
    if (trial.hashes) {
      if (first) assert.deepEqual(trial.hashes, first);
      else first = trial.hashes;
    }
    console.log(trial.policy, JSON.stringify(measure(trial)));
  }
  const log = readFileSync(join(dir, "cycle-" + batch + ".jsonl"), "utf8").trim().split(/\r?\n/).map(s => JSON.parse(s));
  console.log(JSON.stringify({ sessions: log.filter(e => e.session).length, requests: log.filter(e => e.request).length,
    metered: log.filter(e => e.usage).length, input: log.reduce((s,e) => s + (e.usage?.input_tokens ?? 0), 0),
    cached: log.reduce((s,e) => s + (e.usage?.input_tokens_details?.cached_tokens ?? 0), 0),
    output: log.reduce((s,e) => s + (e.usage?.output_tokens ?? 0), 0) }));
}
