// Synthetic Responses messages and rollouts only. No server or credentials.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { rewriteWsInput, type WsContext, type WsPrefix } from "../../plugin/src/adapters/codex/ws-input.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { requestUsage } from "../../plugin/src/core/engine/request-usage.ts";
import { autoFeatureNote } from "../../plugin/src/core/words.ts";
import { blue, line, red, startThread, THREAD, turn, upload } from "./testfixtures.ts";

type Json = Record<string, any>;
const now = "2026-09-24T11:20:30Z";
const active = { threadId: THREAD, auto: true, autoSince: now, unchecked: {} };
const first = { type: "message", role: "user", content: [{ type: "input_text", text: "Draw a landscape" }] };
const image = (bytes: Buffer) => ({ type: "input_image", image_url: "data:image/png;base64," + bytes.toString("base64") });
const call = (call_id: string, input = "generatedImage(await tools.image_gen__imagegen({}))") =>
  ({ type: "custom_tool_call", namespace: "functions", name: "exec", call_id, input });
const output = (call_id: string, output: Json[] | string = [image(red)]) => ({ type: "custom_tool_call_output", call_id, output });
const items = (...items: Json[]) => items.map(item => line("response_item", item)).join("");
const frame = (input: Json[], previous = false) => JSON.stringify({ type: "response.create", model: "synthetic",
  tools: [{ type: "custom", name: "exec" }], client_metadata: { arbitrary: "kept" },
  ...(previous ? { previous_response_id: "resp-test" } : {}), input });

function fixture(root: string, prior = "", meta: Json = {}) {
  const ctx: WsContext = { threadId: THREAD, turnId: "t", sessionsDir: join(root, "sessions"), dir: join(root, "selection") };
  const file = startThread(ctx.sessionsDir, THREAD, { source: "cli", ...meta }, 0, prior + turn("t") + items(first));
  writeSelection(active, ctx.dir);
  const append = (...values: Json[]) => appendFileSync(file, items(...values));
  const send = (input: Json[], previous?: WsPrefix, calls?: string[]) => {
    const result = rewriteWsInput(frame(input, !!previous), { ...ctx, calls }, previous);
    assert(result.ok, result.ok ? "" : result.reason);
    return { ...result, input: JSON.parse(result.text).input as Json[] };
  };
  return { ctx, file, append, send };
}

test("a managed full request matches HTTP for older, pinned and new images", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const record = upload("m", "a", [["a.png", red], ["b.png", blue]]);
  const { ctx, send, append } = fixture(tmp.path, turn("a") + record);
  writeSelection({ ...active, pinned: { "m#1": { id: "IMG-002", at: now } } }, ctx.dir);
  const input = [JSON.parse(record).payload, first];
  const text = frame(input), json = JSON.parse(text);
  const expected = rewriteCodexInput({ json, text }, THREAD, ctx.sessionsDir, ctx.dir, ctx.turnId, null);
  const result = send(input);
  assert.deepEqual(JSON.parse(result.text), json);
  assert.deepEqual(result.report, expected.report);
  assert.equal(result.report.replaced[0].id, "IMG-001");
  assert(!result.text.includes(image(red).image_url));
  assert(result.text.includes(image(blue).image_url));
  append(call("new"), output("new"));
  const delta = send([output("new")], result.prefix);
  assert.equal(delta.input.length, 1);
  assert.match(delta.input[0].output[0].text, /IMG-003/);
  assert(!delta.text.includes(image(blue).image_url));
});

const effortUpdate = (effort: string) => ({ type: "configuration_update", reasoning: { effort } });

test("an effort change at the end of the full request belongs to its prefix, not the next tool group", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { ctx, file, send, append } = fixture(tmp.path);
  const low = effortUpdate("low");
  const input = [first, low];
  assert.deepEqual(rewriteWsInput(frame(input), ctx), { ok: false, reason: "rollout pending" });
  appendFileSync(file, line("event_msg", { type: "item_completed" }));
  append({ reasoning: { effort: "low" }, type: "configuration_update" });
  const base = send(input);
  assert.equal(base.text, frame(input));
  append(call("a"), output("a"), call("b"), output("b", "done"));
  const a = send([output("a")], base.prefix, ["a"]);
  assert.deepEqual(a.input[0].output.at(-1), image(red));
  assert.equal(send([output("b", "done")], a.prefix, ["b"]).text, frame([output("b", "done")], true));
  assert.deepEqual(send(input), base);
  assert.equal(rewriteWsInput(frame([output("a")], true), { ...ctx, calls: ["other"] }, base.prefix).ok, false);
  const earlier = send([first]);
  assert.equal(rewriteWsInput(frame([output("a")], true), ctx, earlier.prefix).ok, false);
});

