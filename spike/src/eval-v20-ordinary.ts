// Offline only. Compare the same fixtures and simulated client against two
// source trees. --baseline points to a trusted checkout containing plugin/src
// and spike/src. No host, token counters, account or live rollout is involved.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempDisposableSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { decodeBody, encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { command, script, shot } from "./eval-v20-switch-scenes.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

const code = script({ name: "short-code", kind: "short", holdout: true,
    prompt: "Which delimiter does the parser use? Check the source and its test.",
    actions: [command("cat split.ts", "export const split = (s: string) => s.split('|');"),
      command("cat split.test.ts", "assert.deepEqual(split('a|b'), ['a','b']);")],
    answer: "Both use a pipe character.", followups: [
      { prompt: "What happens to a trailing delimiter?", answer: "It leaves an empty final field." },
      { prompt: "Give me a test.", answer: "assert.deepEqual(split('x|'), ['x','']);" },
    ] });
const screenshot = script({ name: "tool-screen", kind: "short", holdout: true,
    prompt: "Check the reading list preview. Where is the indicator?",
    actions: [shot("Bookshelf", 352, "blue", "indicator above the list")],
    answer: "Above the list.", followups: [
      { prompt: "Check the screenshot again. Which color is it?", recall: 1, answer: "Blue." },
    ] });
const textTurns = [
  ["把这句通知写得简短些。周六上午十点图书交换会开始。", "周六上午十点，图书交换会见！"],
  ["补上地点，在北门。", "周六上午十点，北门图书交换会见！"],
  ["改成英文。", "See you at the book swap at the north gate this Saturday at 10 am!"],
  ["Can you make it a calendar entry?", "Book swap · Saturday, 10 am · North gate"],
  ["Use 24-hour time.", "Book swap · Saturday, 10:00 · North gate"],
  ["再用中文写一遍。", "图书交换会 · 周六 10:00 · 北门"],
];
const bytes = (v: unknown) => Buffer.from(JSON.stringify(v));
const namespace = "- mcp__codex_attachment_manager\n";
const ws = { masked: true, deflate: true, maxBytes: 2 * 1024 ** 2 };
const current = resolve(import.meta.dirname, "../..");

async function load(root: string) {
  const source = (file: string) => import(pathToFileURL(join(root, file)).href);
  const { rewriteBody }: typeof import("../../plugin/src/adapters/codex/engine.ts") =
    await source("plugin/src/adapters/codex/engine.ts");
  const { WsTurn }: typeof import("../../plugin/src/adapters/codex/ws.ts") =
    await source("plugin/src/adapters/codex/ws.ts");
  const { writeSelection }: typeof import("../../plugin/src/core/selection.ts") =
    await source("plugin/src/core/selection.ts");
  const { switchWire }: typeof import("./eval-v20-switch-wire.ts") =
    await source("spike/src/eval-v20-switch-wire.ts");
  return { rewriteBody, WsTurn, writeSelection, switchWire };
}
type Runtime = Awaited<ReturnType<typeof load>>;
type Item = Record<string, any>;
type Row = { full: boolean; decoded: number; encoded: number };

// Unlike switchWire's tool tasks, text can continue across user turns on
// the same socket. The upload uses a fresh full request on both arms.
async function messages(root: string, http: boolean, upload: boolean, runtime?: Runtime) {
  using work = mkdtempDisposableSync(join(root, "messages-"));
  const dir = join(work.path, "selection"), sessionsDir = join(work.path, "sessions");
  const file = startThread(sessionsDir, THREAD, { source: "cli" });
  runtime?.writeSelection({ threadId: THREAD, auto: true, autoSince: "2026-01-01T00:00:00Z", unchecked: {} }, dir);
  const socket = runtime && !http ? new runtime.WsTurn({ dir, sessionsDir, threadId: THREAD }) : undefined;
  const raw: Item[] = [], rows: Row[] = [];
  const record = (item: Item) => { raw.push(item); appendFileSync(file, line("response_item", item)); };
  const turns = upload ? [["Where is the dot in this screenshot?", "In the top right."]] : textTurns;
  const image = screenshot.steps[0].result.output[0];
  for (const [i, [prompt, answer]] of turns.entries()) {
    const turn_id = "t" + i, full = http || i === 0;
    appendFileSync(file, turn(turn_id) + line("turn_context", { turn_id, disabled_plugin_ids: [] }));
    if (i === 0) {
      const text = "<tools>\nDeferred tool namespaces:\n- mcp__fixture\n" +
        (runtime ? namespace : "") + "</tools>";
      record({ type: "message", role: "developer", content: [{ type: "input_text", text }],
        internal_chat_message_metadata_passthrough: { turn_id, content_item_kinds: ["tools.deferred_namespaces"] } });
    }
    const user = { type: "message", role: "user", id: "u" + i,
      content: [{ type: "input_text", text: prompt }, ...(upload ? [image] : [])] };
    record(user);
    const meta = http ? {} : { type: "response.create", client_metadata: { thread_id: THREAD, turn_id },
      ...(!full && { previous_response_id: "r" + (i - 1) }) };
    const head = { model: "offline", ...meta };
    const request = bytes({ ...head, input: full ? raw : [user] });
    let wire: Buffer, decoded: Buffer;
    if (http) {
      const body = encodeBody(request, "zstd");
      let confirm:(()=>void)|undefined, feedback:(()=>void)|undefined;
      wire = runtime ? runtime.rewriteBody(body, "zstd", THREAD, sessionsDir, dir, turn_id, null, undefined, {
        replayBudget:{ dir, limit:32*1024**2, stage:()=>assert.fail("unexpected emergency cut"),
          stageScreens:fn=>{confirm=fn;},stageFeedback:fn=>{feedback=fn;} },
      }).body : body;
      decoded = decodeBody(wire, "zstd")!;
      confirm?.();
      feedback?.();
    } else {
      const data = socket ? (await socket.prepare(request)).data : request;
      socket?.checkSelection();
      wire = wsFrame(1, data, ws);
      decoded = new WsDecoder(ws).push(wire)[0].data;
    }
    if (!runtime || !upload) assert(decoded.equals(request), "unexpected change outside the declaration");
    if (upload && runtime) {
      const { input, ...sent } = JSON.parse(decoded.toString());
      assert.deepEqual(sent, head);
      assert.deepEqual(input[0], raw[0]);
      const users = input.filter((v: Item) => v.role !== "developer");
      assert.equal(users.length, 1);
      const [question, label, original] = users[0].content;
      assert.equal(users[0].content.length, 3);
      assert.equal(label.type, "input_text");
      assert.match(label.text, /IMG-001.*352×220/);
      assert(bytes({ ...users[0], content: [question, original] }).equals(bytes(user)));
      assert.equal(input.filter((v: Item) => v.role === "developer").length, 2);
    }
    rows.push({ full, decoded: decoded.length, encoded: wire.length });
    const output = { type: "message", id: "a" + i, role: "assistant", content: [{ type: "output_text", text: answer }] };
    record(output);
    const close = socket?.observe(bytes({ type: "response.completed",
      response: { status: "completed", id: "r" + i, output: [output] } }));
    if (socket && !upload) assert.equal(close, false);
    appendFileSync(file, line("event_msg", { type: "task_complete", turn_id }));
  }
  return rows;
}

