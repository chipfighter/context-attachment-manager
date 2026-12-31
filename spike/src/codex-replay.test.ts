import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { rewriteBody, rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { replayTarget, WS_INPUT_LIMIT } from "../../plugin/src/adapters/codex/replay.ts";
import { codexRequestReader, replayItemBytes } from "../../plugin/src/adapters/codex/request-reader.ts";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { capacityFixture, capacityPng } from "./codex-capacity-fixture.ts";
import { appendLayout, wsPair } from "./codex-wire-fixture.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

type Item = Record<string, any>;
const active = (sent: Item[]) => sent.flatMap(item => Array.isArray(item.output)
  ? item.output.filter((p: Item) => p.type === "input_image").map(() => item.call_id) : []);
const frame = (input: Item[]) => Buffer.from(JSON.stringify({ type: "response.create", model: "synthetic",
  client_metadata: { thread_id: THREAD, turn_id: "t" }, input }));
const complete = (ws: WsTurn) => ws.observe(Buffer.from(JSON.stringify({ type: "response.completed",
  response: { id: "r", status: "completed", output: [] } })));
const keys = (data: Buffer) => active(JSON.parse(data.toString()).input);

test("a failed optional replay or handoff leaves the ordinary selection intact", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-replay-fallback-"));
  const { ctx, input, append } = capacityFixture(root.path);
  for (let n = 0; n < 16; n++) append();
  const raw = frame(input);
  const ordinary = rewriteBody(raw, undefined, THREAD, ctx.sessionsDir, ctx.dir, "t");
  assert.equal(ordinary.report.replaced.length, 10);
  let stages = 0;
  const recovered = rewriteBody(raw, undefined, THREAD, ctx.sessionsDir, ctx.dir, "t", null, undefined, {
    replayBudget: { dir: ctx.dir, limit: ordinary.body.length - 1000, stage() {
      stages++;
      throw Error("no receipt");
    } },
  });
  assert.equal(stages, 1);
  assert.equal(recovered.report.replayUnavailable, true);
  assert.equal(recovered.report.replayOmitted, undefined);
  assert.deepEqual(recovered.body, ordinary.body);
  const json = JSON.parse(raw.toString());
  const result = rewriteCodexInput({ json, text: raw.toString() }, THREAD, ctx.sessionsDir, ctx.dir, "t",
    null, undefined, false, { get prompt(): string { throw Error("unavailable"); }, brief: "private", take: () => null });
  assert.equal(result.report.handoffUnavailable, true);
  assert.equal(result.report.handoff, undefined);
  assert.deepEqual(json, JSON.parse(ordinary.body.toString()));
});

