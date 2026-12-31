import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { rewriteWsInput } from "../../plugin/src/adapters/codex/ws-input.ts";
import { capacityFixture } from "./codex-capacity-fixture.ts";
import { line, THREAD } from "./testfixtures.ts";

type Item = Record<string, any>;
const tools = [{ type: "function", name: "cam_view_image", parameters: {
  type: "object", required: ["ids"], properties: { ids: { type: "array", items: { type: "string" } } },
} }];
const frame = (input: Item[], previous_response_id?: string, tool_choice = "auto") =>
  Buffer.from(JSON.stringify({ type: "response.create", model: "synthetic", tools, tool_choice,
    client_metadata: { thread_id: THREAD, turn_id: "t" }, input, previous_response_id }));
const completed = (call: Item) => Buffer.from(JSON.stringify({ type: "response.completed",
  response: { id: "prior", status: "completed", output: [call] } }));

function compact(root: string, count: number, reviewed: boolean | "summary") {
  const { ctx, input, append } = capacityFixture(root, 24);
  const file = join(ctx.sessionsDir, globSync("**/*.jsonl", { cwd: ctx.sessionsDir })[0]);
  const message = "Summary of the previous work.";
  if (reviewed === "summary") append(count);
  else for (let i = 0; i < count; i++) append(1, 24 + i);
  if (reviewed) appendFileSync(file, line("response_item", {
    type: "message", role: "assistant", content: [{ type: "output_text",
      text: reviewed === "summary" ? message : "Checked the captures." }] }));
  const kept = [input[0], { type: "message", role: "user", content: [{ type: "input_text", text: message }] }];
  appendFileSync(file, line("compacted", { message, replacement_history: kept }));
  const start = input.length;
  return { ctx, file, input, append, full: () => [...kept, ...input.slice(start)] };
}

test("the summarizer's reply cannot retire a single large batch on a full WS request or its delta", () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "cam-ws-summary-"));
  const { ctx, input, append, full } = compact(work.path, 15, "summary");
  const initial = rewriteWsInput(frame(full()).toString(), ctx);
  assert(initial.ok);
  assert.equal(initial.prefix.retired, 0);
  assert.equal(initial.report.compacted.resent.length, 15);
  append();
  const delta = rewriteWsInput(frame(input.slice(-1), "prior").toString(), ctx, initial.prefix);
  assert(delta.ok);
  assert.equal(delta.prefix.retired, 0);
});

test("only a WS prefix relying on the image reader rejects lost access, including text-only deltas", async () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "cam-ws-reader-"));
  const { ctx, file, full } = compact(work.path, 1, true);
  const ws = new WsTurn(ctx);
  const initial = await ws.prepare(frame(full()));
  assert.equal(initial.stats.rewrite.archivedImages, 1);
  const call = { type: "function_call", name: "status", call_id: "check", arguments: "{}" };
  const output = { type: "function_call_output", call_id: call.call_id, output: "ok" };
  appendFileSync(file, line("response_item", call) + line("response_item", output));
  ws.observe(completed(call));
  const delta = JSON.parse(frame([output], "prior").toString());
  const send = (changes: Item) => ws.prepare(Buffer.from(JSON.stringify({ ...delta, ...changes })));
  for (const change of [{ tool_choice: "none" }, { tools: [] }, { tools: [{ ...tools[0], parameters: {} }] }])
    await assert.rejects(send(change), /image reader changed/);
  assert.equal((await send({ tools: undefined })).stats.delta, true);

  // Without a reader the new full request sends the original. Further
  // changes to the tool list do not invalidate that independent prefix.
  const replay = new WsTurn(ctx);
  const restored = await replay.prepare(frame(full(), undefined, "none"));
  assert.equal(restored.stats.wireImages, 1);
  assert.equal(restored.stats.rewrite.archivedImages, undefined);
  replay.observe(completed(call));
  assert.equal((await replay.prepare(Buffer.from(JSON.stringify({ ...delta, tools: [] })))).stats.delta, true);
});