test("an effort marker cannot skip unrelated history, unverified settings or a compaction", () => {
  const low = effortUpdate("low");
  for (const gap of [
    items(effortUpdate("high")), items({ ...low, tools: [] }), items({ ...low, reasoning: { effort: "low", extra: true } }),
    items(call("hidden"), output("hidden")), items({ type: "message", role: "developer", content: [] }),
    line("compacted", { replacement_history: [] }), turn("later"),
  ]) {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
    const { ctx, file, append } = fixture(tmp.path);
    appendFileSync(file, gap);
    append(low, call("a"), output("a"));
    assert.equal(rewriteWsInput(frame([first, low]), ctx).ok, false);
  }
});

test("unknown configuration changes are never treated as verified reasoning metadata", () => {
  for (const update of [
    { type: "configuration_update", tools: [] }, { ...effortUpdate("low"), extra: "other" },
    { type: "configuration_update", reasoning: { effort: null } },
  ]) {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
    const { ctx, append } = fixture(tmp.path);
    append(update);
    assert.equal(rewriteWsInput(frame([first, update]), ctx).ok, false);
  }
});

test("a deferred namespace notice after a complete group survives delta and replay with the same image boundary", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { ctx, file, send, append } = fixture(tmp.path);
  const update = effortUpdate("low");
  append(update);
  const base = send([first, update]);
  const notice = { type: "message", role: "developer", content: [{ type: "input_text", text: "<tools>new namespace</tools>" }] };
  const meta = { turn_id: "t", content_item_kinds: ["tools.deferred_namespaces"] };
  append(call("a"), output("a"));
  appendFileSync(file, line("event_msg", { type: "token_count" }));
  append({ ...notice, id: "ns", internal_chat_message_metadata_passthrough: meta });
  const delta = send([output("a"), notice], base.prefix, ["a"]);
  assert.equal(delta.report.featureAt, 1);
  assert.deepEqual(delta.input[2], notice);
  const replay = rewriteWsInput(frame([first, update, call("a"), output("a"), notice]), { ...ctx, featureAfterTools: true });
  assert(replay.ok);
  assert.deepEqual(JSON.parse(replay.text).input.slice(-3), delta.input);
  append(call("b"), output("b", "ok"));
  const next = send([output("b", "ok")], delta.prefix);
  const replayNext = send([output("b", "ok")], replay.prefix);
  assert.equal(replayNext.text, next.text);
  assert.equal(replayNext.prefix.through, next.prefix.through);
  for (const invalid of [
    [notice], [notice, output("a")], [output("a"), { ...notice, id: "unrelated" }],
    [output("a"), { ...notice, internal_chat_message_metadata_passthrough: { ...meta, turn_id: "other" } }],
    [output("a"), { ...notice, content: [{ type: "input_text", text: "different" }] }],
    [output("a"), { ...notice, content: [...notice.content, image(blue)] }],
  ]) assert.equal(rewriteWsInput(frame(invalid, true), ctx, base.prefix).ok, false);
});

test("unrelated developer messages and other turns cannot extend a tool group", () => {
  for (const [turn_id, kind] of [["other", "tools.deferred_namespaces"], ["t", "unrelated"]]) {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
    const { ctx, send, append } = fixture(tmp.path);
    const base = send([first]);
    const notice = { type: "message", role: "developer", content: [{ type: "input_text", text: "<tools>notice</tools>" }],
      internal_chat_message_metadata_passthrough: { turn_id, content_item_kinds: [kind] } };
    append(call("a"), output("a"), notice);
    assert.equal(rewriteWsInput(frame([output("a"), notice], true), ctx, base.prefix).ok, false);
  }
});

