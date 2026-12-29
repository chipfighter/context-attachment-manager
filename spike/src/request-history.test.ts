// Exercise the same ingress, planner and send checks with small byte budgets.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { rewriteClaudeBody } from "../../plugin/src/adapters/claude/engine.ts";
import { formatOf, rewriteAntigravityStream, rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { antigravityRequestReader } from "../../plugin/src/adapters/protocols/gemini/request-reader.ts";
import { BodyTooLarge, readManagedBody } from "../../plugin/src/core/engine/request-body.ts";
import { claudeSelectionDirOf } from "../../plugin/src/core/paths.ts";
import { CORE_FETCH_REF_MARKER, openRequestIndex, platformDirOf, verifiedRequestImage } from "../../plugin/src/core/request-index.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { checkedAttempts, requestHistory } from "../../plugin/src/request-history.ts";
import { image, pngA, text, transcript } from "./claude-fixtures.ts";

const data = Buffer.concat([Buffer.from(pngA, "base64"), Buffer.alloc(54_000, 7)]).toString("base64");
const url = "data:image/png;base64," + data;
const fetch = { name: "cam_view_image", description: CORE_FETCH_REF_MARKER };
const tail = "next".repeat(600);
const gemini = { request: { tools: [{ functionDeclarations: [fetch] }], contents: [
  { role: "user", parts: [{ text: "look" }, { inlineData: { mimeType: "image/png", data } }] },
  { role: "model", parts: [{ text: "done" }] }, { role: "user", parts: [{ text: tail }] },
] } };
const fixtures = [
  ["/v1/chat/completions", { tools: [{ type: "function", function: fetch }], messages: [
    { role: "user", content: [text("look"), { type: "image_url", image_url: { url } }] },
    { role: "assistant", content: "done" }, { role: "user", content: tail },
  ] }],
  ["/v1/responses", { tools: [{ type: "function", ...fetch }], input: [
    { type: "message", role: "user", content: [{ type: "input_text", text: "look" }, { type: "input_image", image_url: url }] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: tail }] },
  ] }],
  ["/v1/messages", { tools: [fetch], messages: [
    { role: "user", content: [text("look"), image(data)] },
    { role: "assistant", content: "done" }, { role: "user", content: tail },
  ] }],
  ["/v1/test:generateContent", gemini],
] as const;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
function fixture(t: TestContext) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-history-"));
  const before = process.env.CAM_MAX_BODY_MIB;
  delete process.env.CAM_MAX_BODY_MIB;
  t.after(() => {
    if (before === undefined) delete process.env.CAM_MAX_BODY_MIB;
    else process.env.CAM_MAX_BODY_MIB = before;
    temp.remove();
  });
  return temp.path;
}

for (const [path, json] of fixtures) test("only verified automatic omissions can fund " + path, async t => {
  const root = fixture(t);
  const platform = "test", named = null;
  const source = { platform, named, format: formatOf(path)! };
  const raw = encode(json), limit = raw.length - 100;
  const read = (wire: Buffer, encoding = "identity") => {
    const history = requestHistory(limit, root, source)!;
    const stream = Readable.from([wire.subarray(0, limit - 3), wire.subarray(limit - 3)]);
    return readManagedBody(stream, encoding, limit, () => {}, undefined, history).then(input => {
      assert.ok(!input.streamed && input.parsed && input.historyRequired);
      const proof = history.check(input.parsed, input.historyRequired);
      const out = rewritePlatformRequest(platform, path, input.original, encoding, named, root, "en", input.parsed, true, null, proof.known);
      proof.verify(out.raw, out.report);
      return { proof, out };
    });
  };
  await assert.rejects(read(raw), BodyTooLarge);
  const initial = rewritePlatformRequest(platform, path, raw, undefined, named, root, "en");
  assert.ok(initial.session && initial.report.replaced?.length === 1);
  const { proof, out } = await read(gzipSync(raw), "gzip");
  assert.ok(out.raw && out.raw.equals(initial.body));
  assert.ok((await read(raw)).out.raw?.equals(initial.body));
  assert.throws(() => proof.verify(raw, out.report), BodyTooLarge);
  assert.throws(() => proof.verify(out.raw, { ...out.report, auto: false }), BodyTooLarge);
  assert.throws(() => proof.verify(out.raw, { ...out.report, replaced: [] }), BodyTooLarge);
  await assert.rejects(read(Buffer.from(raw.toString().replace("look", "else"))), BodyTooLarge);
  await assert.rejects(read(Buffer.from(raw.toString().replace(fetch.name, "no_fetch_tool"))), BodyTooLarge);
  await assert.rejects(read(Buffer.from(raw.toString().replace('{"', '{"x":1,"x":2,"'))), BodyTooLarge);
  await assert.rejects(read(gzipSync(raw).subarray(0, -1), "gzip"), BodyTooLarge);
  await assert.rejects(read(Buffer.concat([raw, Buffer.alloc(Math.ceil(limit / 8), 32)])), BodyTooLarge);
  const [contentId] = openRequestIndex(platform, initial.session, root).images.keys();
  writeFileSync(join(platformDirOf(root, platform), "images", contentId), "a".repeat(data.length));
  assert.throws(() => proof.verify(out.raw, out.report), BodyTooLarge);
  await assert.rejects(read(raw), BodyTooLarge);
  process.env.CAM_MAX_BODY_MIB = "128";
  assert.equal(requestHistory(128 * 1024 ** 2, root, source), undefined);
});