test("a cold official HTTP replay preserves the submitted WS groups without a transport hint", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-group-replay-"));
  const { ctx, input, append } = capacityFixture(root.path, 32);
  const ws = new WsTurn(ctx);
  const sent = [input[0]];
  await ws.prepare(frame(input));
  for (let i = 1; i <= 3; i++) {
    append();
    const call = input.at(-2)!;
    const id = "r" + i;
    ws.observe(Buffer.from(JSON.stringify({ type: "response.completed", response: { id, status: "completed", output: [call] } })));
    const next = { ...JSON.parse(frame(input.slice(-1)).toString()), previous_response_id: id };
    const delta = await ws.prepare(Buffer.from(JSON.stringify(next)));
    sent.push(call, ...JSON.parse(delta.data.toString()).input);
  }
  assert.equal(sent.length, 10);
  assert.deepEqual(JSON.parse((await new WsTurn(ctx).prepare(frame(input))).data.toString()).input, sent);
  const settings = { model: "synthetic", prompt_cache_key: "stable", instructions: "Inspect.", tools: [{ type: "function", name: "screenshot" }] };
  const raw = Buffer.from(JSON.stringify({ ...settings, input }));
  let staged = 0;
  const budget = { dir: ctx.dir, limit: WS_INPUT_LIMIT, ingressLimit: WS_INPUT_LIMIT, stage: () => { staged++; } };
  const send = (options: Parameters<typeof rewriteBody>[8]) =>
    rewriteBody(raw, undefined, THREAD, ctx.sessionsDir, ctx.dir, "t", null, undefined, options).body;
  const cold = send({ replayBudget: budget });
  assert.deepEqual(JSON.parse(cold.toString()), { ...settings, input: sent });
  assert.deepEqual(send({ replayBudget: budget, resumeGroups: true }), cold);
  const unavailable = { bind(): never { throw Error("history pricing unavailable"); }, reject() {} };
  const recovered = rewriteBody(raw, undefined, THREAD, ctx.sessionsDir, ctx.dir, "t", null, undefined,
    { replayBudget: { ...budget, pressure: unavailable } });
  assert.equal(recovered.report.replayUnavailable, true);
  assert.deepEqual(recovered.body, cold, "falling back to ordinary selection must preserve group positions");
  const ordinary = send({});
  assert.equal(JSON.parse(ordinary.toString()).input.length, 8);
  assert.deepEqual(send({ replayBudget: budget, native: false }), ordinary);
  // Optional separators cannot push an otherwise admissible request over the hard limit.
  const tight = { ...budget, limit: ordinary.length, ingressLimit: ordinary.length };
  assert.deepEqual(send({ replayBudget: tight }), ordinary);
  const streamed = { text: raw.toString(), json: JSON.parse(raw.toString()) };
  rewriteCodexInput(streamed, THREAD, ctx.sessionsDir, ctx.dir, "t", null, undefined, false, null, undefined, tight);
  assert.equal(staged, 0);
  assert.deepEqual(streamed.json, JSON.parse(ordinary.toString()));
  const partial = { ...budget, limit: cold.length - 1, ingressLimit: cold.length - 1 };
  assert.deepEqual(JSON.parse(send({ replayBudget: partial }).toString()).input, sent.slice(0, -1));
  assert.deepEqual(send({ replayBudget: { ...budget, limit: cold.length, ingressLimit: cold.length } }), cold);
  assert.equal(staged, 0);
});

test("HTTP preserves only complete groups before an unknown image or a same-size collision", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-group-stop-"));
  const { ctx, input, append } = capacityFixture(root.path, 8);
  append(); append(); append(2); append();
  const budget = { dir: ctx.dir, limit: WS_INPUT_LIMIT, ingressLimit: WS_INPUT_LIMIT, stage: () => assert.fail() };
  const http = (source: Item[], resumeGroups = false) => JSON.parse(rewriteBody(Buffer.from(JSON.stringify({ input: source })),
    undefined, THREAD, ctx.sessionsDir, ctx.dir, "t", null, undefined, { replayBudget: budget, resumeGroups }).body.toString()).input as Item[];
  for (const unknown of [false, true]) {
    const source = structuredClone(input);
    if (unknown) source[6].output[1] = { type: "input_image", file_id: "synthetic" };
    for (const resume of [false, true]) {
      const wire = http(source, resume);
      assert.deepEqual(wire.flatMap((item, i) => item.role === "developer" && item.content[0].text === "" ? [wire[i-1].call_id] : []), ["s2"]);
      assert.deepEqual(active(wire), active(source));
    }
  }
});

test("manual selection and disabled readers do not opt in to HTTP grouping", () => {
  for (const mode of ["manual", "disabled"] as const) {
    using root = mkdtempDisposableSync(join(tmpdir(), "cam-group-scope-"));
    const { ctx, input, append } = capacityFixture(root.path, 8, mode);
    append(); append();
    const raw = Buffer.from(JSON.stringify({ input }));
    const send = (budget: boolean) => rewriteBody(raw, undefined, THREAD, ctx.sessionsDir, ctx.dir, "t", null, undefined,
      { replayBudget: budget ? { dir: ctx.dir, limit: WS_INPUT_LIMIT, ingressLimit: WS_INPUT_LIMIT, stage: () => assert.fail() } : undefined }).body;
    assert.deepEqual(send(true), send(false));
  }
});

