// Two independent clients run the same scripted actions. Native never loads
// selection or proxy state. Run this script at each build to compare CAM.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";
import { checkTools, wsPair } from "./eval-v20-wire-long.ts";
import { holdout, laptop, scenes, script, type Scene, type Step } from "./eval-v20-tight-scenes.ts";

type Json = Record<string, any>;
type Row = Pick<ReturnType<typeof wsPair>["cam"][number], "step" | "call" | "kind" | "decoded" | "encoded" | "originals">;
const opts = { masked: true, deflate: true, maxBytes: 32 * 1024 ** 2 };
const prompt = (scene: Scene) => ({ type: "message", role: "user", content: [{ type: "input_text", text: scene.prompt }] });
const response = (step: Step, cam: boolean) => ({ type: "message", role: "assistant", phase: "commentary",
  content: [{ type: "output_text", text: [step.reply, ...(cam ? step.notes : [])].join("\n") }] });
const request = (input: Json[], previous_response_id?: string) => Buffer.from(JSON.stringify({
  type: "response.create", model: "synthetic", client_metadata: { thread_id: THREAD, turn_id: "t" },
  previous_response_id, input,
}));

// Counterfactual lower bound at forced text-only replays, even after a
// failure. Keep all messages/calls and the latest complete screenshot.
// Empty older outputs cost less than even the shortest valid placeholder.
function logFloors(scene: Scene, steps: Step[]) {
  const input: Json[] = [prompt(scene)], floors = [];
  let rawLogs = 0, encodedLogs = 0;
  let latest: Json | undefined;
  for (const [i, step] of steps.entries()) {
    if (i) input.push(response(steps[i - 1], true));
    input.push(step.call, step.result);
    const { output, call_id } = step.result;
    if (Array.isArray(output)) {
      latest = step.result;
      continue;
    }
    rawLogs += Buffer.byteLength(output);
    encodedLogs += Buffer.byteLength(JSON.stringify(output));
    if (!scene.drops.includes(call_id)) continue;
    assert(latest);
    const minimal = input.map(item => Array.isArray(item.output) && item !== latest ? { ...item, output: [] } : item);
    floors.push({ call: call_id, latest: latest.call_id, rawLogs, encodedLogs,
      latestOutputBytes: Buffer.byteLength(JSON.stringify(latest.output)), decodedFloor: request(minimal).length });
  }
  return floors;
}

// No CAM metadata in the assistant replies. Serialize the actual delta or
// complete history on a forced drop and verify it after compression.
function direct(scene: Scene, steps: Step[]) {
  const input: Json[] = [prompt(scene)], rows: Row[] = [];
  for (const [i, { call, result }] of steps.entries()) {
    if (i) input.push(response(steps[i - 1], false));
    input.push(call, result);
    const kind = !i ? "full" : scene.drops.includes(call.call_id) ? "drop" : "delta";
    const source = kind === "delta" ? [result] : input;
    const raw = request(source, kind === "delta" ? "r" + i : undefined);
    const wire = wsFrame(1, raw, opts);
    const data = new WsDecoder(opts).push(wire)[0].data;
    assert(data.equals(raw));
    const originals = checkTools(source, JSON.parse(data.toString()).input, false);
    rows.push({ step: i + 1, call: call.call_id, kind, decoded: data.length, encoded: wire.length, originals });
  }
  return rows;
}

// Each call is a group in these fixtures. checkTools also checks the exact
// bytes and order of each surviving part and all assistant and tool text.
export function auditReplay(input: Json[], sent: Json[], retired: Set<string>) {
  const groups = input.filter(item => Array.isArray(item.output));
  const outputs = new Map(sent.filter(item => Array.isArray(item.output)).map(item => [item.call_id, item.output]));
  const visible: string[] = [];
  for (const { call_id, output } of groups) {
    const actual = outputs.get(call_id);
    assert(actual, "missing tool group");
    const count = actual.filter((p: Json) => p.type === "input_image").length;
    if (count) {
      assert.equal(count, output.length, "partial group");
      assert(!retired.has(call_id), "retired group reappeared");
      visible.push(call_id);
    } else {
      assert(call_id !== input.at(-1)!.call_id, "missing first delivery");
      retired.add(call_id);
    }
  }
  const latest = groups.at(-1)!.call_id;
  assert(visible.includes(latest), "latest screenshot group missing");
  return { visible, latest };
}

