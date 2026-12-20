// Offline WS replays. Only the decoded upstream request has a synthetic
// ceiling. The local decoder must still be able to accept the raw history.
import assert from "node:assert/strict";
import { globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capacityFixture } from "./eval-v20-capacity.ts";
import { appendLayout, wsPair } from "./eval-v20-wire-long.ts";

type Row = ReturnType<typeof wsPair>["cam"][number];
type Scene = { name: string; sides: number[]; logs: Record<number, number>; drops: string[] };
const KiB = 1024;
const catalog = {
  // Compare thumbnail grids, zoom in on defects, then return to the grid.
  name: "catalog", sides: Array.from({ length: 31 }, (_, i) =>
    i >= 7 && i < 13 ? 120 : [64, 72, 80, 72][i % 4]),
  logs: { 4: 100, 12: 260, 14: 80, 19: 360, 23: 140, 28: 240 },
  drops: ["layout12", "s13", "layout14", "s16", "layout23", "s24", "s26", "s31"],
};
const dashboard = {
  // Inspect a list with long layout dumps before and after changing filters.
  name: "dashboard", sides: Array.from({ length: 36 }, (_, i) => [56, 72, 64, 88, 96][i % 5]),
  logs: { 3: 720, 9: 450, 14: 320, 15: 480, 18: 740, 24: 360, 30: 540, 34: 420 },
  drops: ["s9", "layout14", "layout15", "s21", "layout24", "s25", "s32", "s34", "layout34", "s36"],
};
const scenes = [catalog, dashboard, { ...dashboard, name: "dashboard-continuous", drops: [] }];

// checkTools in wsPair already checks exact original bytes, all tool calls
// and text, and first delivery. Also audit the reconstructed visible suffix
// on every full request, including replays ending with a non-image result.
export function auditSuffix(items: Record<string, any>[], screens: number, retired: number) {
  const visible = items.filter(item => Array.isArray(item.output) &&
    item.output.some((p: Record<string, any>) => p.type === "input_image")).map(item => item.call_id);
  const omitted = screens - visible.length;
  assert(omitted >= retired, "retired screenshot reappeared");
  assert(visible.length >= Math.min(5, screens), "recent screenshot missing");
  assert.deepEqual(visible, Array.from({ length: visible.length }, (_, i) => "s" + (omitted + i + 1)));
  return omitted;
}

async function run(scene: Scene, fullLimit?: number) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-replay-wire-"));
  const { ctx, input, append } = capacityFixture(temp.path);
  const [file] = globSync("**/*.jsonl", { cwd: ctx.sessionsDir });
  const pair = wsPair(fullLimit === undefined ? ctx : { ...ctx, fullLimit }, call => scene.drops.includes(call));
  let retired = 0;
  const confirmed = new Set<string>();
  async function send(screens: number) {
    if (pair.cam.length) pair.complete(input.at(-2));
    const items = await pair.send(input);
    const row = pair.cam.at(-1)!;
    if (row.kind !== "delta") {
      if (fullLimit === undefined) retired = auditSuffix(items, screens, retired);
      else {
        const kept = new Set(items.filter(i => Array.isArray(i.output) &&
          i.output.some((p: Record<string, any>) => p.type === "input_image")).map(i => i.call_id));
        assert(kept.has("s"+screens), "latest screenshot missing");
        for (const id of confirmed) assert(!kept.has(id), "retired screenshot reappeared");
        for (let i=1;i<=screens;i++) if (!kept.has("s"+i)) confirmed.add("s"+i);
      }
    }
    return row.decoded <= (fullLimit ?? Infinity);
  }
  try {
    for (const [i, side] of scene.sides.entries()) {
      const n = i + 1;
      append(1, side);
      if (!await send(n)) break;
      if (scene.logs[n]) {
        appendLayout(input, join(ctx.sessionsDir, file), n, scene.logs[n]);
        if (!await send(n)) break;
      }
    }
  } catch (error) {
    if (fullLimit === undefined || !(error instanceof Error && error.message === "full replay exceeds limit")) throw error;
    // The native frame is recorded before prepare. No CAM request went
    // upstream. A delta here means the local retry was an active rollover.
    const { step, call, kind } = pair.native.at(-1)!;
    assert.equal(step, pair.cam.length + 1);
    return { ...pair, refused: { step, call, kind: kind === "delta" ? "rollover" : kind, reason: "local" } };
  }
  if (pair.cam.at(-1)!.decoded <= (fullLimit ?? Infinity)) pair.complete();
  return { ...pair, refused: null };
}

function summarize(trace: Row[], steps: number, limit: number, full: boolean,
    refused: Awaited<ReturnType<typeof run>>["refused"] = null) {
  const over = trace.find(r => r.decoded > limit);
  const stop = over ? { step: over.step, call: over.call, kind: over.kind, reason: "upstream", decoded: over.decoded } : refused;
  const rows = trace.slice(0, over?.step);
  const accepted = stop ? stop.step - 1 : rows.length;
  assert(stop || accepted === steps);
  return { complete: accepted === steps, accepted, stop,
    drops: rows.filter(r => r.kind === "drop").length + Number(refused?.kind === "drop"),
    rollovers: rows.filter(r => r.kind === "rollover").length + Number(refused?.kind === "rollover"),
    totalEncoded: rows.reduce((sum, r) => sum + r.encoded, 0),
    totalDecoded: rows.reduce((sum, r) => sum + r.decoded, 0),
    peakDecoded: Math.max(0, ...rows.map(r => r.decoded)),
    rows: full ? rows : undefined };
}

export async function replayWire(scene: Scene, limits = [192, 512, 640, 768, 2048].map(n => n * KiB), full = false) {
  // Native frames have no proxy state. The original CAM trace is independent
  // of the simulated upstream and can be truncated at its first rejection.
  // Every limit-aware run gets its own selection and rollout directories.
  const baseline = await run(scene);
  const steps = scene.sides.length + Object.keys(scene.logs).length;
  assert.equal(baseline.cam.length, steps);
  const trials = [];
  for (const limit of limits) {
    const candidate = await run(scene, limit);
    assert.deepEqual(candidate.native, baseline.native.slice(0, candidate.native.length));
    if (baseline.cam.every(row => row.decoded <= limit)) assert.deepEqual(candidate.cam, baseline.cam);
    const score = (rows: Row[]) => summarize(rows, steps, limit, full);
    trials.push({ limit, native: score(baseline.native), current: score(baseline.cam),
      candidate: summarize(candidate.cam, steps, limit, full, candidate.refused) });
  }
  return { scene, steps, trials };
}

if (import.meta.main) {
  process.env.CAM_LANG = "zh";
  process.env.CAM_MAX_BODY_MIB = "256";
  delete process.env.CAM_CODEX_REPLAY_MIB;
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const runs = [];
  for (const scene of scenes) runs.push(await replayWire(scene, undefined, process.argv.includes("--full")));
  console.log(JSON.stringify({ node: process.version, build: buildOf(),
    measurement: "Synthetic decoded upstream limits in bytes. Masked deflate frames include upstream rejections, exclude local refusals. No network or model.",
    runs }, null, 2));
}