for (const revoke of ["turn", "namespace"]) {
  test("a WS delta cannot continue after the reader is revoked by " + revoke, async () => {
    using work = mkdtempDisposableSync(join(tmpdir(), "cam-ws-revoke-"));
    const { ctx, file, full, input, append } = compact(work.path, 1, true);
    const ws = new WsTurn(ctx);
    await ws.prepare(frame(full()));
    if (revoke === "turn") appendFileSync(file, line("turn_context", {
      turn_id: "t", disabled_plugin_ids: ["codex-attachment-manager@local"] }));
    append();
    ws.observe(completed(input.at(-2)!));
    const group = input.slice(-1);
    if (revoke === "namespace") {
      const notice = { type: "message", role: "developer", content: [{ type: "input_text",
        text: "<tools>\nRemoved deferred tool namespaces:\n- mcp__codex_attachment_manager\n</tools>" }] };
      group.push(notice);
      appendFileSync(file, line("response_item", { ...notice, internal_chat_message_metadata_passthrough:
        { turn_id: "t", content_item_kinds: ["tools.deferred_namespaces"] } }));
    }
    await assert.rejects(ws.prepare(frame(group, "prior")), /image reader changed/);
  });
}

test("a WS reconnect sees later use of a restored image only within the matched request", async () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "cam-ws-last-"));
  const { ctx, input, append, full } = compact(work.path, 2, false);
  const before = frame(full());
  const ws = new WsTurn(ctx);
  const initial = await ws.prepare(before);
  assert.deepEqual(initial.stats.rewrite.compacted.resent, ["IMG-002"]);
  assert(initial.data.includes(input.at(-1)!.output[0].image_url));
  append();
  ws.observe(completed(input.at(-2)!));
  const delta = await ws.prepare(frame(input.slice(-1), "prior"));
  assert.equal(delta.stats.wireImages, 1);
  const reconnect = await new WsTurn(ctx).prepare(frame(full()));
  assert.deepEqual(reconnect.stats.rewrite.compacted.resent, []);
  assert.equal(reconnect.stats.wireImages, 1);
  assert(reconnect.data.includes(input.at(-1)!.output[0].image_url));
  assert.deepEqual((await new WsTurn(ctx).prepare(before)).data, initial.data);
});

for (const mode of ["covered", "partial", "disabled"]) {
  test("ordinary local compaction at the first WS rollover: " + mode, async () => {
    using work = mkdtempDisposableSync(join(tmpdir(), "cam-ws-manifest-"));
    const archived = mode === "partial" ? 9 : 10;
    const { ctx, input, append, full } = compact(work.path, archived, true);
    for (let i = archived; i < 14; i++) append();
    const choice = mode === "disabled" ? "none" : "auto";
    const before = frame(full(), undefined, choice);
    const ws = new WsTurn(ctx);
    const prefix = await ws.prepare(before);
    assert.equal(prefix.stats.rewrite.replayOmitted, undefined);
    assert.equal(prefix.stats.rewrite.compacted.listed, archived);
    assert.equal(prefix.stats.rewrite.compacted.resent.length, mode === "disabled" ? archived : 0);
    assert.equal(prefix.stats.wireImages, mode === "disabled" ? 14 : 14 - archived);

    append();
    ws.observe(completed(input.at(-2)!));
    const delta = ws.prepare(frame(input.slice(-1), "prior", choice));
    if (mode === "covered") {
      const out = await delta;
      assert.equal(out.stats.rewrite.rolloverCovered, 10);
      assert.equal(out.stats.wireImages, 1);
      assert.equal(JSON.parse(out.data.toString()).input[0].call_id, "s15");
    } else {
      // A single live image or restored original in the retiring batch
      // requires an independent full replay at the exact rejected boundary.
      let expectedBatch: string | undefined;
      await assert.rejects(delta, (error: unknown) => {
        if (!(error instanceof Error) || !("batch" in error) || typeof error.batch !== "string") return false;
        expectedBatch = error.batch;
        return error.message === "screenshot batch due";
      });
      assert.ok(expectedBatch);
      await assert.rejects(new WsTurn({ ...ctx, expectedBatch }).prepare(before), /screenshot replay mismatch/);
      const replay = await new WsTurn({ ...ctx, expectedBatch }).prepare(frame(full(), undefined, choice));
      assert.equal(replay.stats.wireImages, 5);
    }
    assert.deepEqual((await new WsTurn(ctx).prepare(before)).data, prefix.data);
  });
}