test("new uploads stay inline and enter only the latest index after approval", async t => {
  const root = fixture(t), named = "one", platform = "test";
  const [path, first] = fixtures[2];
  const initial = rewritePlatformRequest(platform, path, encode(first), undefined, named, root, "en");
  const index = () => openRequestIndex(platform, initial.session!, root);
  const fresh = Buffer.alloc(5000, 55).toString("base64");
  const raw = encode({ ...first, messages: [...first.messages.slice(0, 2), { role: "user", content: [text(tail), image(fresh)] }] });
  const limit = raw.length - 100;
  const history = requestHistory(limit, root, { platform, format: formatOf(path)!, named })!;
  const input = await readManagedBody(Readable.from([raw]), undefined, limit, () => {}, undefined, history);
  assert.ok(!input.streamed && input.parsed && input.historyRequired);
  const proof = history.check(input.parsed, input.historyRequired);
  const out = rewritePlatformRequest(platform, path, raw, undefined, named, root, "en", input.parsed, true, null, proof.known);
  assert.ok(out.raw && out.raw.includes(fresh) && !out.raw.includes(data));
  assert.throws(() => proof.verify(encode(image(data)), out.report, () => true), BodyTooLarge);
  proof.verify(out.raw, out.report, () => false);
  assert.equal(index().images.size, 1);
  history.check(input.parsed, input.historyRequired).verify(out.raw, out.report, () => { throw Error("writer busy"); });
  assert.equal(index().images.size, 1);
  const approved = history.check(input.parsed, input.historyRequired);
  const concurrent = encode({ ...first, messages: [{ role: "user", content: [text("other"), image(pngA)] }] });
  rewritePlatformRequest(platform, path, concurrent, undefined, named, root, "en");
  assert.equal(index().images.size, 2);
  approved.verify(out.raw, out.report, () => true);
  assert.equal(index().images.size, 3);
  const last = [...index().images.keys()].at(-1)!;
  assert.ok(verifiedRequestImage(index(), last, fresh.length, root)?.startsWith("IMG-003-"));
  const seen = [...index().images.values()][0];
  writeFileSync(join(platformDirOf(root, platform), "refs", seen.ref + ".json"), JSON.stringify({ session: "another" }));
  assert.throws(() => proof.verify(out.raw, out.report), BodyTooLarge);
});

test("a current copy does not cancel or multiply credit for the same bytes in an old upload", async t => {
  const root = fixture(t), named = "one", platform = "test";
  const [path, first] = fixtures[2];
  const initial = rewritePlatformRequest(platform, path, encode(first), undefined, named, root, "en");
  const [seen] = openRequestIndex(platform, initial.session!, root).images.values();
  const label = text(`[Image ${seen.id}-${seen.ref} fetched original | PNG]`);
  const messages = [...first.messages, { role: "assistant", content: [{ type: "tool_use", name: fetch.name, id: "fetch", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "fetch", content: [label, image(data)] }] }];
  const raw = encode({ ...first, messages });
  const limit = raw.length - 100;
  const history = requestHistory(limit, root, { platform, format: formatOf(path)!, named })!;
  const input = await readManagedBody(Readable.from([raw]), undefined, limit, () => {}, undefined, history);
  assert.ok(!input.streamed && input.parsed && input.historyRequired);
  const proof = history.check(input.parsed, input.historyRequired);
  const out = rewritePlatformRequest(platform, path, raw, undefined, named, root, "en", input.parsed, true, null, proof.known);
  proof.verify(out.raw, out.report);
  assert.equal(out.report.replaced.length, 1);
  assert.equal(out.raw!.toString().split(data).length, 2);
  const twice = { ...out.report, replaced: [...out.report.replaced, ...out.report.replaced] };
  assert.throws(() => proof.verify(out.raw, twice), BodyTooLarge);
  const excess = history.check(input.parsed, data.length + 1);
  assert.throws(() => excess.verify(out.raw, out.report), BodyTooLarge);
});

