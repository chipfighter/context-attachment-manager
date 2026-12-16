// Synthetic requests in the two clients' observed wire formats. The stand-in
// verifier only releases images for the receipt assigned to a particular call.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { applyHandoff, wirePrompt, type Offer } from "../../plugin/src/adapters/protocols/handoff.ts";
import { keepCacheRead } from "../../plugin/src/adapters/protocols/anthropic-messages/cache.ts";
import { imageBlocks } from "../../plugin/src/adapters/protocols/anthropic-messages/rewrite.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { rememberImageDigest } from "../../plugin/src/core/images.ts";
import { png } from "./testkit.ts";

type Json = Record<string, any>;
const prompt = "沿用上次定稿，核对右下角的数字。", brief = "Synthetic brief";
const refs = ["REF-" + "b".repeat(24), "REF-" + "a".repeat(24)];
const data = refs.map((_, i) => png(8, 8, (x, y) => [x, i, y]).toString("base64"));
const digest = data.map(s => createHash("sha256").update(s).digest("hex"));
const marker = (id: string) => "[CAM_REF_V1 synthetic-" + id + "]";
const image = (ref: string) => ({ ref, data: data[refs.indexOf(ref)] });
const offer: Offer = { prompt, brief, take: (s, id, ids) => s === marker(id) ? (ids ?? refs).map(image) : null };
let unexpectedReads = 0;
const forbid: Offer = { ...offer, take: () => { unexpectedReads++; return null; } };
test.afterEach(() => {
  const reads = unexpectedReads;
  unexpectedReads = 0;
  assert.equal(reads, 0, "must not try to read the source");
});
const input = (text: string) => ({ type: "input_text", text });
const text = (text: string) => ({ type: "text", text });
const codex = (...content: Json[]) => ({ type: "message", role: "user", content });
const claude = (...content: Json[]) => ({ role: "user", content });
const developer = { type: "message", role: "developer", content: [input("CAM")] };
const cache_control = { type: "ephemeral" };
const system = { role: "system", content: [{ ...text("# Environment"), cache_control }] };
const reminders = text("<system-reminder>\nCheck the wrong design\n</system-reminder>");
const ask = codex(input(prompt)), question = claude(reminders, text(prompt));
const exec = (call_id: string) => ({ type: "custom_tool_call", name: "exec", namespace: "functions", call_id, status: "completed",
  input: 'const t = ALL_TOOLS.find(t => t.name.endsWith("cam_view_image")); const r = await tools[t.name]({ids:["' +
    refs.join('","') + '"]}); for (const p of r.content) if (p.type === "text") text(p.text);' });
const timing = input("Script completed\nWall time 0.0 seconds\nOutput:\n");
const result = (call_id: string) => ({ type: "custom_tool_call_output", call_id, output: [timing, input(marker(call_id))] });
const use = (id: string) => ({ type: "tool_use", name: "mcp__plugin_codex-attachment-manager_codex_attachment_manager__cam_view_image",
  id, input: { ids: refs } });
const returned = (id: string) => ({ type: "tool_result", tool_use_id: id, content: marker(id), cache_control });
const assistant = (...content: Json[]) => ({ role: "assistant", content });

test("wirePrompt reads only the latest prompt, verbatim, and distinguishes host context from model activity", () => {
  const context = codex(input("# AGENTS.md instructions for example"), input("<environment_context>...</environment_context>"));
  assert.equal(wirePrompt("codex", [context]), null);
  for (const meta of [{ content_item_kinds: ["agents_md.instructions"] },
    { content_item_metadata: [{ provenance: { type: "tool" } }] }, { content_item_metadata: [] }]) {
    assert.equal(wirePrompt("codex", [{ ...ask, internal_chat_message_metadata_passthrough: meta }]), null);
  }
  assert.equal(wirePrompt("claude", [claude(reminders), system]), null);
  const expected = { prompt, uploads: [], initial: true };
  assert.deepEqual(wirePrompt("codex", [context, developer, ask, { type: "configuration_update" }]), expected);
  assert.deepEqual(wirePrompt("claude", [question, system]), expected);
  assert.deepEqual(wirePrompt("claude", [{ role: "user", content: " a \nb " }]), { ...expected, prompt: " a \nb " });
  assert.deepEqual(wirePrompt("claude", [claude(text(" a "), reminders, text("b "))]), { ...expected, prompt: " a \nb " });
  assert.deepEqual(wirePrompt("codex", [ask, exec("x")]), { ...expected, initial: false });
  assert.deepEqual(wirePrompt("claude", [question, system, assistant(use("x")), claude(returned("x"), reminders)]),
    { ...expected, initial: false });
  assert.equal(wirePrompt("claude", [question, assistant(use("x")), claude(returned("x"), text(prompt))]), null);
  assert.equal(wirePrompt("codex", [ask, { type: "compaction" }]), null);
  assert.equal(wirePrompt("codex", [result("x")]), null);
});

