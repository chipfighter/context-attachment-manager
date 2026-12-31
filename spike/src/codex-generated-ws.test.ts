// Synthetic rollouts and Responses frames. No socket, server or model.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityPng } from "./codex-capacity-fixture.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

// Six 64 x 64 PNGs fit. The seventh leaves room for four after a batch.
process.env.CAM_GENERATED_BUDGET_MB = "0.1";
type Json = Record<string, any>;
const tools = [{ type: "function", name: "cam_view_image", parameters: {
  type: "object", required: ["ids"], properties: { ids: { type: "array", items: { type: "string" } } },
} }];
const client_metadata = { thread_id: THREAD, turn_id: "t" };
const frame = (input: Json[], changes: Json = {}) => Buffer.from(JSON.stringify({
  type: "response.create", model: "synthetic", tools, tool_choice: "auto", client_metadata, input, ...changes,
}));
const complete = (call: Json) => Buffer.from(JSON.stringify({ type: "response.completed",
  response: { id: call.call_id, status: "completed", output: [call] } }));
const record = (item: Json) => line("response_item", item);
const context = (disabled_plugin_ids: string[]) => line("turn_context", { turn_id: "t", disabled_plugin_ids });

function fixture(root: string, count = 7) {
  const ctx = { threadId: THREAD, sessionsDir: join(root, "sessions"), dir: join(root, "selection") };
  const input: Json[] = [{ type: "message", role: "user", content: [{ type: "input_text", text: "Render variants." }] }];
  const file = startThread(ctx.sessionsDir, THREAD, { source: "cli" }, 0, turn("t") + context([]) + record(input[0]));
  writeSelection({ threadId: THREAD, auto: true, autoSince: "2026-09-24T10:00:00Z", unchecked: {} }, ctx.dir);
  let step = 0;
  function append(image = true) {
    const call_id = "step" + ++step;
    const call = { type: "custom_tool_call", namespace: "functions", name: "exec", call_id,
      input: image ? "generatedImage(await tools.image_gen__imagegen({}))" : 'text("done")' };
    const result = { type: "custom_tool_call_output", call_id, output: image ? [
      { type: "input_image", image_url: "data:image/png;base64," + capacityPng(step).toString("base64") },
      { type: "input_text", text: `Generated images are saved to /generated_images as /generated_images/${step}.png by default` },
    ] : "done" };
    input.push(call, result);
    appendFileSync(file, record(call) + record(result));
    const delta = (changes: Json = {}) => frame([result], { previous_response_id: call_id, ...changes });
    return { call, delta };
  }
  while (step < count) append();
  return { ctx, file, input, append };
}

test("only a full reconnect budgets generated results, even across the screenshot rollover", async () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "cam-drafts-ws-"));
  const { ctx, input, append } = fixture(work.path, 6);
  const original = new WsTurn(ctx);
  assert.equal((await original.prepare(frame(input))).stats.wireImages, 6);
  const seventh = append();
  original.observe(complete(seventh.call));
  const live = await original.prepare(seventh.delta());
  assert.equal(live.stats.delta, true);
  assert.equal(live.stats.wireImages, 1);
  assert.equal(live.stats.rewrite.generatedOmissions, undefined);

  const ws = new WsTurn(ctx);
  const snapshot = frame(input);
  const full = await ws.prepare(snapshot);
  ws.checkSelection();
  assert.equal(full.stats.rewrite.generatedOmissions, 3);
  assert.equal(full.stats.wireImages, 4);
  for (let n = 8; n <= 16; n++) {
    const { call, delta } = append();
    ws.observe(complete(call));
    const next = await ws.prepare(delta({ tools: undefined }));
    ws.checkSelection();
    const sent = JSON.parse(next.data.toString());
    assert.equal(sent.previous_response_id, call.call_id);
    assert.equal(next.stats.wireImages, 1);
    assert.deepEqual(next.stats.rewrite.replaced, []);
    assert.equal(next.stats.rewrite.generatedOmissions, undefined);
    assert.deepEqual(sent.input[0].output.find((p: Json) => p.type === "input_image"), input.at(-1)!.output[0]);
    if (n === 8) {
      const retry = await new WsTurn(ctx).prepare(frame(input));
      assert.deepEqual(JSON.parse(retry.data.toString()).input,
        [...JSON.parse(full.data.toString()).input, call, ...sent.input]);
    }
  }
  assert.deepEqual((await new WsTurn(ctx).prepare(snapshot)).data, full.data);
});

