// Offline, one tool result per response. Compare the same synthetic browser
// inspection with and without connection loss. No provider or token estimates.
import assert from "node:assert/strict";
import { globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WsContext } from "../../plugin/src/adapters/codex/ws-input.ts";
import { capacityFixture } from "./eval-v20-capacity.ts";
import { appendLayout, wsPair } from "./eval-v20-wire-long.ts";

type Pair = ReturnType<typeof wsPair>;
type Row = Pair["cam"][number];
type Active = { originals: number; urlBytes: number; extra: number; extraUrlBytes: number };
type Mode = "current" | "absolute" | "bounded";
export type Delivered = {
  interrupted: boolean; mode: Mode | "native"; row: Row;
  call: Record<string, any>; items: Record<string, any>[];
};
type Decision = Parameters<NonNullable<WsContext["deferBatch"]>>[0];
const KiB = 1024;
const budget = { minReplayFloor: 512 * KiB, maxOriginals: 24, absoluteUrlBytes: 768 * KiB,
  maxExtra: 10, maxExtraUrlBytes: 512 * KiB };
export function deferBounded(info:Decision & {extraUrlBytes:number}){
  return info.replayBytes >= budget.minReplayFloor && info.active <= budget.maxOriginals &&
    info.retiring <= budget.maxExtra && info.extraUrlBytes <= budget.maxExtraUrlBytes;
}
const sides = [72, 80, 96, 80, 104];
const zoom = { first: 35, last: 42, side: 160 };
const layoutRows = new Map([[2, 60], [6, 840], [7, 220], [12, 510], [19, 960], [22, 120],
  [27, 630], [33, 260], [34, 750], [40, 400], [46, 960], [51, 140]]);
const losses = ["layout19", "s43"];

// Account for exactly the images in the decoded upstream input since the last
// full request. Each image in this fixture is an unpinned screenshot.
function images(items: Record<string, any>[]) {
  const result: number[] = [];
  for (const item of items) if (Array.isArray(item.output)) {
    for (const part of item.output) if (part.type === "input_image") {
      result.push(Buffer.byteLength(part.image_url));
    }
  }
  return result;
}

const sum = (values: number[]) => values.reduce((n, value) => n + value, 0);
function measure(visible: number[], fresh: number[]): Active {
  const extra = visible.length - fresh.length;
  assert(extra >= 0);
  assert.deepEqual(visible.slice(extra), fresh);
  return { originals: visible.length, urlBytes: sum(visible), extra, extraUrlBytes: sum(visible.slice(0, extra)) };
}

function summarize(rows: Row[], active: Active[], ceiling: number, full: boolean) {
  const total = (value: (r: Row) => number) => rows.reduce((sum, r) => sum + value(r), 0);
  const firstRejected = rows.find(r => r.encoded > ceiling);
  return {
    totalEncoded: total(r => r.encoded), peakEncoded: Math.max(...rows.map(r => r.encoded)),
    // Local retries include both the refused delta and its replacement full input.
    proxyIngressEncoded: rows[0].ingress && total(r => r.ingress!.encoded + (r.refusedDelta?.encoded ?? 0)),
    rollovers: rows.filter(r => r.kind === "rollover").map(r => r.call),
    drops: rows.filter(r => r.kind === "drop").map(r => r.call),
    peakOriginals: Math.max(...active.map(a => a.originals)),
    peakUrlBytes: Math.max(...active.map(a => a.urlBytes)),
    peakExtra: Math.max(...active.map(a => a.extra)),
    peakExtraUrlBytes: Math.max(...active.map(a => a.extraUrlBytes)),
    originalSteps: active.reduce((n, a) => n + a.originals, 0),
    simulated: { accepted: firstRejected ? firstRejected.step - 1 : rows.length, firstRejected: firstRejected ?? null },
    rows: full ? rows.map((r, i) => ({ ...r, active: active[i] })) : undefined,
  };
}