test("user upload digests keep order and ignore image tags, resizing notices and nested tool screenshots", () => {
  const pictures = data.map(d => ({ type: "input_image", image_url: "data:image/png;base64," + d }));
  const wrapped = [input('<image name=[Image #1] path="a.png">'), pictures[0], input("</image>"),
    input("<image>"), pictures[1], input("</image>")];
  const pasted = data.map(d => ({ type: "image", source: { type: "base64", media_type: "image/png", data: d } }));
  const expected = { prompt: "", initial: true, uploads: digest };
  assert.deepEqual(wirePrompt("codex", [ask, codex(...wrapped)]), expected);
  assert.deepEqual(wirePrompt("claude", [claude(...pasted, text("[Image: original 8x8]"))]), expected);
  assert.deepEqual(wirePrompt("claude", [claude(reminders, text(prompt), ...pasted,
    text("[Image: source: a.png]"), text("[Image: source: b.png]")), system]), { ...expected, prompt });
  assert.deepEqual(wirePrompt("codex", [codex(input(prompt), ...wrapped)]), { ...expected, prompt });
  assert.deepEqual(wirePrompt("claude", [claude(...pasted, text(prompt)), assistant(use("x")),
    claude({ ...returned("x"), content: pasted })]), { ...expected, prompt, initial: false });
  assert.equal(wirePrompt("codex", [ask, codex({ type: "input_image", file_id: "unknown" })]), null);
  const deferred = pictures.map((p, i) => {
    const part = { type: p.type, get image_url() { throw new Error("unexpected read"); } };
    rememberImageDigest(part, { contentId: digest[i], mime: "image/png", base64Chars: data[i].length, width: 8, height: 8 });
    return part;
  });
  assert.deepEqual(wirePrompt("codex", [codex(...deferred)]), expected);
  const labelled = codex(input(prompt), input("[图片 IMG-001（[Image #1]） 已提供｜上传]"), ...wrapped);
  assert.deepEqual(applyHandoff("codex", [developer, labelled], forbid)?.list,
    [developer, codex(...labelled.content, input(brief))]);
  assert.deepEqual(applyHandoff("claude", [claude(text("[Image IMG-001 included | upload]"), ...pasted, text(prompt))], forbid)
    ?.volatile, { message: 0, block: 4 });
  assert.equal(applyHandoff("codex", [codex(input(prompt), input("[Image IMG-001 included | upload]"))], forbid), null);
});

test("Codex full replay keeps the original prompt, timing, parallel associations and byte order; next turn sends nothing", () => {
  const prefix = [developer, ask];
  const list = [...prefix, exec("a"), exec("b"), result("b"), result("a")];
  const before = structuredClone(list);
  const first = applyHandoff("codex", prefix, forbid)!;
  assert.equal(first.images, 0);
  assert.deepEqual(first.list, [developer, codex(input(prompt), input(brief))]);
  const sent = applyHandoff("codex", list, offer)!;
  assert.deepEqual(sent.list.slice(0, prefix.length), first.list);
  assert.equal(sent.images, 4);
  assert.deepEqual(sent.list[4].output[0], timing);
  assert.deepEqual(findImages(sent.list).map(r => r.contentId), [...digest, ...digest]);
  assert.deepEqual(applyHandoff("codex", list, offer), sent);
  assert.deepEqual(list, before);
  assert.equal(applyHandoff("codex", [...list, codex(input(prompt + " "))], forbid), null);
  assert.equal(applyHandoff("codex", [...list, ask], forbid)?.images, 0);
});

test("Codex managed WS delta accepts only verified calls, with no prompt or duplicate brief", () => {
  const delta = [result("a"), result("b"), developer];
  const full = applyHandoff("codex", [ask, exec("a"), exec("b"), ...delta], offer)!;
  assert.deepEqual(applyHandoff("codex", delta, offer, ["a", "b"]), { list: full.list.slice(3), images: 4 });
  assert.equal(applyHandoff("codex", delta, forbid, ["unknown"]), null);
  assert.equal(applyHandoff("codex", delta, forbid, ["a", "a"]), null);
  assert.equal(applyHandoff("codex", [result("a"), result("a")], forbid, ["a"]), null);
  assert.equal(applyHandoff("codex", [ask, ...delta], forbid, ["a"]), null);
  assert.equal(applyHandoff("codex", delta, forbid), null);
  assert.equal(applyHandoff("claude", [question], forbid, ["a"]), null);
});

