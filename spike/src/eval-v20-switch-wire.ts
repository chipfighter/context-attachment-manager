// Synthetic full user turns and real in-turn WS deltas. The simulated host
// supplies a fixed tool baseline. Only accepted, decoded inputs and scripted
// outputs enter the ledger. No model, external server or usage data required.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { toolText } from "../../plugin/src/adapters/codex/thread-index.ts";
import { historyScope, logId, logSource, preview } from "../../plugin/src/adapters/codex/tool-logs.ts";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { decodeBody, encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { decodePng } from "../../plugin/src/core/png.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool, toolsFor } from "../../plugin/src/mcp-codex.ts";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";
import { switchScenes, type SwitchScene } from "./eval-v20-switch-scenes.ts";
import { relative } from "./eval-v20-upload.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

type Item = Record<string, any>;
type Timing = { pauseMs: number; reconnect?: boolean; change?: "instructions" | "model" | "tools" | "metadata" | "after" };
type InputUsage = { inputTokens: number; cachedTokens?: number };
type Work = Pick<SwitchScene, "steps" | "notes">;
export type WireFollowup = SwitchScene["followups"][number] & {
  work?: Work; lookup?: { callId: string; line: number };
};
type WireScene = Omit<SwitchScene, "followups"> & { followups: WireFollowup[] };
export type AcceptedPrompt = { turn: string; label: string; step: number; input: number; shared: number; pauseMs: number };
type Options = { http?: boolean; explicit?: boolean; noReader?:boolean; capacity?:number; timeline?: Timing[];
  feedback?: (accepted: AcceptedPrompt) => { cached: number; report: boolean } };
const defaultLimit = 2 * 1024 ** 2;
const ws = { masked: true, deflate: true, maxBytes: defaultLimit };
const bytes = (x: unknown) => Buffer.from(JSON.stringify(x));
const imageId = (n: number) => "IMG-" + String(n).padStart(3, "0");
const reply = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
function tokens(item: Item) {
  let images = 0;
  const body = JSON.stringify(item, (key, value) => {
    if (key !== "image_url") return value;
    images++;
    return "";
  });
  return Math.ceil(Buffer.byteLength(body) / 4) + images * 520;
}
const size = (items: Item[]) => items.reduce((n, item) => n + tokens(item), 0);

// Same synthetic 28 KiB base in both arms, including the carrier and
// ordinary functions. The CLI namespace line adds 33 serialized bytes
// (including the escaped newline). No tool discovery round trip is assumed.
function baseline() {
  const string = { type: "string" }, integer = { type: "integer" };
  const schema = {
    exec_command: { cmd: string, max_output_tokens: integer },
    screenshot: { page: string, width: integer },
    inspect_layout: { page: string, width: integer, selector: string },
  };
  const tools: Item[] = Object.entries(schema).map(([name, properties]) =>
    ({ type: "function", name, parameters: { type: "object", properties } }));
  const exec = { type: "custom", name: "exec", description: "Use tools to inspect the local fixture.\n" };
  tools.push({ type: "namespace", name: "functions", tools: [exec] });
  const head = { model: "offline", store: false, instructions: "Report findings from the supplied evidence.", tools };
  let left = 28 * 1024 - bytes(head).length;
  for (let i = 0; ; i++) {
    const entry = `declare const tools: { sample_${i}(args: { page: string, row?: number }): Promise<unknown> };\n`;
    const length = bytes(entry).length - 2;
    if (length > left) break;
    exec.description += entry;
    left -= length;
  }
  exec.description += " ".repeat(left);
  return head;
}
const base = baseline();
function declarations(cam: boolean, explicit: boolean) {
  const tools = base.tools.slice();
  if (cam && explicit) for (const tool of toolsFor("en")) {
    if (tool.name === "cam_view_image" || tool.name === "cam_read_log")
      tools.push({ type: "function", name: tool.name, description: tool.description, parameters: tool.inputSchema });
  }
  const head = { ...base, tools };
  const text = "<tools>\nDeferred tool namespaces:\n- mcp__fixture\n" +
    (cam && !explicit ? "- mcp__codex_attachment_manager\n" : "") + "</tools>";
  const notice = { type: "message", role: "developer", content: [{ type: "input_text", text }],
    internal_chat_message_metadata_passthrough: { turn_id: "work", content_item_kinds: ["tools.deferred_namespaces"] } };
  return { head, notice, headerBytes: bytes(head).length + bytes(notice).length };
}

const urls = (v: Item): string[] => Array.isArray(v.output)
  ? v.output.filter((p: Item) => p.type === "input_image").map((p: Item) => p.image_url) : [];
// Retained originals, calls, logs, prompts and final notes must survive
// actual serialization. Match by occurrence, not by the count of images.
function audit(sent: Item[], raw: Item[], pins: number[], scope?: string) {
  const items = sent.filter(i => i.role !== "developer");
  const source = raw.slice(1); // the only original developer message is the namespace notice
  const logRefs: string[] = [], current = source.findLastIndex(i => i.role === "user");
  assert.equal(items.length, source.length);
  assert(sent.some(i => i.role === "developer" && i.content?.[0]?.text === raw[0].content[0].text));
  for (const [i, before] of source.entries()) {
    const after = items[i], originals = urls(before);
    if (!originals.length) {
      const delivered = toolText(after);
      if (scope && i < current && delivered?.startsWith("[CAM LOG-") && delivered !== toolText(before)) {
        // The notice occupies position zero in the rollout. Recompute the
        // reference from the original call and the complete result bytes.
        const call = raw[i], text = logSource(call, before);
        assert(text);
        const id = logId(scope, i + 1, call, before, text);
        const excerpt = delivered === preview(id, text).text ? delivered : preview(id, text, true).text;
        const output = Array.isArray(before.output) ? [{ ...before.output[0], text: excerpt }] : excerpt;
        assert.deepEqual(after, { ...before, output });
        logRefs.push(before.call_id);
        continue;
      }
      assert.deepEqual(after, before);
      continue;
    }
    assert.equal(after.call_id, before.call_id);
    assert.equal(after.type, before.type);
    const visible = urls(after);
    if (visible.length || i === source.length - 1 || pins.some(n => before.call_id === "s" + n)) {
      assert.equal(visible.length, originals.length, before.call_id);
      assert(visible.every((url, j) => url === originals[j]), before.call_id);
    }
  }
  return logRefs;
}

// A colour answer is checked from decoded pixels *after* the target bytes
// reached the model-facing input. A note or inaccessible local file cannot pass.
function verifyLamp(url: string, answer: string) {
  const { width, pixels } = decodePng(Buffer.from(url.split(",")[1], "base64"));
  const start = (16 * width + width - 18) * 4;
  const [r, g, b] = pixels.subarray(start, start + 3);
  const expected = b > r && b > g ? /blue|蓝/i : g > r ? /green|绿/i : g > 100 ? /orange|橙/i : /red|红/i;
  assert.match(answer, expected);
}

async function simulate(root: string, job: WireScene, cam: boolean, { http, explicit = false,noReader,capacity,timeline,feedback }: Options,
    advance: (ms: number) => void) {
  const limit=capacity??defaultLimit;
  const dir = selectionDirOf(root), sessionsDir = join(root, "sessions");
  const file = startThread(sessionsDir, THREAD, { source: "cli" });
  const selection = { threadId: THREAD, auto: true, autoSince: "2026-01-01T00:00:00Z", unchecked: {} };
  const scope = cam ? historyScope(selection) : undefined;
  if (cam) {
    writeSelection(selection, dir);
    if (!explicit&&!noReader) {
      // Simulate a live registered reader without starting an MCP process
      // or keeping its renewal timer around after this isolated run.
      mkdirSync(join(dir, "readers"), { recursive: true });
      writeFileSync(join(dir, "readers", String(process.pid)), "cam_read_log/1");
    }
  }
  const { head: initial, notice, headerBytes } = declarations(cam, explicit);
  let head = initial, previous = initial;
  let tags: Item = {};
  const events: LedgerEvent[] = [], raw: Item[] = [];
  const rows: { turn: string; label: string; full: boolean; decoded: number; encoded: number; firstChange: string;
    images: string[]; logRefs?: string[]; input: number; cached: number; output: number; pauseMs?: number;
    reconnect?: boolean; change?: Timing["change"]; shared?: number; usage?: boolean }[] = [];
  let socket: WsTurn | undefined, prefix: Item[] = [], turnId = "", checked = 0;
  function record(item: Item) {
    raw.push(item);
    appendFileSync(file, line("response_item", item));
  }
  function user(id: string, text: string, timing?: Timing) {
    turnId = id;
    if (timing) {
      advance(timing.pauseMs);
      if (cam && !explicit&&!noReader) {
        // The simulated server stays alive even while no requests arrive.
        const now = new Date(Date.now());
        utimesSync(join(dir, "readers", String(process.pid)), now, now);
      }
      if (timing.change === "instructions") head = { ...head, instructions: head.instructions + " Use editorial style." };
      if (timing.change === "model") head = { ...head, model: "offline-v2" };
      if (timing.change === "tools") head = { ...head, tools: [...head.tools,
        { type: "function", name: "check_spelling", parameters: { type: "object", properties: { text: { type: "string" } } } }] };
      // A request label does not enter the prompt. A new text part only
      // enters the suffix. Both persist independently of provider cache hits.
      if (timing.change === "metadata") tags = { metadata: { editor: "handover" } };
    }
    appendFileSync(file, turn(id) + line("turn_context", { turn_id: id, disabled_plugin_ids: [] }));
    if (!raw.length) record(notice);
    const content = [{ type: "input_text", text }];
    if (timing?.change === "after") content.push({ type: "input_text", text: "Editorial note: keep the source labels intact." });
    record({ type: "message", role: "user", content });
  }
  async function send(label: string, reconnect: boolean, respond: (sent: Item[]) => Item, timing?: Timing) {
    const full = !!http || reconnect;
    const meta = http ? {} : { type: "response.create", client_metadata: { thread_id: THREAD, turn_id: turnId },
      previous_response_id: full ? undefined : "r" + events.length };
    const request = bytes({ ...head, ...tags, ...meta, input: full ? raw : raw.slice(-1) });
    let commit: (() => void) | undefined, screens: (() => void) | undefined;
    let commitFeedback: ((usage?: InputUsage) => void) | undefined;
    let wire: Buffer, decoded: Buffer;
    if (http) {
      const replayBudget = { limit, dir, stage: (fn: () => void) => { commit = fn; },
        stageScreens: (fn: () => void) => { screens = fn; },
        ...(feedback && { stageFeedback: (fn: (usage?: InputUsage) => void) => { commitFeedback = fn; } }) };
      const body = encodeBody(request, "zstd");
      wire = cam ? rewriteBody(body, "zstd", THREAD, sessionsDir, dir, turnId, null, undefined, { replayBudget }).body : body;
      decoded = decodeBody(wire, "zstd")!;
    } else {
      if (cam && full) socket = new WsTurn({ threadId: THREAD, sessionsDir, dir, fullLimit: limit });
      const data = cam ? (await socket!.prepare(request)).data : request;
      socket?.checkSelection();
      wire = wsFrame(1, data, ws);
      decoded = new WsDecoder(ws).push(wire)[0].data;
      assert(data.equals(decoded));
    }
    assert(decoded.length <= limit);
    const { input: actual, ...rendered } = JSON.parse(decoded.toString());
    assert.deepEqual(rendered, JSON.parse(JSON.stringify({ ...head, ...tags, ...meta })));
    const sent: Item[] = full ? actual : prefix.concat(actual);
    const logRefs = audit(sent, raw, cam && turnId !== "work" ? job.pinned : [], scope);
    let common = 0;
    while (common < prefix.length && JSON.stringify(prefix[common]) === JSON.stringify(sent[common])) common++;
    const changed = JSON.stringify(previous) !== JSON.stringify(head);
    const shared = prefix.length && !changed ? tokens(head) + size(prefix.slice(0, common)) : 0;
    const step = events.length + 1, input = tokens(head) + size(sent);
    // The provider gets only the already rendered prompt's counters. Its
    // report can affect a later request, never the one being priced here.
    const meter = feedback?.({ turn: turnId, label, step, input, shared, pauseMs: timing?.pauseMs ?? 0 });
    const cached = meter?.cached ?? shared;
    assert(Number.isSafeInteger(cached) && cached >= 0 && cached <= shared && shared <= input);
    const output = respond(sent);
    const counts = { input, cached, output: tokens(output) };
    const firstChange = changed ? "header" : common === prefix.length ? "append" : prefix[common].call_id ?? prefix[common].role;
    previous = head;
    rows.push({ turn: turnId, label, full, decoded: decoded.length, encoded: wire.length, firstChange,
      ...(timing && { pauseMs: timing.pauseMs, reconnect: !!timing.reconnect, change: timing.change }),
      ...(meter && { shared, usage: meter.report }),
      ...(logRefs.length && { logRefs }),
      images: sent.flatMap(i => urls(i).length ? [i.call_id] : []), ...counts });
    events.push({ step, attemptId: "r" + step, source: "estimate", status: "completed", write: 0,
      kind: label === "recall" ? "recall" : "request", bytes: wire.length, ...counts });
    record(output);
    prefix = sent.concat(output);
    const usage = meter?.report ? { input_tokens: input, input_tokens_details: { cached_tokens: cached } } : undefined;
    socket?.observe(bytes({ type: "response.completed", response: { id: "r" + step, status: "completed", output: [output], usage } }));
    commit?.();
    screens?.();
    commitFeedback?.(usage ? { inputTokens: input, cachedTokens: cached } : undefined);
    return output;
  }
  function totals(from = 0) {
    const part = events.slice(from);
    const { requests, cost, input, cached, uncached, output, bytes, hitRate, recalls } = ledger(part, relative).total;
    const cold = ledger(part.map((e, i) => rows[from + i].full ? { ...e, cached: 0 } : e), relative).total.cost;
    const allCold = ledger(part.map(e => ({ ...e, cached: 0 })), relative).total.cost;
    const decoded = rows.slice(from).reduce((n, r) => n + r.decoded, 0);
    return { requests, cost, cold, allCold, input, cached, uncached, output, bytes, decoded, hitRate, recalls };
  }
  const originals = new Map<string, { id: string; url: string }>();
  // Code Mode forwards image bytes without a label. Each such copy reserves
  // one alias in the rollout, shifting subsequent originals but never old IDs.
  let aliases = 0;
  async function runTools(work: Work, answer: string, timing?: Timing) {
    const notes = cam && work.notes.length ? work.notes.join("\n").replace(/IMG-(\d+)/g,
      (_, n) => imageId(Number(n) + aliases)) + "\n\n" : "";
    await send(turnId === "work" ? "start" : turnId, true, () => work.steps[0].call, timing);
    for (const [i, step] of work.steps.entries()) {
      record(step.result);
      const id = step.result.call_id;
      const [url] = urls(step.result);
      if (url) originals.set(id, { id: imageId(originals.size + 1 + aliases), url });
      await send(id, job.drops.includes(id), () => work.steps[i + 1]?.call ?? reply(notes + answer));
    }
  }
  function read(name: string, args: Item, callId: string) {
    const result = callTool(name, args, { threadId: THREAD, callId,
      "x-codex-turn-metadata": { thread_id: THREAD, turn_id: turnId } }, sessionsDir);
    assert.equal(result.isError, false);
    return result.content;
  }
  let checkedLogs = 0;
  async function readLine({ callId, line }: NonNullable<WireFollowup["lookup"]>, answer: string, timing?: Timing) {
    const call_id = "lookup-" + turnId;
    function quote(value: string) {
      assert.equal(value, answer);
      checkedLogs++;
      return reply(value);
    }
    let args: { id: string; start: number; count: number } | undefined;
    const out = await send(turnId, true, sent => {
      const text = toolText(sent.find(i => i.call_id === callId && i.type === "function_call_output")!);
      assert(text);
      const id = text.match(/^\[CAM (LOG-[a-f0-9]{32}) \|/)?.[1];
      if (!id) return quote(text.split("\n")[line - 1]);
      assert(cam);
      const prefix = line + " | ";
      const visible = text.split("\n").find(row => row.startsWith(prefix));
      if (visible) return quote(visible.slice(prefix.length));
      args = { id, start: line, count: 1 };
      const json = JSON.stringify(args);
      if (explicit) return { type: "function_call", name: "cam_read_log", call_id, arguments: json };
      return { type: "custom_tool_call", name: "exec", namespace: "functions", call_id,
        input: `text((await tools.mcp__codex_attachment_manager__cam_read_log(${json})).content[0].text);` };
    }, timing);
    if (!args) return;
    const output = read("cam_read_log", args, call_id)[0].text;
    record({ type: out.type + "_output", call_id, output });
    await send("recall", false, sent => {
      const item = sent.at(-1)!;
      assert.equal(item.call_id, call_id);
      const page = JSON.parse(toolText(item)!);
      assert.equal(page.id, args!.id);
      assert.equal(page.start, line);
      return quote(page.text.replace(/\n$/, ""));
    });
  }
  user("work", job.prompt);
  await runTools(job, job.answer);
  const stop = totals();
  if (cam && job.pinned.length) {
    const pinned = Object.fromEntries(job.pinned.map(n => ["function_call_output:s" + n + "#0",
      { id: imageId(n), at: "2026-01-02T00:00:00Z" }]));
    writeSelection({ ...selection, pinned }, dir);
  }
  async function respondToPrompt(i: number, { answer, recall }: WireFollowup, timing?: Timing) {
    const source = originals.get("s" + recall);
    const target = source?.url;
    function respond(sent: Item[]) {
      if (!recall) return reply(answer);
      assert(target);
      if (sent.some(item => urls(item).includes(target))) {
        verifyLamp(target, answer);
        checked++;
        return reply(answer);
      }
      assert(cam && !job.pinned.includes(recall), "original missing in a native or pinned request");
      const hidden = sent.find(item => item.call_id === "s" + recall && item.type === "function_call_output")!;
      const id = JSON.stringify(hidden.output).match(/IMG-\d{3,}/)?.[0];
      assert.equal(id, source!.id);
      const call_id = "fetch" + (i + 1), args = JSON.stringify({ ids: [id] });
      if (explicit) return { type: "function_call", name: "cam_view_image", call_id, arguments: args };
      return { type: "custom_tool_call", name: "exec", namespace: "functions", call_id,
        input: `const r=await tools.mcp__codex_attachment_manager__cam_view_image(${args}); for(const p of r.content) if(p.type==="image") image(p);` };
    }
    const out: Item = await send(turnId, true, respond, timing);
    if (out.call_id) {
      const content = read("cam_view_image", { ids: [source!.id] }, out.call_id);
      const output = content.filter((p: Item) => explicit || p.type === "image").map((p: Item) =>
        p.type === "image" ? { type: "input_image", image_url: "data:" + p.mimeType + ";base64," + p.data }
          : { type: "input_text", text: p.text });
      const fetched = { type: out.type + "_output", call_id: out.call_id, output };
      assert(urls(fetched).length === 1 && urls(fetched)[0] === target);
      record(fetched);
      if (!explicit) aliases++;
      const final = await send("recall", false, respond);
      assert.equal(final.type, "message");
    }
  }
  let first: typeof stop | null = null, firstOnly: typeof stop | null = null;
  for (const [i, f] of job.followups.entries()) {
    const timing = timeline?.[i];
    user("follow" + (i + 1), f.prompt, timing);
    if (f.work) await runTools(f.work, f.answer, timing);
    else if (f.lookup) await readLine(f.lookup, f.answer, timing);
    else await respondToPrompt(i, f, timing);
    if (i === 0) {
      first = totals();
      firstOnly = totals(stop.requests);
    }
  }
  assert.equal(checked, job.followups.filter(f => f.recall).length);
  assert.equal(checkedLogs, job.followups.filter(f => f.lookup).length);
  return { headerBytes, checked, ...(checkedLogs && { checkedLogs }), stop, first, firstOnly, total: totals(), rows };
}

export async function switchWire(job: WireScene, options: Options = {}) {
  async function arm(cam: boolean) {
    using root = mkdtempDisposableSync(join(tmpdir(), "cam-switch-"));
    const env = { CAM_DATA_DIR: process.env.CAM_DATA_DIR, CODEX_HOME: process.env.CODEX_HOME, CAM_LANG: process.env.CAM_LANG };
    const clock = Date.now;
    let now = clock();
    try {
      if (options.timeline) {
        assert.equal(options.timeline.length, job.followups.length);
        Date.now = () => now;
      }
      Object.assign(process.env, { CAM_DATA_DIR: root.path, CODEX_HOME: root.path, CAM_LANG: /^\p{Script=Han}/u.test(job.prompt) ? "zh" : "en" });
      return await simulate(root.path, job, cam, options, ms => { now += ms; });
    } finally {
      if (options.timeline) Date.now = clock;
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
  return { name: job.name, kind: job.kind, holdout: job.holdout, native: await arm(false), cam: await arm(true) };
}

// Stress the point at which an early omission might only have been
// postponed. The last request explicitly ends any voluntary stay.
export function extendedWriting(job:SwitchScene):SwitchScene {
  const followups=Array.from({length:16},(_,i)=>({
    prompt:"Revise the handoff note for section "+(i+1)+". Use only the verified facts.",answer:job.answer
  }));
  followups.push({prompt:"Do not send screenshots. Write the final note.",answer:job.answer});
  return {...job,followups};
}

if (import.meta.main) {
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const explicit = process.argv.includes("--explicit"), http = process.argv.includes("--http");
  const extended=process.argv.includes("--extended");
  const runs = [];
  for (const job of switchScenes) {
    if (extended && job.kind!=="switch") continue;
    runs.push(await switchWire(extended?extendedWriting(job):job, { http, explicit }));
  }
  console.log(JSON.stringify({ build: buildOf(), node: process.version, http, explicit,extended,
    simulation: { commonBytes: bytes(base).length, deferredExtraBytes: explicit ? 0 : 33,
      compression: http ? "zstd" : "permessage-deflate", imageTokens: 520, prices: relative.base }, runs },
    (k, v) => k === "rows" && !process.argv.includes("--full") ? undefined : v, 2));
}