function summary(rows: Row[], extraDeclaration = 0, recalls = 0, relativeCost?: number) {
  const declarationBytes = rows.filter(r => r.full).length * extraDeclaration;
  return { requests: rows.length, recalls, declarationBytes, decoded: rows.reduce((n, r) => n + r.decoded, 0),
    encoded: rows.reduce((n, r) => n + r.encoded, 0), relativeCost,
    rows: rows.map(({ full, decoded, encoded }) => ({ full, decoded, encoded })) };
}
type Summary = ReturnType<typeof summary>;
function compare(native: Summary, cam: Summary, baseline?: Summary) {
  const delta = (ref: Summary) => ({ requests: cam.requests - ref.requests, recalls: cam.recalls - ref.recalls,
    declarationBytes: cam.declarationBytes - ref.declarationBytes,
    decoded: cam.decoded - ref.decoded, encoded: cam.encoded - ref.encoded,
    relativeCost: cam.relativeCost != null && ref.relativeCost != null ? cam.relativeCost - ref.relativeCost : undefined });
  return { native, cam, baseline, vsNative: delta(native), vsBaseline: baseline && delta(baseline) };
}

export async function ordinary(baseline?: string) {
  const parent = join(current, "local", "v20");
  mkdirSync(parent, { recursive: true });
  using work = mkdtempDisposableSync(join(parent, "ordinary-review-"));
  const env = { CAM_DATA_DIR: work.path, CODEX_HOME: work.path, CAM_LANG: "en",
    TMPDIR: work.path, TMP: work.path, TEMP: work.path };
  const saved = new Map(Object.keys(env).map(k => [k, process.env[k]]));
  try {
    Object.assign(process.env, env);
    const candidate = await load(current), old = baseline ? await load(resolve(baseline)) : undefined;
    const runs = [];
    for (const http of [false, true]) {
      const transport = http ? "http" : "ws";
      for (const upload of [false, true]) {
        const run = async (runtime?: Runtime) => summary(await messages(work.path, http, upload, runtime),
          runtime ? bytes(namespace).length - bytes("").length : 0);
        const comparison = compare(await run(), await run(candidate), old && await run(old));
        runs.push({ name: upload ? "upload" : "text", transport, ...comparison });
      }
      for (const job of [code, screenshot]) {
        const { native, cam } = await candidate.switchWire(job, { http });
        const frozen = old && await old.switchWire(job, { http });
        if (frozen) assert.deepEqual(frozen.native, native, "native control changed");
        const report = (arm: typeof cam) =>
          summary(arm.rows, arm.headerBytes - native.headerBytes, arm.total.recalls, arm.total.cost!);
        const comparison = compare(report(native), report(cam), frozen && report(frozen.cam));
        runs.push({ name: job.name, transport, ...comparison });
      }
    }
    return runs;
  } finally {
    for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

if (import.meta.main) {
  const at = process.argv.indexOf("--baseline");
  if (at >= 0) assert(process.argv[at + 1], "missing --baseline checkout");
  const runs = await ordinary(at < 0 ? undefined : process.argv[at + 1]);
  console.log(JSON.stringify({ node: process.version, simulated: true,
    units: "Decoded JSON includes the simulated extra declaration bytes. Encoded counts compressed payloads (WS includes framing).",
    pricing: "Tool scenarios only. Estimated prefix hits at 20:1:100, 520 tokens per image, 4 bytes per text token.",
    runs }, (k, v) => k === "rows" && !process.argv.includes("--full") ? undefined : v, 2));
}