test("the first delta labels both parallel outputs before appending the only feature note", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append } = fixture(tmp.path);
  const base = send([first]);
  assert.equal(base.text, frame([first]));
  const view = { type: "function_call", name: "view_image", call_id: "b", arguments: JSON.stringify({ path: "/tmp/b.png" }) };
  const viewed = { type: "function_call_output", call_id: "b", output: [image(blue)] };
  const outputs = [output("a"), viewed];
  append(call("a"), view, ...outputs);
  const d = send(outputs, base.prefix, ["a", "b"]);
  assert.equal(d.report.featureAt, 2);
  assert.equal(d.report.labeled, 2);
  assert.deepEqual(d.input.slice(0, 2).map(item => item.call_id), ["a", "b"]);
  assert.match(d.input[0].output[0].text, /IMG-001/);
  assert.match(d.input[1].output[0].text, /IMG-002.*b\.png/);
  assert.deepEqual(d.input[0].output[1], image(red));
  assert.deepEqual(d.input[1].output[1], image(blue));
  assert.equal(d.input[2].role, "developer");
  assert([autoFeatureNote("zh"), autoFeatureNote("en")].includes(d.input[2].content[0].text));
  assert.equal(JSON.parse(d.text).previous_response_id, "resp-test");
  assert(!JSON.stringify(d.prefix).includes("data:image"));
  append(call("c"), output("c"));
  assert.deepEqual(send(outputs, base.prefix, ["a", "b"]), d);
  const c = send([output("c")], d.prefix);
  assert.equal(c.input.length, 1);
  assert.match(c.input[0].output[0].text, /IMG-003/);
  assert.equal(c.report.featureAt, undefined);
  assert(!c.text.includes("b.png"));
});

test("late images wait for disk and mismatches, missing calls and partial groups never pass through", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { ctx, send, append } = fixture(tmp.path);
  const { prefix } = send([first]);
  const request = frame([output("a")], true);
  append(call("a"));
  assert.deepEqual(rewriteWsInput(request, ctx, prefix), { ok: false, reason: "rollout pending" });
  append(call("b"), output("a"), output("b", "done"));
  assert.equal(rewriteWsInput(request, ctx, prefix).ok, false);
  const group = [output("a"), output("b", "done")];
  assert.equal(rewriteWsInput(frame(group, true), { ...ctx, calls: ["a"] }, prefix).ok, false);
  for (const malformed of [
    [output("a"), output("a")], [output("a", [image(blue)]), group[1]], [group[1], group[0]],
    [output("unknown")], [first], [{ type: "compaction", id: "C1" }],
  ]) assert.equal(rewriteWsInput(frame(malformed, true), ctx, prefix).ok, false);
  assert.equal(send(group, prefix).report.featureAt, 2);
});

test("selection changes, lost prefixes, manual exclusions and unrecognized frames return no payload", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { ctx, append, send } = fixture(tmp.path);
  const { prefix } = send([first]);
  append(call("a"), output("a"));
  const text = frame([output("a")], true);
  const failure = (text: string, context: WsContext, previous?: WsPrefix) => {
    const result = rewriteWsInput(text, context, previous);
    assert.equal(result.ok, false);
    assert(!("text" in result));
  };
  failure(text, ctx);
  failure(text, { ...ctx, turnId: "other" }, prefix);
  failure(text, { ...ctx, threadId: "other" }, prefix);
  for (const invalid of ["{", "null", '{"type":"response.create","input":false}', '{"type":"unknown","input":[]}',
    text.replace('"model":"synthetic"', '"number":9007199254740993')]) failure(invalid, ctx, prefix);
  const mark = { "custom_tool_call_output:a#0": { id: "IMG-001", at: now } };
  writeSelection({ ...active, pinned: mark }, ctx.dir);
  failure(text, ctx, prefix);
  writeSelection({ ...active, auto: false, unchecked: mark }, ctx.dir);
  failure(text, ctx, prefix);
  failure(frame([first, call("a"), output("a")]), ctx);
});