test("the fifteenth screenshot can cross the limit and becomes available on the next replay", async t => {
  const root = fixture(t), named = "one", platform = "test";
  const [path, first] = fixtures[0];
  const screenshots = Array.from({ length: 15 }, (_, i) => Buffer.alloc(4200, i + 1).toString("base64"));
  const request = (n: number) => encode({ tools: first.tools, messages: [{ role: "user", content: "inspect" },
    ...screenshots.slice(0, n).flatMap((value, i) => [
      { role: "assistant", tool_calls: [{ type: "function", id: "c" + i, function: { name: "screenshot", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c" + i, content: [{ type: "image_url", image_url: { url: "data:image/png;base64," + value } }] },
    ])] });
  const initial = rewritePlatformRequest(platform, path, request(14), undefined, named, root, "en");
  const index = () => openRequestIndex(platform, initial.session!, root);
  assert.equal(index().images.size, 14);
  const raw = request(15), limit = raw.length - 100;
  const history = requestHistory(limit, root, { platform, format: "openai-chat", named })!;
  const input = await readManagedBody(Readable.from([raw]), undefined, limit, () => {}, undefined, history);
  assert.ok(!input.streamed && input.parsed && input.historyRequired);
  const proof = history.check(input.parsed, input.historyRequired);
  const out = rewritePlatformRequest(platform, path, raw, undefined, named, root, "en", input.parsed, true, null, proof.known);
  assert.equal(index().images.size, 14);
  assert.equal(out.report.replaced.length, 10);
  proof.verify(out.raw, out.report, () => true);
  assert.equal(index().images.size, 15);
  assert.ok(out.raw?.includes(screenshots[14]));
  const latest = [...index().images.keys()].at(-1)!;
  assert.ok(verifiedRequestImage(index(), latest, screenshots[14].length, root)?.startsWith("IMG-015-"));
  const replay = history.check(input.parsed, input.historyRequired);
  assert.equal(replay.known.get(latest), verifiedRequestImage(index(), latest, screenshots[14].length, root));
});

test("partial fields, metadata, explicit limits and ordinary corrupt input receive no extra space", async t => {
  const root = fixture(t), named = "one", platform = "test";
  const [path, first] = fixtures[2];
  const source = { platform, format: formatOf(path)!, named };
  rewritePlatformRequest(platform, path, encode(first), undefined, named, root, "en");
  const raw = encode(first), limit = raw.indexOf(data) + data.length - 1;
  const history = requestHistory(limit, root, source)!;
  assert.equal(history.limit, Math.floor(limit / 8));
  assert.equal(requestHistory(256 * 1024 ** 2, root, source)!.limit, 16 * 1024 ** 2);
  await assert.rejects(readManagedBody(Readable.from([raw]), undefined, limit, () => {}, undefined, history), BodyTooLarge);
  const metadata = encode({ tools: first.tools, meta: { data }, messages: [{ role: "user", content: tail }] });
  const input = await readManagedBody(Readable.from([metadata]), undefined, metadata.length - 1, () => {}, undefined, history);
  assert.ok(!input.streamed && input.parsed && input.historyRequired);
  assert.throws(() => history.check(input.parsed!, 1), BodyTooLarge);
  const corrupt = Buffer.from("corrupt");
  const ordinary = await readManagedBody(Readable.from([corrupt]), "gzip", limit, () => {}, undefined, history);
  assert.ok(!ordinary.streamed && ordinary.original.equals(corrupt) && !ordinary.parsed);
  for (const setting of ["128", "256", "bad"]) {
    process.env.CAM_MAX_BODY_MIB = setting;
    await assert.rejects(readManagedBody(Readable.from([raw]), undefined, raw.length - 1, () => {}, undefined,
      requestHistory(limit, root, source)), BodyTooLarge);
  }
});

test("App streaming uses completed payloads and the same first-prompt reference", t => {
  const root = fixture(t);
  const initial = rewritePlatformRequest("antigravity", "/x:generateContent", encode(gemini), undefined, null, root, "en");
  const fresh = Buffer.alloc(54_000, 55).toString("base64");
  const next = structuredClone(gemini);
  next.request.contents.at(-1)!.parts.push({ inlineData: { mimeType: "image/png", data: fresh } });
  const raw = encode(next), limit = raw.length - 100;
  const reader = antigravityRequestReader();
  const history = requestHistory(limit, root, { platform: "antigravity", named: null, format: "gemini", payloads: () => reader.payloads })!;
  reader.write(raw.subarray(0, limit));
  assert.equal(history.available(Buffer.alloc(0)), data.length);
  reader.write(raw.subarray(limit));
  const parsed = reader.finish();
  const proof = history.check(parsed, 100);
  const out = rewriteAntigravityStream(reader, parsed, null, root, "en", limit, null, proof.known);
  proof.verify(out.raw, out.report, () => true);
  reader.payloads.clear();
  assert.ok(out.raw.includes(fresh) && !out.raw.includes(data));
  const index = openRequestIndex("antigravity", initial.session!, root);
  assert.equal(index.images.size, 2);
  assert.ok(verifiedRequestImage(index, [...index.images.keys()][1], fresh.length, root)?.startsWith("IMG-002-"));
});

test("Claude checks its native tool and keeps edited signature retries only", async t => {
  const root = fixture(t), dir = claudeSelectionDirOf(root);
  const session = "21111111-2222-4333-8444-555555555556";
  const project = join(root, "projects", "test");
  mkdirSync(project, { recursive: true });
  const tr = transcript();
  const key = tr.prompt([text("look"), image(data), image(pngA)]) + "#0";
  tr.assistant({ type: "thinking", thinking: "ok", signature: "signed" });
  tr.assistant(text("done"));
  tr.prompt(tail);
  writeFileSync(join(project, session + ".jsonl"), tr.records.map(row => JSON.stringify(row)).join("\n") + "\n");
  writeSelection({ threadId: session, auto: true, unchecked: {} }, dir);
  const tools = [{ name: "mcp__plugin_codex-attachment-manager_codex_attachment_manager__cam_view_image",
    input_schema: { type: "object", required: ["ids"], properties: { ids: { type: "array", items: { type: "string" } } } } }];
  const raw = encode({ tools, messages: tr.records.map(row => row.message) });
  const limit = raw.length - 100;
  const history = requestHistory(limit, root, { claude: session, home: root })!;
  const input = await readManagedBody(Readable.from([raw]), undefined, limit, () => {}, undefined, history);
  assert.ok(!input.streamed && input.parsed && input.historyRequired);
  const denied = { ...input.parsed.json, tools: [] };
  assert.throws(() => history.check({ json: denied, text: JSON.stringify(denied) }, 100), BodyTooLarge);
  const proof = history.check(input.parsed, input.historyRequired);
  const out = rewriteClaudeBody(raw, undefined, session, dir, root, {}, { strict: false, edited: true, sent: new Map() },
    [], "en", undefined, input.parsed, true);
  assert.equal(out.report.replaced.length, 2);
  const safe = checkedAttempts(out.attempts, proof);
  assert.ok(safe.length > 1 && safe.length < out.attempts.length);
  for (const attempt of safe) {
    assert.equal(attempt.materialized(), false);
    assert.ok(attempt.materialize(true).raw!.length <= limit);
  }
  const marked = { [key]: { at: "2026-01-01T00:00:00Z", id: "IMG-001" } };
  for (const auto of [false, true]) {
    writeSelection({ threadId: session, auto, unchecked: auto ? {} : marked, pinned: auto ? marked : {} }, dir);
    const selected = rewriteClaudeBody(raw, undefined, session, dir, root, {}, null, [], "en", undefined, input.parsed, true);
    assert.throws(() => checkedAttempts(selected.attempts, proof)[0].materialize(true), BodyTooLarge);
  }
  writeFileSync(join(project, session + ".jsonl"), "");
  assert.throws(() => safe[0].materialize(true), BodyTooLarge);
});
