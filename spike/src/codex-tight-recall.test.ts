// Full masked WS replays with a smaller budget than the five-screen window.
// The local MCP handler reads only these disposable synthetic rollouts.
import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { loadVerifiedThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import { decodeBody, encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { readSelection, writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { capacityFixture, capacityPng } from "./codex-capacity-fixture.ts";
import { wsPair } from "./codex-wire-fixture.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

type Item = Record<string, any>;
const shot = (n: number) => ({ type: "function_call", name: "screenshot", call_id: "s" + n, arguments: "{}" });
const result = (n: number, side = 64) => ({ type: "function_call_output", call_id: "s" + n,
  output: [{ type: "input_image", image_url: "data:image/png;base64," + capacityPng(n, side).toString("base64") }] });
const visible = (items: Item[]) => items.flatMap(i => (i.output ?? []).filter((p: Item) =>
  p.type === "input_image").map(() => i.call_id));
const claims = (thread_id = THREAD, turn_id = "t") => ({ threadId: thread_id, "x-codex-turn-metadata": { thread_id, turn_id } });
function deny(r: Item) {
  assert.equal(r.isError, true);
  assert(r.content.every((p: Item) => p.type === "text"));
}

function scene(t: TestContext, fullLimit: number) {
  const root = mkdtempDisposableSync(join(tmpdir(), "cam-tight-recall-"));
  t.after(() => root.remove());
  for (const [key, value] of Object.entries({ CAM_DATA_DIR: root.path, CAM_LANG: "en", CODEX_HOME: join(root.path, "codex") })) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  const { ctx, append, input } = capacityFixture(root.path);
  const file = join(ctx.sessionsDir, globSync("**/*.jsonl", { cwd: ctx.sessionsDir })[0]);
  const pair = wsPair({ ...ctx, fullLimit }, call => call !== "again");
  const record = (...items: Item[]) => {
    input.push(...items);
    appendFileSync(file, items.map(item => line("response_item", item)).join(""));
  };
  for (let i = 0; i < 3; i++) append();
  const recall = async (sent: Item[], n: number, call_id: string) => {
    const parts = sent.find(i => i.call_id === "s" + n && i.output)!.output;
    assert(parts.every((p: Item) => p.type === "input_text"));
    const id = parts[0].text.match(/IMG-\d+/)?.[0];
    assert.equal(id, "IMG-" + String(n).padStart(3, "0"));
    const call = { type: "custom_tool_call", namespace: "functions", name: "exec", call_id,
      input: `const r=await tools.cam_view_image({ids:["${id}"]});for(const p of r.content)if(p.type==="image")image(p);` };
    pair.complete(call);
    record(call);
    const response = callTool("cam_view_image", { ids: [id] }, { ...claims(), callId: call_id }, ctx.sessionsDir);
    assert.equal(response.isError, false);
    const images = response.content.filter((p: Item) => p.type === "image");
    assert.equal(images.length, 1);
    assert.deepEqual(Buffer.from(images[0].data, "base64"), capacityPng(n));
    record({ type: "custom_tool_call_output", call_id, output: [
      { type: "input_image", image_url: `data:${images[0].mimeType};base64,${images[0].data}` },
    ] });
    return pair.send(input);
  };
  return { ctx, input, pair, record, recall, file };
}

test("multiple recalls never displace the latest parallel screenshot group or a previous copy", async t => {
  // Four images fit. Parallel results have different dimensions so WS can deliver both.
  const fullLimit = 74 * 1024;
  const { ctx, input, pair, record, recall } = scene(t, fullLimit);
  record(shot(4), shot(5), result(4), result(5, 60));
  let sent = await pair.send(input);
  assert(pair.native[0].decoded > fullLimit);
  assert.deepEqual(visible(sent).slice(-2), ["s4", "s5"]);
  sent = await recall(sent, 1, "first");
  sent = await recall(sent, 2, "second");
  assert.deepEqual(visible(sent), ["s4", "s5", "first", "second"]);
  // Even one byte less must fail closed when the whole group and both copies are required.
  await assert.rejects(wsPair({ ...ctx, fullLimit: pair.cam.at(-1)!.decoded - 1 }).send(input), /full replay exceeds limit/);
  pair.complete(shot(6));
  record(shot(6), result(6));
  sent = await pair.send(input);
  assert.deepEqual(visible(sent), ["first", "second", "s6"]);
  // The repeated lookup arrives as a delta. A later text result forces a
  // reconnect and must not become the most recent screenshot group.
  const delta = await recall(sent, 1, "again");
  assert.equal(pair.cam.at(-1)!.kind, "delta");
  assert.deepEqual(visible(delta), ["again"]);
  const layout = { type: "function_call", name: "layout", call_id: "layout", arguments: "{}" };
  pair.complete(layout);
  record(layout, { type: "function_call_output", call_id: "layout", output: [{ type: "input_text", text: "ready" }] });
  sent = await pair.send(input);
  pair.complete();
  assert.equal(pair.cam.at(-1)!.kind, "drop");
  assert.deepEqual(visible(sent), ["first", "second", "s6", "again"]);
  await assert.rejects(wsPair({ ...ctx, fullLimit: pair.cam.at(-1)!.decoded - 1 }).send(input), /full replay exceeds limit/);
  assert(pair.cam.every(r => r.decoded <= fullLimit));
  assert.deepEqual(await wsPair(ctx).send(input), sent);
  const index = loadVerifiedThreadIndex(ctx.sessionsDir, THREAD);
  assert.deepEqual([...index.copies.values()].map(c => c.of), ["IMG-001", "IMG-002", "IMG-001"]);
});

test("pins, exclusions and caller identity still govern a recalled screenshot after a tight replay", async t => {
  const fullLimit = 42 * 1024;
  const { ctx, input, pair, recall } = scene(t, fullLimit);
  const { sessionsDir, dir } = ctx;
  const sent = await recall(await pair.send(input), 1, "fetch");
  pair.complete();
  assert.deepEqual(visible(sent), ["s3", "fetch"]);
  const original = readSelection(THREAD, dir);
  const marks = { "function_call_output:s1#0": { id: "IMG-001", at: "2026-09-24T11:00:00Z" } };
  writeSelection({ ...original, pinned: marks }, dir);
  await assert.rejects(wsPair({ ...ctx, fullLimit }).send(input), /full replay exceeds limit/);
  assert.deepEqual(visible(await wsPair(ctx).send(input)), ["s1", "s3", "fetch"]);

  const args = { ids: ["IMG-001"] };
  // A second authorized task has its own, different IMG-001.
  const other = "01a0d301-0000-7000-8000-00000000ffff";
  startThread(sessionsDir, other, {}, 0, turn("t") + line("response_item", shot(99)) + line("response_item", result(99)));
  writeSelection({ ...original, threadId: other }, dir);
  const foreign = callTool("cam_view_image", args, claims(other), sessionsDir);
  assert.deepEqual(foreign.content.filter((p: Item) => p.type === "image").map((p: Item) => p.data),
    [capacityPng(99).toString("base64")]);
  deny(callTool("cam_view_image", { ...args, threadId: THREAD }, claims(other), sessionsDir));
  writeSelection({ ...original, auto: false, unchecked: marks }, dir);
  deny(callTool("cam_view_image", args, claims(), sessionsDir));
  await assert.rejects(wsPair(ctx).send(input), /automatic selection required/);
  // Manual mode uses HTTP. An exclusion covers the exact copy as well as its source.
  const wire = encodeBody(Buffer.from(JSON.stringify({ input })), "zstd");
  const { body } = rewriteBody(wire, "zstd", THREAD, sessionsDir, dir, ctx.turnId);
  assert.deepEqual(visible(JSON.parse(decodeBody(body, "zstd")!.toString()).input), ["s2", "s3"]);
});

test("an older Code Mode call can narrow image lookup but cannot authorize a disabled turn", t => {
  const { ctx, record, file } = scene(t, 42 * 1024);
  record({ type: "custom_tool_call", namespace: "functions", name: "exec", call_id: "fetch", id: "item-fetch",
    input: 'await tools.cam_view_image({ids:["IMG-001"]})' },
    { type: "custom_tool_call_output", call_id: "fetch", output: "done" }, shot(4), result(4));
  appendFileSync(file, turn("off") + line("turn_context", { turn_id: "off", disabled_plugin_ids: ["codex-attachment-manager@local"] }));
  const view = (id: string, turnId: string, location: Item) => callTool("cam_view_image", { ids: [id] },
    { ...claims(THREAD, turnId), ...location }, ctx.sessionsDir);
  const nested = { callId: "nested" };
  const known = [{ callId: "fetch" }, { itemId: "item-fetch", ...nested }];
  // The nested call alone need not have a matching rollout item. When the
  // outer call is identified it must never see a later shot in its turn.
  assert.equal(view("IMG-004", "t", nested).isError, false);
  deny(view("IMG-001", "t", { ...nested, turnId:"off" }));
  deny(view("IMG-001", "off", { ...nested, turn_id:"t" }));
  for (const location of known) deny(view("IMG-004", "t", location));
  for (const location of [{}, nested, ...known]) {
    const enabled = view("IMG-001", "t", location);
    assert.deepEqual(enabled.content.filter((p: Item) => p.type === "image").map((p: Item) => p.data),
      [capacityPng(1).toString("base64")]);
    deny(view("IMG-001", "off", location));
  }
  appendFileSync(file,line("turn_context",{turn_id:"t",disabled_plugin_ids:["codex-attachment-manager@local"]}));
  for(const location of [{},nested,...known]) deny(view("IMG-001","t",location));
});