test("a matched compaction is applied once, and the delta cannot cross a new boundary", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const c1 = { type: "compaction", id: "C1", encrypted_content: "opaque" };
  const { ctx, file, send, append } = fixture(tmp.path, turn("old") + upload("old", "old", [["one.png", red]]) +
    line("compacted", { replacement_history: [c1] }));
  const base = send([c1, first]);
  assert.equal(base.report.compacted.listed, 1);
  const bytesReduced = Buffer.byteLength(frame([c1, first])) - Buffer.byteLength(base.text);
  assert(bytesReduced < 0);
  for (const full of [base, send([c1, first])]) {
    assert.deepEqual(requestUsage(full.report, Buffer.byteLength(frame([c1, first])), Buffer.byteLength(full.text)), {
      requests: 1, images: 0, omitted: 0, handoffImages: 0, bytesReduced,
    });
  }
  assert.equal(rewriteWsInput(frame([{ ...c1, id: "unknown" }, first]), ctx).ok, false);
  append(call("a"), output("a", [image(blue)]));
  const d = send([output("a", [image(blue)])], base.prefix);
  assert.match(d.input[0].output[0].text, /IMG-002/);
  assert(!d.text.includes("C1"));
  assert(!d.text.includes("IMG-001"));
  appendFileSync(file, line("compacted", { replacement_history: [{ type: "compaction", id: "C2" }] }));
  append(call("b"), output("b"));
  assert.equal(rewriteWsInput(frame([output("b")], true), ctx, d.prefix).ok, false);
});

const capture = (i: number) => [call("s" + i, "image(await tools.screenshot({}))"), output("s" + i)];

test("an unreturnable screenshot counts as fixed bytes, never as the first rollover slot", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append, ctx } = fixture(tmp.path);
  const large = [call("big", "image(await tools.screenshot({}))"),
    output("big", [{ type: "input_image", image_url: "data:image/jpeg;base64," + "A".repeat(16 * 1024 ** 2) }])];
  const ordinary = Array.from({length: 14}, (_, i) => capture(i + 1)).flat();
  append(...large, ...ordinary);
  const full = send([first, ...large, ...ordinary]);
  assert.equal(full.report.replaced.length, 0);
  assert.equal(full.prefix.retired, 0);
  assert.equal(full.prefix.screenshots.flat().length, 14);
  assert(full.prefix.fixedBytes >= 16 * 1024 ** 2);
  const last = capture(15);
  append(...last);
  assert.deepEqual(rewriteWsInput(frame([last[1]], true), ctx, full.prefix),
    { ok: false, reason: "screenshot batch due" });
  const tight = rewriteWsInput(frame([last[1]], true), { ...ctx, fullLimit: 16 * 1024 ** 2 }, full.prefix);
  assert(tight.ok);
  assert.equal(tight.report.rolloverDeferred, "required replay exceeds target");
  assert.equal(tight.prefix.retired, 0);
});

test("compacted native video frames cannot advance the screenshot rollover", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append, ctx, file } = fixture(tmp.path);
  const marker = { type:"compaction", id:"video", encrypted_content:"summary" };
  append({ type:"function_call", name:"video_read", call_id:"v", arguments:"{}" },
    { type:"function_call_output", call_id:"v", output:[image(blue)] });
  appendFileSync(file, line("compacted", { replacement_history:[marker] }));
  const ordinary = Array.from({length: 14}, (_, i) => capture(i + 1)).flat();
  append(...ordinary);
  const replay = send([marker, ...ordinary]);
  assert.equal(replay.report.replaced.length, 0);
  assert.equal(replay.prefix.retired, 0);
  const next = capture(15);
  append(...next);
  assert.deepEqual(rewriteWsInput(frame([next[1]], true), ctx, replay.prefix),
    { ok: false, reason:"screenshot batch due" });
});