test("HTTP requires a verified turn and known access unless explicitly resuming a collision", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-group-legacy-"));
  const { ctx, input, append } = capacityFixture(root.path, 8);
  const file = join(ctx.sessionsDir, globSync("**/*.jsonl", { cwd: ctx.sessionsDir })[0]);
  appendFileSync(file, line("turn_context", { turn_id: "t" }));
  append(); append();
  const raw = Buffer.from(JSON.stringify({ input }));
  const replayBudget = { dir: ctx.dir, limit: WS_INPUT_LIMIT, ingressLimit: WS_INPUT_LIMIT, stage: () => assert.fail() };
  const send = (turnId: string, resumeGroups = false) => JSON.parse(rewriteBody(raw, undefined, THREAD, ctx.sessionsDir, ctx.dir,
    turnId, null, undefined, { replayBudget, resumeGroups }).body.toString()).input as Item[];
  const empty = (item: Item) => item.role === "developer" && item.content[0]?.text === "";
  assert.equal(send("t").filter(empty).length, 0);
  assert.equal(send("t", true).filter(empty).length, 1);
  assert.equal(send("unverified", true).filter(empty).length, 0);
});

test("commit only completed frames, use exact final size, never move the normal screenshot wave", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-receipt-"));
  const { ctx, input, append } = capacityFixture(root.path);
  for (let n = 0; n < 7; n++) append();
  const old = frame(input);
  append();
  const data = frame(input);
  const raw = await new WsTurn(ctx).prepare(data);
  const limit = raw.data.length;
  const fitting = await new WsTurn({ ...ctx, fullLimit: limit }).prepare(data);
  assert.deepEqual(fitting.data, raw.data);
  const aborted = new WsTurn({ ...ctx, fullLimit: limit - 1 });
  const smaller = await aborted.prepare(data);
  assert.equal(smaller.stats.wireImages, 7);
  assert.equal(smaller.stats.rewrite.replayOmitted, 1);
  aborted.observe(Buffer.from(JSON.stringify({ type: "response.failed", response: { id: "failed" } })));
  assert.deepEqual((await new WsTurn(ctx).prepare(data)).data, raw.data);
  await assert.rejects(new WsTurn({ ...ctx, fullLimit: 1000 }).prepare(data), /full replay exceeds limit/);
  assert.deepEqual((await new WsTurn(ctx).prepare(data)).data, raw.data);
  const first = new WsTurn({ ...ctx, fullLimit: limit - 1 });
  const earlier = await first.prepare(data);
  const second = new WsTurn({ ...ctx, fullLimit: smaller.data.length - 1 });
  const later = await second.prepare(data);
  assert.equal(later.stats.wireImages, 6);
  complete(second);
  complete(first);
  assert(earlier.data.length > later.data.length);
  const loose = await new WsTurn(ctx).prepare(data);
  assert.deepEqual(loose.data, later.data);
  assert.equal((await new WsTurn(ctx).prepare(old)).stats.wireImages, 7);
  const [receipt] = readdirSync(join(ctx.dir, "replay"));
  const text = readFileSync(join(ctx.dir, "replay", receipt), "utf8");
  assert(!/IMG-|screenshot|base64|function_call|thread|response|input/.test(text));
  appendFileSync(join(ctx.dir, "replay", receipt), "broken\n");
  const pair = wsPair(ctx);
  const omitted = await pair.send(input);
  assert.deepEqual(active(omitted), ["s3","s4","s5","s6","s7","s8"]);
  for (let n = 9; n <= 15; n++) {
    append();
    pair.complete(input.at(-2));
    await pair.send(input);
  }
  assert.equal(pair.cam.at(-1)!.kind, "rollover");
  assert.equal(pair.cam.at(-1)!.originals, 5);
  pair.complete();
  const at = "2026-09-24T10:00:00Z";
  writeSelection({ threadId: THREAD, auto: true, autoSince: at, unchecked: {},
    pinned: { "function_call_output:s1#0": { id: "IMG-001", at } } }, ctx.dir);
  const pinned = keys((await new WsTurn(ctx).prepare(frame(input))).data);
  assert(pinned.includes("s1") && !pinned.includes("s2"));
});

