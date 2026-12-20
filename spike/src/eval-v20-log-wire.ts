// Offline transport experiment. The scripted assistant sees only the input
// reconstructed from accepted bytes. Its final lookup is scored against a
// separately recorded line, never filled in from the original transcript.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool, toolsFor } from "../../plugin/src/mcp-codex.ts";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";
import { logScenes, type LogScene } from "./eval-v20-log-scenes.ts";
import { relative } from "./eval-v20-upload.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

type Item = Record<string, any>;
type Options = { http?: boolean; wide?: boolean };
const opts = { masked: true, deflate: true, maxBytes: 32 * 1024 ** 2 };
const bytes = (x: unknown) => Buffer.from(JSON.stringify(x));
const reply = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const textOf = (item: Item): string | undefined => typeof item.output === "string" ? item.output : item.output?.[0]?.text;
const marker = (text: string) => text.match(/^\[CAM (LOG-[a-f0-9]{32}) \|/)?.[1];
function tokens(item: Item) {
  let images = 0;
  const json = JSON.stringify(item, (key, value) => {
    if (key !== "image_url") return value;
    images++;
    return "";
  });
  return Math.ceil(Buffer.byteLength(json) / 4) + 520 * images;
}
const size = (items: Item[]) => items.reduce((n, item) => n + tokens(item), 0);

function header(cam: boolean) {
  const string = { type: "string" }, integer = { type: "integer" };
  const schemas = {
    shell_command: { command: string }, exec_command: { cmd: string, max_output_tokens: integer },
    run_tests: { suite: string, currency: string, splits: integer, verbose: { type: "boolean" } },
    screenshot: { page: string, width: integer },
    inspect_layout: { page: string, selector: string, width: integer, media: string, hitTest: { type: "boolean" } },
  };
  const tools: Item[] = Object.entries(schemas).map(([name, properties]) =>
    ({ name, type: "function", parameters: { type: "object", properties } }));
  tools.push({ type: "namespace", name: "functions", tools: [
    { type: "custom", name: "exec", description: "Evaluate JS with text() and tools.exec_command({cmd})." },
  ] });
  // A frozen older runtime may have no LOG tool. Charge only declarations
  // actually offered by each version, including the existing image reader.
  if (cam) {
    const registered = toolsFor("en");
    for (const name of ["cam_view_image", "cam_read_log"]) {
      const tool = registered.find(t => t.name === name);
      if (tool) tools.push({ type: "function", name, description: tool.description, parameters: tool.inputSchema });
    }
  }
  return { model: "offline", store: false, instructions: "Check diagnostics against the original tool results.", tools };
}

function audit(input: Item[], raw: Item[], omitted: Map<string, string>) {
  const sent = input.filter(i => i.role !== "developer");
  assert.equal(sent.length, raw.length);
  for (const [i, original] of raw.entries()) {
    const item = sent[i];
    if (!original.type.endsWith("_output") || (i === raw.length - 1 && textOf(original) !== undefined)) {
      assert.deepEqual(item, original);
      continue;
    }
    assert.equal(item.call_id, original.call_id);
    assert.equal(item.type, original.type);
    const text = textOf(original);
    if (text === undefined) {
      const images = (v: Item) => v.output.filter((p: Item) => p.type === "input_image");
      if (images(item).length || i === raw.length - 1) assert.deepEqual(images(item), images(original));
    } else if (textOf(item) !== text) {
      const id = marker(textOf(item) ?? "");
      assert(id, "text changed without a LOG reference");
      assert.equal(omitted.get(item.call_id) ?? id, id);
      omitted.set(item.call_id, id);
    }
  }
}

async function simulate(root: string, scene: LogScene, cam: boolean, { http, wide }: Options) {
  const sessionsDir = join(root, "sessions"), dir = selectionDirOf(root);
  const file = startThread(sessionsDir, THREAD, { source: "cli" });
  if (cam) writeSelection({ threadId: THREAD, auto: true, autoSince: "2026-01-01T00:00:00Z", unchecked: {} }, dir);
  const limit = (wide ? 2048 : scene.kib) * 1024;
  const head = header(cam), base = tokens(head);
  const raw: Item[] = [], events: LedgerEvent[] = [], omitted = new Map<string, string>();
  const rows: { label: string; full: boolean; bytes: number; encoded: number; cached: number; omitted: number }[] = [];
  let turnId = "", socket: WsTurn | undefined, prefix: Item[] = [], delivered = 0;
  let failedAt: string | null = null;
  function record(item: Item) {
    raw.push(item);
    appendFileSync(file, line("response_item", item));
  }
  function user(id: string, text: string) {
    turnId = id;
    appendFileSync(file, turn(id) + line("turn_context", { turn_id: id, disabled_plugin_ids: [] }));
    record({ type: "message", role: "user", content: [{ type: "input_text", text }] });
  }
  async function send(label: string, reconnect: boolean, respond: (sent: Item[]) => Item) {
    const full = !!http || reconnect;
    const source = full ? raw : raw.slice(-1);
    const meta = http ? {} : { type: "response.create", client_metadata: { thread_id: THREAD, turn_id: turnId },
      previous_response_id: full ? undefined : "r" + events.length };
    let data: Buffer = bytes({ ...head, ...meta, input: source });
    let confirm: (() => void) | undefined;
    let screens: (() => void) | undefined;
    if (cam && http) {
      data = rewriteBody(data, undefined, THREAD, sessionsDir, dir, turnId, null, undefined, {
        replayBudget: { limit, dir, stage: fn => { confirm = fn; },stageScreens:fn=>{screens=fn;} },
      }).body;
    } else if (cam) {
      if (full) socket = new WsTurn({ threadId: THREAD, sessionsDir, dir, fullLimit: limit });
      try {
        data = (await socket!.prepare(data)).data;
        socket!.checkSelection();
      } catch (error) {
        if (!(error instanceof Error && error.message === "full replay exceeds limit")) throw error;
        failedAt = label;
        return false;
      }
    }
    // Apply the size threshold to the decoded request, including tool schemas.
    // No synthetic completion, receipt, or usage after a refused request.
    if (data.length > limit) {
      failedAt = label;
      return false;
    }
    const wire = http ? data : wsFrame(1, data, opts);
    const decoded = http ? wire : new WsDecoder(opts).push(wire)[0].data;
    assert(decoded.equals(data));
    const actual = JSON.parse(decoded.toString()).input as Item[];
    const sent = full ? actual : prefix.concat(actual);
    audit(sent, raw, omitted);
    let common = 0;
    while (common < prefix.length && JSON.stringify(prefix[common]) === JSON.stringify(sent[common])) common++;
    const cached = prefix.length ? base + size(prefix.slice(0, common)) : 0;
    rows.push({ label, full, bytes: decoded.length, encoded: wire.length, cached, omitted: omitted.size });
    const output = [respond(sent)];
    const step = events.length + 1;
    events.push({ step, attemptId: "r" + step, source: "estimate", status: "completed",
      kind: label === "recall" ? "recall" : "request", bytes: wire.length,
      input: base + size(sent), cached, write: 0, output: size(output) });
    record(output[0]);
    prefix = sent.concat(output);
    if (cam && !http) socket!.observe(bytes({ type: "response.completed", response: { id: "r" + step, status: "completed", output } }));
    confirm?.();
    screens?.();
    return true;
  }
  function totals() {
    const { requests, cost, uncached, output, bytes, hitRate, recalls } = ledger(events, relative).total;
    const cold = ledger(events.map((e, i) => rows[i].full ? { ...e, cached: 0 } : e), relative).total.cost;
    return { requests, cost, cold, uncached, output, bytes, hitRate, recalls };
  }
  user("work", scene.prompt);
  const { steps, lookup } = scene;
  assert(await send("start", true, () => steps[0].call));
  for (const [i, step] of steps.entries()) {
    record(step.result);
    const label = step.result.call_id;
    if (!await send(label, scene.drops.includes(label), () => steps[i + 1]?.call ?? reply("Inspection complete."))) break;
    delivered++;
  }
  const stop = totals();
  let correct: boolean | null = null;
  if (lookup && !failedAt) {
    user("verify", `Quote the exact text of line ${lookup.line} of the result for call ${lookup.callId}.`);
    const answer = (value: string | undefined) => {
      correct = value === lookup.expected;
      return reply(value ?? "Unavailable.");
    };
    const asked = await send("verify", true, sent => {
      const result = sent.find(i => i.call_id === lookup.callId && i.type.endsWith("_output"))!;
      const text = textOf(result)!;
      const id = marker(text);
      if (!id) return answer(text.split("\n")[lookup.line - 1]);
      return { type: "function_call", name: "cam_read_log", call_id: "lookup",
        arguments: JSON.stringify({ id, start: lookup.line, count: 1 }) };
    });
    const call = prefix.at(-1)!;
    if (asked && call.call_id === "lookup") {
      const result = callTool(call.name, JSON.parse(call.arguments), { threadId: THREAD, callId: call.call_id,
        "x-codex-turn-metadata": { thread_id: THREAD, turn_id: turnId } }, sessionsDir);
      record({ type: "function_call_output", call_id: call.call_id, output: result.content[0].text });
      await send("recall", false, sent => {
        if (result.isError) return answer(undefined);
        const page = JSON.parse(textOf(sent.find(i => i.call_id === "lookup" && i.type === "function_call_output")!)!);
        assert.equal(page.start, lookup.line);
        assert.equal(page.id, JSON.parse(call.arguments).id);
        return answer(page.text.replace(/\n$/, ""));
      });
    }
  }
  return { delivered, failedAt, correct, omitted: omitted.size, headerBytes: bytes(head).length, stop, total: totals(), rows };
}

export async function logWire(scene: LogScene, options: Options = {}) {
  async function arm(cam: boolean) {
    using root = mkdtempDisposableSync(join(tmpdir(), "cam-log-wire-"));
    const env = { CAM_DATA_DIR: process.env.CAM_DATA_DIR, CODEX_HOME: process.env.CODEX_HOME, CAM_LANG: process.env.CAM_LANG };
    try {
      Object.assign(process.env, { CAM_DATA_DIR: root.path, CODEX_HOME: root.path, CAM_LANG: "en" });
      return await simulate(root.path, scene, cam, options);
    } finally {
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
  return { name: scene.name, holdout: scene.holdout, kib: options.wide ? 2048 : scene.kib, results: scene.steps.length,
    native: await arm(false), cam: await arm(true) };
}

if (import.meta.main) {
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const wide = process.argv.includes("--wide"), http = process.argv.includes("--http");
  const sweep = process.argv.includes("--sweep");
  if (wide && sweep) throw new Error("Choose a fixed wide capacity or the capacity sweep.");
  const runs = [];
  for (const factor of sweep ? [0.75, 1, 1.25, 1.5, 2] : [1]) for (const scene of logScenes) {
    if (sweep && !scene.lookup) continue;
    const kib = Math.round(scene.kib * factor);
    runs.push({ factor, ...await logWire({ ...scene, kib }, { wide, http }) });
  }
  console.log(JSON.stringify({ build: buildOf(), node: process.version, http, wide, runs },
    (k, v) => k === "rows" && !process.argv.includes("--full") ? undefined : v, 2));
}