test("deferred image discovery stays live through submission and each subsequent tool result", async () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "cam-drafts-ws-"));
  const { ctx, file, input, append } = fixture(work.path, 0);
  const notice = { type: "message", role: "developer", content: [{ type: "input_text",
    text: "<tools>\nDeferred tool namespaces:\n- mcp__codex_attachment_manager\n</tools>" }],
    internal_chat_message_metadata_passthrough: { turn_id: "t", content_item_kinds: ["tools.deferred_namespaces"] } };
  input.push(notice);
  appendFileSync(file, record(notice));
  for (let i = 0; i < 7; i++) append();
  const full = frame(input, { tools: [{ type: "custom", name: "exec", description: "Use image(item) and ALL_TOOLS." }] });
  const reader = join(ctx.dir, "readers", String(process.pid));
  mkdirSync(join(ctx.dir, "readers"));
  writeFileSync(reader, "cam_read_log/1");
  const ws = new WsTurn(ctx);
  const first = await ws.prepare(full);
  assert.equal(first.stats.rewrite.generatedDeferred, true);
  assert.equal(first.stats.wireImages, 4);
  ws.checkSelection();
  const { call, delta } = append(false);
  ws.observe(complete(call));
  writeFileSync(reader, "");
  await assert.rejects(ws.prepare(delta({ tools: undefined })), /image reader changed/);
  assert.equal((await new WsTurn(ctx).prepare(full)).stats.wireImages, 7);
  writeFileSync(reader, "cam_read_log/1");
  await ws.prepare(delta({ tools: undefined }));
  writeFileSync(reader, "");
  assert.throws(() => ws.checkSelection(), /image reader changed/);

  // The server can still be running when Codex withdraws this namespace.
  writeFileSync(reader, "cam_read_log/1");
  const retry = new WsTurn(ctx), queued = new WsTurn(ctx);
  await retry.prepare(full);
  assert.equal((await queued.prepare(full)).stats.wireImages, 4);
  retry.observe(complete(call));
  queued.checkSelection();
  appendFileSync(file, record({ ...notice, content: [
    { type: "input_text", text: "Updated permissions" },
    { type: "input_text", text: "<tools>\nRemoved deferred tool namespaces:\n- mcp__codex_attachment_manager\n</tools>" },
  ], internal_chat_message_metadata_passthrough: {
    turn_id: "t", content_item_kinds: ["permissions.instructions", "tools.deferred_namespaces"],
  } }));
  assert.throws(() => queued.checkSelection(), /image reader changed/);
  await assert.rejects(retry.prepare(delta({ tools: undefined })), /image reader changed/);
  assert.equal((await new WsTurn(ctx).prepare(full)).stats.wireImages, 7);
  const text = full.toString(), json = JSON.parse(text);
  rewriteCodexInput({ text, json }, THREAD, ctx.sessionsDir, ctx.dir, "t", null,
    undefined, false, null, undefined, { dir: ctx.dir, limit: 1024 ** 2, stage() {} });
  assert.equal(findImages(json.input).length, 7);
});

test("a later tool list cannot leave a queued or replayed additional_tools grant live", async () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "cam-drafts-ws-"));
  const { ctx, file, input, append } = fixture(work.path, 0);
  const grant = { type: "additional_tools", role: "developer", tools };
  input.push(grant);
  appendFileSync(file, record(grant));
  for (let i = 0; i < 7; i++) append();
  const full = frame(input, { tools: [] });
  const ws = new WsTurn(ctx);
  assert.equal((await ws.prepare(full)).stats.wireImages, 4);
  appendFileSync(file, record({ ...grant, tools: [] }));
  assert.throws(() => ws.checkSelection(), /image reader changed/);
  assert.equal((await new WsTurn(ctx).prepare(full)).stats.wireImages, 7);
});

test("a generated-image prefix requires unchanged tools and owner even for a text-only continuation", async () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "cam-drafts-ws-"));
  const { ctx, input, append } = fixture(work.path);
  const ws = new WsTurn(ctx);
  const full = frame(input);
  assert.equal((await ws.prepare(full)).stats.rewrite.generatedOmissions, 3);
  const { call, delta } = append(false);
  ws.observe(complete(call));
  for (const change of [{ tools: [] }, { tools: [{ ...tools[0], parameters: {} }] }, { tool_choice: "none" },
    { tool_choice: { type: "function", name: "cam_view_image" } }, { client_metadata: { ...client_metadata, agent_id: "other" } }]) {
    await assert.rejects(ws.prepare(delta(change)), /image reader changed/);
  }
  assert.deepEqual((await ws.prepare(delta())).data, delta());

  // A new full request with no permission keeps originals and has no dependency.
  const fallback = new WsTurn(ctx);
  const raw = JSON.parse(full.toString());
  assert.equal((await fallback.prepare(frame(raw.input, { tool_choice: "none" }))).stats.wireImages, 7);
  fallback.observe(complete(call));
  assert.equal((await fallback.prepare(delta({ tools: [] }))).stats.delta, true);
});

for (const timing of ["before", "after", "queued"]) {
  test("revocation blocks a generated-image prefix and restores originals over HTTP: " + timing, async () => {
    using work = mkdtempDisposableSync(join(tmpdir(), "cam-drafts-ws-"));
    const { ctx, input, append, file } = fixture(work.path);
    const ws = new WsTurn(ctx);
    const full = frame(input);
    assert.equal((await ws.prepare(full)).stats.wireImages, 4);
    const revoke = () => appendFileSync(file, context(["codex-attachment-manager@local"]) + context([]));
    if (timing === "before") revoke();
    const { call, delta } = append();
    ws.observe(complete(call));
    if (timing === "queued") {
      await ws.prepare(delta());
      revoke();
      assert.throws(() => ws.checkSelection(), /image reader changed/);
    } else {
      if (timing === "after") revoke();
      await assert.rejects(ws.prepare(delta()), /image reader changed/);
    }
    assert.equal((await new WsTurn(ctx).prepare(full)).stats.wireImages, 7);
    const text = frame(input).toString(), json = JSON.parse(text);
    const { report } = rewriteCodexInput({ text, json }, THREAD, ctx.sessionsDir, ctx.dir, "t", null,
      undefined, true, undefined, undefined, { dir: ctx.dir, limit: 1024 ** 2, stage() {} });
    assert.equal(report.generatedOmissions, undefined);
    assert.equal(findImages(json.input).length, 8);
  });
}