test("a late note never changes an already confirmed placeholder, a changed source cannot use the receipt", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-receipt-history-"));
  const { ctx, input, append } = capacityFixture(root.path);
  for (let n = 0; n < 8; n++) append();
  const ws = new WsTurn({ ...ctx, fullLimit: 110 * 1024 });
  const before = await ws.prepare(frame(input));
  complete(ws);
  const file = join(ctx.sessionsDir, globSync("**/*.jsonl", { cwd: ctx.sessionsDir })[0]);
  const note = { type: "message", role: "assistant", content: [{type:"output_text",text:"[//]: # (cam IMG-001 later correction)"}] };
  input.push(note);
  appendFileSync(file, line("response_item", note));
  append();
  const after = await new WsTurn(ctx).prepare(frame(input));
  const first = (data: Buffer) => JSON.parse(data.toString()).input.find((i: Item) => i.call_id === "s1" && i.output).output;
  assert.deepEqual(first(after.data), first(before.data));
  assert(!keys(after.data).includes("s1"));
  const bad = structuredClone(input);
  bad[2].output[0].image_url = input[4].output[0].image_url;
  await assert.rejects(new WsTurn(ctx).prepare(frame(bad)), /rollout pending|full rewrite failed/);
  assert(!keys((await new WsTurn(ctx).prepare(frame(input))).data).includes("s1"));
});

test("HTTP protects a parallel group, prefers five actions where feasible and respects pins", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-receipt-group-"));
  const sessions = join(root.path, "sessions"), dir = join(root.path, "selection");
  const items: Item[] = [];
  const call = (i: number) => ({ type: "function_call", name: "screenshot", call_id: "c" + i, arguments: "{}" });
  const result = (i: number) => ({ type: "function_call_output", call_id: "c" + i,
    output: [{ type: "input_image", image_url: "data:image/png;base64," + capacityPng(i).toString("base64") }] });
  items.push({ type: "message", role: "user", content: [{ type: "input_text", text: "Inspect." }] },
    call(1),call(2),result(1),result(2));
  for (let i = 3; i <= 8; i++) items.push(call(i),result(i));
  startThread(sessions, THREAD, { source: "cli" }, 0, turn("t") +
    line("turn_context", { turn_id: "t", disabled_plugin_ids: [] }) + items.map(i => line("response_item",i)).join(""));
  const at = "2026-09-24T10:00:00Z";
  writeSelection({ threadId: THREAD, auto: true, autoSince: at, unchecked: {} }, dir);
  function send(input: Item[]) {
    const body = Buffer.from(JSON.stringify({ input }));
    const r = rewriteBody(body, undefined, THREAD, sessions, dir, "t", null, undefined, {
      replayBudget: { limit: body.length - 2000, dir, stage: () => {} } });
    return keys(r.body);
  }
  // Within the last five actions, losing one image is preferable to
  // losing both results of the oldest parallel action.
  assert.deepEqual(send(items.slice(0,-4)), ["c1","c2","c4","c5","c6"]);
  assert.deepEqual(send(items), ["c3","c4","c5","c6","c7","c8"]);
  writeSelection({ threadId: THREAD, auto: true, autoSince: at, unchecked: {},
    pinned: { "function_call_output:c1#0": { id: "IMG-001", at } } }, dir);
  assert.deepEqual(send(items), ["c1","c2","c4","c5","c6","c7","c8"]);
  writeSelection({ threadId: THREAD, auto: false, unchecked: {} }, dir);
  assert.equal(send(items).length, 8);
});