test("a full rollover preserves the appended feature note through two batches and the next WS turn", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append, ctx, file } = fixture(tmp.path);
  ctx.featureAfterTools = true;
  let { prefix } = send([first]);
  const all: Json[] = [first];
  let sent = [first] as Json[];
  for (let i = 1; i <= 26; i++) {
    const [action, result] = capture(i);
    append(action, result);
    all.push(action, result);
    if (i === 15 || i === 25) {
      assert.deepEqual(rewriteWsInput(frame([result], true), ctx, prefix), { ok: false, reason: "screenshot batch due" });
      const replay = send(all);
      assert.equal(replay.report.replaced.length, i - 5);
      assert.equal(replay.report.featureAt, 3);
      assert.deepEqual(replay.input[0], first);
      assert.deepEqual(replay.input[3], sent[3]);
      assert.equal(replay.input.filter(m => m.role === "developer").length, 1);
      if (i === 25) {
        // Do not move the instruction or the first ten placeholders.
        const end = sent.findIndex(item => item.call_id === "s11");
        assert(end > 0);
        assert.deepEqual(replay.input.slice(0, end), sent.slice(0, end));
      }
      prefix = replay.prefix;
      sent = replay.input;
    } else {
      const delta = send([result], prefix);
      assert.equal(delta.report.featureAt, i === 1 ? 1 : undefined);
      prefix = delta.prefix;
      sent.push(action, ...delta.input);
      if ([14, 16, 26].includes(i)) assert.deepEqual(send(all).input, sent);
    }
  }
  assert.equal(prefix.retired, 20);
  const followup = { ...first, content: [{ type: "input_text", text: "Continue." }] };
  ctx.turnId = "next";
  appendFileSync(file, turn(ctx.turnId) + items(followup));
  const next = send([...all, followup]);
  const changed = sent.findIndex((item, i) => JSON.stringify(item) !== JSON.stringify(next.input[i]));
  assert.equal(next.input[changed].call_id, "s21");
  assert.equal(next.input[changed].type, "custom_tool_call_output");
});

test("a new batch cannot move a note anchored to an earlier short turn", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const old = [{ ...first, content: [{ type: "input_text", text: "Earlier." }] }, ...capture(0)];
  const { send, append, ctx } = fixture(tmp.path, turn("old") + items(...old));
  ctx.featureAfterTools = true;
  const base = send([...old, first]);
  assert.equal(base.report.featureAt, 3);
  const screens = Array.from({ length: 15 }, (_, i) => capture(i + 1)).flat();
  append(...screens);
  const replay = send([...old, first, ...screens]);
  assert.equal(replay.prefix.retired, 10);
  assert.deepEqual(replay.input.slice(0, base.input.length), base.input);
});

test("retired screenshots behind a compaction cannot move the next appended note on a full replay", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append, ctx, file } = fixture(tmp.path);
  ctx.featureAfterTools = true;
  append(...Array.from({ length: 15 }, (_, i) => capture(i + 1)).flat());
  const marker = { type: "compaction", id: "C1", encrypted_content: "opaque" };
  appendFileSync(file, line("compacted", { replacement_history: [first, marker] }));
  const resumed = [call("status", "text(1)"), output("status", "ok")];
  append(...resumed);
  const full = [first, marker, ...resumed];
  const [action, result] = capture(16);
  const base = send(full);
  assert.equal(base.prefix.retired, 10);
  assert.equal(base.report.featureAt, undefined);
  append(action, result);
  const delta = send([result], base.prefix);
  assert.equal(delta.report.featureAt, 1);
  const replay = send([...full, action, result]);
  assert.deepEqual(replay.input, [...base.input, action, ...delta.input]);
});

test("a single tool returning eighteen screenshots does not retire part of its own output", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append, ctx } = fixture(tmp.path);
  ctx.featureAfterTools = true;
  const { prefix } = send([first]);
  const screenshots = output("many", Array.from({ length: 18 }, () => image(red)));
  const action = call("many", "image(await tools.screenshot({}))");
  append(action, screenshots);
  const result = send([screenshots], prefix);
  assert.equal(result.prefix.retired, 0);
  assert.equal(result.report.labeled, 18);
  assert.deepEqual(send([first, action, screenshots]).input, [first, action, ...result.input]);
});

test("a pin postpones retirement without moving the note", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append, ctx } = fixture(tmp.path);
  ctx.featureAfterTools = true;
  writeSelection({ ...active, pinned: { "custom_tool_call_output:s1#0": { id: "IMG-001", at: now } } }, ctx.dir);
  const screens = Array.from({ length: 16 }, (_, i) => capture(i + 1)).flat();
  append(...screens);
  const before = send([first, ...screens.slice(0, -2)]), after = send([first, ...screens]);
  assert.deepEqual([before.prefix.retired, before.report.featureAt], [0, 3]);
  assert.deepEqual([after.prefix.retired, after.report.featureAt], [10, 3]);
  assert.deepEqual(after.input.slice(0, 4), before.input.slice(0, 4));
  assert.equal(after.report.replaced[0].id, "IMG-002");
});