type Replay = ReturnType<typeof auditReplay> & { call: string };
type Refusal = { step: number; call: string; kind: Row["kind"]; reason: "local" };
function summarize(trace: Row[], steps: Step[], limit: number, full: boolean, local?: Refusal) {
  const over = trace.find(row => row.decoded > limit);
  const stop = over ? { step: over.step, call: over.call, kind: over.kind, reason: "upstream", decoded: over.decoded } : local ?? null;
  const rows = trace.slice(0, over?.step);
  const accepted = stop ? stop.step - 1 : rows.length;
  assert(stop || accepted === steps.length);
  return { complete: !stop, accepted, stop,
    images: steps.slice(0, accepted).reduce((sum, s) => sum + (Array.isArray(s.result.output) ? s.result.output.length : 0), 0),
    drops: rows.filter(r => r.kind === "drop").length + Number(local?.kind === "drop"),
    rollovers: rows.filter(r => r.kind === "rollover").length + Number(local?.kind === "rollover"),
    totalEncoded: rows.reduce((n, r) => n + r.encoded, 0), peakDecoded: Math.max(0, ...rows.map(r => r.decoded)),
    rows: full ? rows : undefined };
}

async function managed(scene: Scene, steps: Step[], limit: number, full: boolean) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-tight-"));
  const ctx = { threadId: THREAD, turnId: "t", sessionsDir: join(temp.path, "sessions"), dir: join(temp.path, "selection") };
  const input: Json[] = [prompt(scene)];
  const file = startThread(ctx.sessionsDir, THREAD, { source: "cli" }, 0, turn("t") +
    line("turn_context", { turn_id: "t", disabled_plugin_ids: [] }) + line("response_item", input[0]));
  writeSelection({ threadId: THREAD, auto: true, autoSince: "2026-09-24T10:00:00Z", unchecked: {} }, ctx.dir);
  const pair = wsPair({ ...ctx, fullLimit: limit }, call => scene.drops.includes(call));
  const retired = new Set<string>(), replays: Replay[] = [];
  let local: Refusal | undefined;
  for (const [i, { call, result }] of steps.entries()) {
    // The assistant reply is already in the server prefix on deltas. Only
    // the pending call is needed for wsPair's synthetic completion event.
    const items = [...(i ? [response(steps[i - 1], true)] : []), call, result];
    input.push(...items);
    appendFileSync(file, items.map(item => line("response_item", item)).join(""));
    if (i) pair.complete(call);
    let sent: Json[];
    try {
      sent = await pair.send(input);
    } catch (error) {
      if (!(error instanceof Error && error.message === "full replay exceeds limit")) throw error;
      const { step, call, kind } = pair.native.at(-1)!;
      assert.equal(pair.cam.length + 1, step);
      local = { step, call, kind: kind === "delta" ? "rollover" : kind, reason: "local" };
      break;
    }
    const row = pair.cam.at(-1)!;
    if (row.decoded > limit) break;
    if (row.kind !== "delta") replays.push({ call: row.call, ...auditReplay(input, sent, retired) });
    if (i === steps.length - 1) pair.complete();
  }
  return { ...summarize(pair.cam, steps, limit, full, local), replays };
}

export async function tightWire(scene: Scene, full = false) {
  const steps = script(scene), native = direct(scene, steps), trials = [];
  const images = steps.flatMap(({ result }) => Array.isArray(result.output) ? result.output : []);
  const logs = steps.filter(({ result }) => typeof result.output === "string");
  for (const kib of scene.limitsKiB) {
    const limit = kib * 1024;
    trials.push({ limit, native: summarize(native, steps, limit, full), cam: await managed(scene, steps, limit, full) });
  }
  return { scene, steps: steps.length, images: images.length, logFloors: logFloors(scene, steps),
    pngBytes: images.reduce((sum, p) => sum + Buffer.byteLength(p.image_url.split(",")[1], "base64"), 0),
    logBytes: logs.reduce((sum, s) => sum + Buffer.byteLength(s.result.output), 0), trials };
}

if (import.meta.main) {
  process.env.CAM_LANG = "zh";
  process.env.CAM_MAX_BODY_MIB = "256";
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const selected = process.argv.includes("--large") ? [laptop] : process.argv.includes("--holdout") ? [holdout] : scenes;
  const runs = [];
  for (const scene of selected) runs.push(await tightWire(scene, process.argv.includes("--full")));
  console.log(JSON.stringify({ node: process.version, build: buildOf(),
    measurement: "Synthetic decoded upstream ceilings. Masked deflate request bytes include rejected uploads, exclude local refusals. No model or network.",
    runs }, null, 2));
}