test("same-turn compaction lists emergency omissions instead of restoring those originals", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-receipt-compaction-"));
  const { ctx, input, append } = capacityFixture(root.path);
  for (let n = 0; n < 8; n++) append();
  const socket = new WsTurn({ ...ctx, fullLimit: 110 * 1024 });
  assert.equal((await socket.prepare(frame(input))).stats.wireImages, 6);
  complete(socket);
  const file = join(ctx.sessionsDir, globSync("**/*.jsonl", { cwd: ctx.sessionsDir })[0]);
  const kept = [input[0], { type: "compaction", id: "c", encrypted_content: "opaque" }];
  appendFileSync(file, line("compacted", { replacement_history: kept }));
  const r = rewriteBody(Buffer.from(JSON.stringify({input:kept})), undefined, THREAD, ctx.sessionsDir, ctx.dir, "t",
    null, undefined, { replayBudget: { limit: WS_INPUT_LIMIT, dir: ctx.dir, stage: () => assert.fail() } });
  assert.equal(r.report.compacted.listed, 8);
  assert.deepEqual(r.report.compacted.resent, ["IMG-003","IMG-004","IMG-005","IMG-006","IMG-007","IMG-008"]);
  assert.match(r.body.toString(), /IMG-001/);
});

test("the warmup response link counts against the full serialized budget", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-receipt-warm-"));
  const { ctx, input, append } = capacityFixture(root.path);
  for (let n = 0; n < 7; n++) append();
  const raw = frame(input);
  const fullLimit = (await new WsTurn(ctx).prepare(raw)).data.length;
  const ws = new WsTurn({ ...ctx, fullLimit });
  const json = JSON.parse(raw.toString());
  await ws.prepare(Buffer.from(JSON.stringify({ ...json, input: [], generate: false })));
  complete(ws);
  const out = await ws.prepare(Buffer.from(JSON.stringify({ ...json, previous_response_id: "r" })));
  assert.equal(keys(out.data).length, 6);
  assert.equal(JSON.parse(out.data.toString()).previous_response_id, "r");
});

for (const array of [false,true]) test("avoid a doomed full replay, array tool text=" + array, async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-receipt-logs-"));
  const { ctx, input, append } = capacityFixture(root.path, 48);
  const file = join(ctx.sessionsDir, globSync("**/*.jsonl", { cwd: ctx.sessionsDir })[0]);
  const pair = wsPair({ ...ctx, fullLimit: 80 * 1024 });
  for (let n = 1; n <= 16; n++) {
    append();
    if (n > 1) pair.complete(input.at(-2));
    await pair.send(input);
    if (n === 11) {
      if (array) {
        const call = { type: "function_call", name: "inspect", call_id: "layout", arguments: "{}" };
        const result = { type: "function_call_output", call_id: "layout",
          output: [{type:"input_text",text:"x".repeat(50000)}] };
        input.push(call,result);
        appendFileSync(file,line("response_item",call)+line("response_item",result));
      } else appendLayout(input, file, n, 510);
      pair.complete(input.at(-2));
      await pair.send(input);
    }
  }
  pair.complete();
  assert(pair.cam.every(row => row.decoded < 80 * 1024));
  assert(pair.cam.slice(1).every(row => row.kind === "delta"));
});

test("the host sets the replay budget independently of the raw body limit", () => {
  const previous = process.env.CAM_CODEX_REPLAY_MIB;
  try {
    for (const v of ["", "0", "NaN", "1.5", "513"]) {
      process.env.CAM_CODEX_REPLAY_MIB = v;
      assert.equal(replayTarget(), WS_INPUT_LIMIT);
    }
    process.env.CAM_CODEX_REPLAY_MIB = "5";
    assert.equal(replayTarget(), 5 * 1024 ** 2);
  } finally {
    if (previous === undefined) delete process.env.CAM_CODEX_REPLAY_MIB;
    else process.env.CAM_CODEX_REPLAY_MIB = previous;
  }
});

test("sizing the streamed representation includes escaped text, data URLs and metadata", () => {
  const url = "data:image/png;base64," + capacityPng(1,64).toString("base64");
  const item = { type: "function_call_output", call_id: "s1", output: [
    { type: "input_image", image_url: url, detail: "high" }, { type: "input_text", text: "工具\n结果" }] };
  const body = JSON.stringify({input:[item]});
  const reader = codexRequestReader("", THREAD, null);
  reader.write(Buffer.from(body.replaceAll("/", "\\/")));
  const parsed = reader.finish();
  assert.equal(replayItemBytes(parsed.json), Buffer.byteLength(body));
});