test("a forwarded fetch keeps its original number, even after reconnecting with full history", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append } = fixture(tmp.path);
  const { prefix } = send([first]);
  append(call("a"), output("a"));
  const a = send([output("a")], prefix);
  const fetch = call("b", 'const r=await tools.mcp__codex_attachment_manager__cam_view_image({ids:["IMG-001"]});for(const p of r.content)if(p.type==="image")image(p);');
  append(fetch, output("b"));
  const b = send([output("b")], a.prefix);
  assert.match(b.input[0].output[0].text, /IMG-001/);
  assert.equal(b.input.length, 1);
  const replay = send([first, call("a"), output("a"), fetch, output("b")]);
  assert(!replay.text.includes("IMG-002"));
  assert.deepEqual(replay.input.at(-1), b.input[0]);
  assert.equal(replay.report.unknown, undefined);
  append(call("c"), output("c"));
  assert.match(send([output("c")], replay.prefix).input[0].output[0].text, /IMG-003/);
});

test("a code-mode recall leaves the old placeholder intact and replays the same labelled result", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const record = upload("m", "a", [["one.png", red]]);
  const { ctx, send, append } = fixture(tmp.path, turn("a") + record);
  const before = [JSON.parse(record).payload, first];
  const base = send(before);
  const fetch = call("b", 'const r=await tools.cam_view_image({ids:["IMG-001"]});for(const p of r.content)if(p.type==="image")image(p);');
  const reply = output("b");
  append(fetch, reply);
  const delta = send([reply], base.prefix);
  assert.match(delta.input[0].output[0].text, /IMG-001.*one\.png/);
  const full = [...before, fetch, reply];
  const expected = [...base.input, fetch, ...delta.input];
  assert.deepEqual(send(full).input, expected);
  const text = frame(full), json = JSON.parse(text);
  rewriteCodexInput({ json, text }, THREAD, ctx.sessionsDir, ctx.dir, ctx.turnId, null);
  assert.deepEqual(json.input, expected);
  for (const replacement of [image(blue), { ...image(red), image_url: image(red).image_url.replace("png", "jpeg") }]) {
    const input = [...before, fetch, output("b", [replacement])];
    assert.equal(rewriteWsInput(frame(input), ctx).ok, false);
    const text = frame(input), json = JSON.parse(text);
    rewriteCodexInput({ json, text }, THREAD, ctx.sessionsDir, ctx.dir, ctx.turnId, null);
    assert.deepEqual(json.input.at(-1), input.at(-1));
  }
});

test("the first image after compaction can be an unlabelled recall and still replay the exact WS prefix", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const marker = { type: "compaction", id: "C1", encrypted_content: "opaque" };
  const { ctx, send, append } = fixture(tmp.path, turn("a") + upload("m", "a", [["one.png", red]]) +
    line("compacted", { replacement_history: [marker] }));
  ctx.featureAfterTools = true;
  const base = send([marker, first]);
  assert.equal(base.report.featureAt, undefined);
  const fetch = call("b", 'const r=await tools.cam_view_image({ids:["IMG-001"]});for(const p of r.content)if(p.type==="image")image(p);');
  const reply = output("b");
  append(fetch, reply);
  const delta = send([reply], base.prefix);
  assert.equal(delta.report.featureAt, 1);
  assert.match(delta.input[0].output[0].text, /IMG-001.*one\.png/);
  assert.deepEqual(delta.input[0].output[1], image(red));
  const replay = send([marker, first, fetch, reply]);
  assert.deepEqual(replay.input, [...base.input, fetch, ...delta.input]);
});

