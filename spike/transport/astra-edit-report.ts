// Derive scores from successful model-facing sends, not audio() text in code.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { hash } from "./astra-edit-audit.ts";
import { targets, type Scene } from "./astra-edit-plan.ts";
type Json = Record<string, any>;

export function score(run: Json) {
  const scene = run.scene as Scene;
  const sent: Json[] = run.rows.filter((r: Json) => r.completed);
  const clips = sent.flatMap(r => r.fresh.map((c: Json) => ({ ...c, turn: r.turn })));
  const cam = clips.filter(c => c.path === "cam").length;
  const checks = targets[scene].flatMap((names, i) => names.map(name => {
    const turn = run.turns[i];
    const file = turn?.files[name];
    const previous = run.turns[i - 1]?.files[name];
    const eligible = file && (scene !== "overwrite" || file !== previous);
    const candidates = clips.filter(c => c.turn === i + 1 && eligible && c.sourceHash === file);
    return { turn: i + 1, name, version: file?.slice(0, 8),
      via: candidates.some(c => c.path === "cam") ? "cam" : candidates.length ? "native" : eligible ? "unverified" : "missing" };
  }));
  const count = (key: string) => sent.reduce((s, r) => s + r[key], 0);
  const finished = run.archived && !run.failed && run.turns.length === 4;
  const rendered = run.turns.some((t: Json) => t.commands.some((c: Json) => c.ffmpeg && c.code === 0))
    && targets[scene][0].some(f => f !== "line.wav" && !!run.turns[0].files[f]);
  return {
    idx: run.idx, arm: run.arm, scene, finished, rendered,
    requests: sent.length, cam, native: clips.length - cam, issued: run.history.issues,
    accepted: run.history.accepted, archivedAudio: run.history.audio,
    ffmpeg: run.turns.flatMap((t: Json) => t.commands).filter((c: Json) => c.ffmpeg && c.code === 0).length,
    checks, covered: checks.filter(c => c.via === "cam").length, required: checks.length,
    listenTurns: [1, 2, 3].filter(n => clips.some(c => c.turn === n && c.path === "cam")).length,
    textAudio: sent.filter(r => r.turn === 4).reduce((s, r) => s + r.native + r.expanded, 0),
    sameTurnCopies: sent.reduce((s, r) => s + r.expanded, 0) - cam,
    wire: count("wire"), keepWire: count("keepWire"), bytes: count("bytes"), keepBytes: count("keepBytes"),
    peak: Math.max(0, ...sent.map(r => r.wire)), keepPeak: Math.max(0, ...sent.map(r => r.keepWire)),
    history: run.history.bytes,
  };
}

export function aggregate(rows: ReturnType<typeof score>[]) {
  const totals = Object.fromEntries((["requests","cam","native","issued","accepted","archivedAudio","ffmpeg","covered",
    "required","listenTurns","textAudio","sameTurnCopies","wire","keepWire","bytes","keepBytes","history"] as const)
    .map(k => [k, rows.reduce((s, r) => s + r[k], 0)]));
  return { sessions: rows.length, ...totals, savedPct: 100 * (1 - totals.wire / totals.keepWire),
    decodedSavedPct: 100 * (1 - totals.bytes / totals.keepBytes) };
}

// The studio uses only synthetic 24 kHz mono PCM fixtures. Verify excerpts
// against the exact full source when it survives. Never use a newer version.
function pcm(b: Buffer) {
  assert(b.toString("ascii", 0, 4) === "RIFF" && b.readUInt16LE(22) === 1 &&
    b.readUInt32LE(24) === 24000 && b.readUInt16LE(34) === 16);
  for (let i = 12; i + 8 <= b.length;) {
    const n = b.readUInt32LE(i + 4);
    assert(i + 8 + n <= b.length);
    if (b.toString("ascii", i, i + 4) === "data") return b.subarray(i + 8, i + 8 + n);
    i += 8 + n + (n & 1);
  }
  throw Error("missing data");
}
function verify(dir: string, run: Json) {
  const audio = new Map<string, Buffer>();
  for (const group of ["clips", "project", "reconstructed"]) {
    if (group === "reconstructed" && !existsSync(join(dir, group))) continue;
    for (const f of readdirSync(join(dir, group), { withFileTypes: true })) {
      if (!f.isFile() || !/\.wav$/i.test(f.name)) continue;
      const bytes = readFileSync(join(dir, group, f.name));
      audio.set(hash(bytes), bytes);
    }
  }
  const counts = { exact: 0, segment: 0, sourceUnavailable: 0 };
  for (const r of run.rows.filter((r: Json) => r.completed)) for (const c of r.fresh) {
    if (c.path !== "cam") continue;
    const snapshot = audio.get(c.hash);
    assert(snapshot && snapshot.length === c.bytes);
    if (c.sourceHash === c.hash) { counts.exact++; continue; }
    const source = audio.get(c.sourceHash);
    if (!source) { counts.sourceUnavailable++; continue; }
    const lo = Math.round(c.start * 24000), hi = Math.round(c.end * 24000);
    const samples = pcm(snapshot);
    assert(samples.length === (hi - lo) * 2 && pcm(source).subarray(lo * 2, hi * 2).equals(samples));
    counts.segment++;
  }
  return counts;
}

if (import.meta.main) {
  const batch = process.argv[2];
  assert(batch && /^[a-z0-9-]{1,30}$/.test(batch));
  const dir = join(import.meta.dirname, "../../local/astra-audio");
  const reports = readdirSync(dir).filter(d => new RegExp("^edit-" + batch + "-[1-6]-[a-zA-Z0-9]{6}$").test(d))
    .map(d => join(dir,d,"result.json")).filter(f => existsSync(f))
    .map(f => {
      const run = JSON.parse(readFileSync(f,"utf8"));
      return { ...score(run), audio: verify(dirname(f), run) };
    });
  for (const r of reports) console.log(JSON.stringify(r));
  const guided = reports.filter(r => r.arm === "guided" && r.finished && r.rendered);
  if (guided.length) console.log(JSON.stringify({ guided: aggregate(guided) }));
  const available = reports.filter(r => r.arm !== "native" && r.finished && r.rendered);
  if (available.length) console.log(JSON.stringify({ available: aggregate(available) }));
  const ledger = readFileSync(join(dir, "edit-" + batch + ".jsonl"), "utf8").trim().split(/\r?\n/).map(s => JSON.parse(s));
  console.log(JSON.stringify({ sessions: ledger.filter(e => e.session).length, requests: ledger.filter(e => e.request).length,
    metered: ledger.filter(e => e.usage).length, input: ledger.reduce((s, e) => s + (e.usage?.input_tokens ?? 0), 0),
    cached: ledger.reduce((s, e) => s + (e.usage?.input_tokens_details?.cached_tokens ?? 0), 0),
    output: ledger.reduce((s, e) => s + (e.usage?.output_tokens ?? 0), 0) }));
}