export async function wirePolicy({ screens = 54, upstream = 1024 * KiB, full = false, observe }: {
  screens?: number; upstream?: number; full?: boolean; observe?: (frame: Delivered) => void;
} = {}) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-wire-policy-"));
  const { ctx, input, append } = capacityFixture(temp.path);
  const [file] = globSync("**/*.jsonl", { cwd: ctx.sessionsDir });
  const probe = wsPair(ctx, () => true);
  const native: Active[] = [];
  function route(drop: boolean, mode: Mode) {
    const active: Active[] = [];
    const decisions: (Decision & { call: string; urlBytes: number; extraUrlBytes: number; defer: boolean })[] = [];
    let visible: number[] = [];
    const deferBatch = (info: Decision) => {
      // The callback sees the verified prefix and current delta only. It has
      // no access to future drops, the full replay probe or later tool calls.
      const next = visible.concat(images(input.slice(-1)));
      assert.equal(next.length, info.active);
      // The oldest retiring prefix is the only additional retention. Charging
      // every new image can force a late, larger replay in the middle of a batch.
      const urlBytes = sum(next), extraUrlBytes = sum(next.slice(0, info.retiring));
      const defer = mode === "absolute" ? info.replayBytes >= budget.minReplayFloor &&
        info.active <= budget.maxOriginals && urlBytes <= budget.absoluteUrlBytes :
        deferBounded({...info,extraUrlBytes});
      decisions.push({ call: input.at(-1)!.call_id, ...info, urlBytes, extraUrlBytes, defer });
      return defer;
    };
    const context = mode === "current" ? ctx : { ...ctx, deferBatch };
    const pair = wsPair(context, call => drop && losses.includes(call));
    async function send(fresh: Record<string, any>[], sizes: number[]) {
      const sent = await pair.send(input);
      const delta = pair.cam.at(-1)!.kind === "delta";
      if (!delta) assert.deepEqual(sent, fresh);
      visible = delta ? visible.concat(images(sent)) : images(sent);
      active.push(measure(visible, sizes));
      if (observe) {
        const call = input.at(-2)!;
        observe({ interrupted: drop, mode, row: pair.cam.at(-1)!, call, items: sent });
        // All three routes share the same native trace. Count it once.
        if (mode === "current") {
          const row = pair.native.at(-1)!;
          observe({ interrupted: drop, mode: "native", row, call, items: row.kind === "delta" ? input.slice(-1) : input });
        }
      }
    }
    return { pair, active, decisions, send };
  }
  const modes = ["current", "absolute", "bounded"] as const;
  const continuous = modes.map(mode => route(false, mode));
  const interrupted = modes.map(mode => route(true, mode));
  const routes = [...continuous, ...interrupted];
  async function step() {
    if (native.length) {
      for (const { pair } of routes) pair.complete(input.at(-2));
      probe.complete(input.at(-2));
    }
    // A fresh connection at EVERY step, excluded from all delivery totals.
    // This also checks the contents of each actual drop or requested rollover.
    const fresh = await probe.send(input), sizes = images(fresh);
    native.push(measure(images(input), sizes));
    for (const r of routes) await r.send(fresh, sizes);
  }
  for (let n = 1; n <= screens; n++) {
    append(1, n >= zoom.first && n <= zoom.last ? zoom.side : sides[(n - 1) % sides.length]);
    await step();
    const rows = layoutRows.get(n);
    if (rows) {
      appendLayout(input, join(ctx.sessionsDir, file), n, rows);
      await step();
    }
  }
  for (const { pair } of routes) pair.complete();
  probe.complete();
  function compare([current, absolute, bounded]: typeof continuous) {
    function trial({ pair, active, decisions }: typeof current) {
      assert.deepEqual(current.pair.native, pair.native);
      return { ...summarize(pair.cam, active, upstream, full),
        deferred: decisions.filter(d => d.defer).length, decisions: full ? decisions : undefined };
    }
    return {
      native: summarize(current.pair.native, native, upstream, full),
      current: summarize(current.pair.cam, current.active, upstream, full),
      absolute: trial(absolute), bounded: trial(bounded),
    };
  }
  function replay(rows: Row[]) {
    return { peakEncoded: Math.max(...rows.map(r => r.encoded)), peakDecoded: Math.max(...rows.map(r => r.decoded)),
      firstRejected: rows.find(r => r.encoded > upstream) ?? null };
  }
  return {
    scene: { screens, steps: native.length, sides, zoom, layoutRows: Object.fromEntries([...layoutRows].filter(([n]) => n <= screens)),
      logBytes: input.reduce((sum, item) => sum + (typeof item.output === "string" ? Buffer.byteLength(item.output) : 0), 0) },
    budget, simulatedUpstreamEncoded: upstream,
    fullReplay: { probes: probe.cam.length, native: replay(probe.native), cam: replay(probe.cam) },
    continuous: compare(continuous), interrupted: compare(interrupted),
  };
}

if (import.meta.main) {
  process.env.CAM_LANG = "zh";
  process.env.CAM_MAX_BODY_MIB = "256";
  const { buildOf } = await import("../../plugin/src/engine.ts");
  console.log(JSON.stringify({ node: process.version, build: buildOf(),
    measurement: "Synthetic, unlimited masked deflate WS request frames in bytes. Original-steps sum active images over requests. No network or model.",
    ...await wirePolicy({ full: process.argv.includes("--full"),
      upstream: process.argv.includes("--stress") ? 640 * KiB : undefined }) }, null, 2));
}