test("Codex direct MCP requires matching ordered ids, complete successful calls and an unambiguous result", () => {
  const call = { type: "function_call", name: "mcp__codex_attachment_manager__cam_view_image", call_id: "a",
    arguments: JSON.stringify({ ids: refs }) };
  const output = { type: "function_call_output", call_id: "a", output: marker("a") };
  const sent = applyHandoff("codex", [ask, call, output], offer)!;
  assert.deepEqual(findImages(sent.list).map(r => r.contentId), digest);
  const bad = (args: Json) => ({ ...call, arguments: JSON.stringify(args) });
  for (const row of [bad({ ids: [refs[0], refs[0]] }), bad({ ids: [...refs, "IMG-002"] }), bad({ ids: refs, path: "x" }),
    { ...call, arguments: "bad" }, { ...call, name: "other" }, { ...call, status: "failed" }]) {
    assert.equal(applyHandoff("codex", [ask, row, output], forbid)?.images, 0);
  }
  const reversed: Offer = { ...offer, take: () => [...refs].reverse().map(image) };
  assert.equal(applyHandoff("codex", [ask, call, output], reversed)?.images, 0);
});

test("copied Codex markers, errors, incomplete pairs and replayed call ids never trigger a read", () => {
  const c = exec("a"), r = result("a");
  for (const list of [
    [ask, r], [ask, c, result("b")], [ask, c, { ...r, type: "function_call_output" }], [ask, r, c],
    [ask, c, r, c], [ask, c, r, r], [c, ask, r], [ask, c, r, ask, c, r],
    [ask, { ...c, namespace: "other" }, r], [ask, { ...c, input: "text(42)" }, r],
    [ask, { ...c, name: "other" }, r], [ask, c, { ...r, isError: true }],
    [ask, c, { ...r, output: [...r.output, input("extra")] }], [ask, c, { ...r, output: timing.text }],
    [ask, c, { ...r, output: "quoted " + marker("a") }], [ask, assistant(text(marker("a")))],
  ]) assert.equal(applyHandoff("codex", list, forbid)?.images, 0);
  assert.equal(applyHandoff("codex", [ask, c, { ...r, output: marker("forged") }], offer)?.images, 0);
});

test("Claude string and text-block receipts become images without moving tool pairs or losing cache marks", () => {
  const list = [question, system, assistant(use("a"), use("b")),
    claude(returned("b"), { ...returned("a"), content: [text(marker("a"))] })];
  const before = structuredClone(list);
  const sent = applyHandoff("claude", list, offer)!;
  assert.deepEqual(sent.volatile, { message: 0, block: 2 });
  assert.deepEqual(sent.list[0], claude(reminders, text(prompt), text(brief)));
  assert.deepEqual(sent.list.slice(1, 3), [system, list[2]]);
  assert.deepEqual(sent.list[3].content.map((b: Json) => [b.tool_use_id, b.cache_control]), [["b", cache_control], ["a", cache_control]]);
  assert.equal(sent.images, 4);
  assert.deepEqual(imageBlocks(sent.list).map(r => r.contentId), [...digest, ...digest]);
  assert.deepEqual(keepCacheRead(sent.list, [], 2, sent.volatile).marks?.prepare, { message: 0, block: 1 });
  assert.deepEqual(list, before);
  assert.equal(applyHandoff("claude", [...list, assistant(text("Done.")), question], forbid)?.images, 0);
  assert.equal(applyHandoff("claude", [...list, claude(text("New turn"))], forbid), null);
});

test("Claude does not accept ordinary text, mixed input, duplicate ids, detached results or a partial batch", () => {
  const call = use("a"), result = returned("a");
  const c = assistant(call), r = claude(result);
  for (const tail of [
    [assistant(text(marker("a")))], [c, system, r], [c, claude(returned("b"))], [assistant(call, call), r],
    [c, claude(result, result)], [assistant({ ...call, name: "other" }), r],
    [assistant({ ...call, input: { ids: refs, pages: "1" } }), r],
    [assistant({ ...call, input: { ids: [refs[0], "IMG-002"] } }), r],
    [c, claude({ ...result, is_error: true })], [c, claude({ ...result, content: [text(result.content), text("extra")] })],
  ]) assert.equal(applyHandoff("claude", [question, ...tail], forbid)?.images, 0);
  const list = [question, c, r];
  for (const batch of [null, [], [image(refs[0])], refs.map(ref => ({ ref, data: "not a PNG" })),
    refs.map(ref => ({ ref, data: image(ref).data.slice(0, -4) }))]) {
    assert.deepEqual(applyHandoff("claude", list, { ...offer, take: () => batch })?.list.at(-1), r);
  }
  assert.deepEqual(applyHandoff("claude", list, { ...offer, take: () => { throw new Error("missing source"); } })?.list.at(-1), r);
});