test("full HTTP and WS snapshots never automatically omit a file-only image without local bytes", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const part = { type: "input_image", file_id: "file-only", detail: "original" };
  const prior = { ...first, id: "prior", content: [part, image(red)] };
  const { ctx, send } = fixture(tmp.path, turn("a") + items(prior));
  const input = [prior, first], text = frame(input), json = JSON.parse(text);
  const replay = send(input);
  assert.deepEqual(replay.report.replaced.map((r: Json) => r.id), ["IMG-002"]);
  assert.deepEqual(replay.input.find(i => i.id === prior.id)!.content.filter((p: Json) => p.type === "input_image"), [part]);
  rewriteCodexInput({ json, text }, THREAD, ctx.sessionsDir, ctx.dir, ctx.turnId, null);
  assert.deepEqual(json.input, replay.input);
  writeSelection({ ...active, auto: false, unchecked: { "prior#0": { id: "IMG-001", at: now } } }, ctx.dir);
  const manual = JSON.parse(text);
  rewriteCodexInput({ json: manual, text }, THREAD, ctx.sessionsDir, ctx.dir, ctx.turnId, null);
  assert(!JSON.stringify(manual.input).includes(part.file_id));
});

test("unmapped image shapes, missing image parts and conflicting fetch labels fail closed", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append, ctx } = fixture(tmp.path);
  const { prefix } = send([first]);
  append(call("a"), output("a"));
  for (const parts of [[], [{ type: "input_image", image_url: "https://example.invalid/image" }],
    [{ type: "input_text", text: "[Image IMG-005 fetched original | unrelated]" }, image(red)]]) {
    assert.equal(rewriteWsInput(frame([output("a", parts)], true), ctx, prefix).ok, false);
  }
});

test("rollout replacement and empty deltas cannot reuse a prior page or its image numbers", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append, ctx, file } = fixture(tmp.path);
  const { prefix } = send([first]);
  assert.equal(rewriteWsInput(frame([], true), ctx, prefix).ok, false);
  const content = readFileSync(file, "utf8");
  writeFileSync(file, content.replace("Draw a landscape", "New"));
  // Force a read after truncation, before appending. An old offset could point to the wrong label.
  assert.equal(rewriteWsInput(frame([output("a")], true), ctx, prefix).ok, false);
  append(call("a"), output("a"));
  assert.deepEqual(rewriteWsInput(frame([output("a")], true), ctx, prefix), { ok: false, reason: "history changed" });
});

test("explicitly disabled CAM keeps incoming originals on both transports, respecting manual exclusions", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const record = upload("m", "a", [["a.png", red]]);
  const { ctx, file, send } = fixture(tmp.path, turn("a") + record);
  const original = readFileSync(file, "utf8");
  writeFileSync(file, original.replace(turn("t"), turn("t") +
    line("turn_context", { turn_id: "t", disabled_plugin_ids: ["codex-attachment-manager@codex-attachment-manager"] })));
  const input = [JSON.parse(record).payload, first];
  const result = send(input);
  assert.deepEqual(result.report.replaced, []);
  assert(result.text.includes(image(red).image_url));
  for (const auto of [true, false]) {
    writeSelection({ ...active, auto, unchecked: auto ? {} : { "m#0": { id: "IMG-001", at: now } } }, ctx.dir);
    const text = frame(input), json = JSON.parse(text);
    rewriteCodexInput({ json, text }, THREAD, ctx.sessionsDir, ctx.dir, ctx.turnId, null);
    assert.equal(JSON.stringify(json).includes(image(red).image_url), auto);
  }
});

test("text-only continuations are byte-preserving, including escaped content", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
  const { send, append, ctx } = fixture(tmp.path);
  const { prefix } = send([first]);
  const result = output("a", "no \"img\"\n9007199254740993");
  append(call("a"), result);
  const text = "   " + frame([result], true) + "\n";
  const out = rewriteWsInput(text, ctx, prefix);
  assert(out.ok);
  assert.equal(out.text, text);
  append(call("b"), output("b"));
  assert.equal(send([output("b")], out.prefix).report.featureAt, 1);
});

test("manual tasks, background work and missing threads cannot receive rewritten frames", () => {
  for (const meta of [
    { source: "exec" }, { source: { subagent: { thread_spawn: {} } } }, { source: "cli", parent_thread_id: "p" },
    { source: "cli", forked_from_id: "f" }, { source: "cli", thread_source: "internal" },
  ]) {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-"));
    const { ctx } = fixture(tmp.path, "", meta);
    assert.equal(rewriteWsInput(frame([first]), ctx).ok, false);
    assert.equal(rewriteWsInput(frame([first]), { ...ctx, sessionsDir: join(tmp.path, "missing") }).ok, false);
  }
});
