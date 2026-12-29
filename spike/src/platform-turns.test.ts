// Exercise the proxy's actual readers. SDK-only coverage misses wire spellings
// and the client repair pass that runs after placeholders have been inserted.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";
import { png } from "./testkit.ts";

type Json = Record<string, any>;
const name = "cam_view_image";
const fn = { name, description: CORE_FETCH_REF_MARKER };
const chatTool = { type: "function", function: fn };
const responseTool = { type: "function", ...fn };
const red = png(4, 4, () => [130, 0, 0]).toString("base64");
const blue = png(4, 4, () => [0, 0, 130]).toString("base64");
const url = (data: string) => "data:image/png;base64," + data;
const chatImage = (data: string) => ({ type: "image_url", image_url: { url: url(data) } });
const text = (text: string) => ({ type: "text", text });
const user = (...content: Json[]) => ({ role: "user", content });
const answer = { role: "assistant", content: "ok" };

function sender(t: TestContext, path: string, tool: Json, platform = "opencode") {
  const dir = mkdtempSync(join(tmpdir(), "cam-turns-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (history: Json, session: string | null = "one") => {
    const request = { tools: [tool], ...history };
    const wire = Buffer.from(JSON.stringify(request));
    const out = rewritePlatformRequest(platform, path, wire, undefined, session, dir, "en");
    return { body: JSON.parse(out.body.toString()), report: out.report, session: out.session, unchanged: out.body === wire };
  };
}

for (const [format, path, tool, image] of [
  ["chat", "/chat/completions", chatTool, chatImage],
  ["messages", "/messages", fn, (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } })],
  ["responses", "/responses", responseTool, (data: string) => ({ type: "input_image", image_url: url(data) })],
  ["gemini", "/models/test:generateContent", { functionDeclarations: [fn] }, (data: string) => ({ inlineData: { mimeType: "image/png", data } })],
] as const) {
  test(format + " proxy keeps consecutive image-only uploads with their prompt and retires them only on the next turn", t => {
    const send = sender(t, path, tool);
    const field = format === "gemini" ? "contents" : format === "responses" ? "input" : "messages";
    const row = (...parts: Json[]) => format === "gemini" ? { role: "user", parts } : user(...parts);
    const prompt = (s: string) => format === "gemini" ? { text: s } : format === "responses" ? { type: "input_text", text: s } : text(s);
    const reply = format === "gemini" ? { role: "model", parts: [{ text: "ok" }] } : answer;
    const old = [row(prompt("start"), image(red)), reply];
    const uploads = [row(image(blue)), row(image(blue))];
    const question = row(prompt("compare"));
    for (const tail of [uploads, [...uploads, question], [question, ...uploads]]) {
      const rows = [...old, ...tail];
      const first = send({ [field]: rows });
      assert.equal(first.report.replaced.length, 1);
      assert.deepEqual(first.body[field].slice(-tail.length), tail);
      assert.deepEqual(send({ [field]: rows }).body, first.body);
      const later = send({ [field]: [...rows, reply, row(prompt("continue"))] });
      assert.equal(later.report.replaced.length, 3);
      assert.ok(later.report.replaced.every((r: Json) => r.kind === "upload"));
      assert.deepEqual(later.report.replaced[0], first.report.replaced[0]);
    }
  });
}

test("Responses handles string prompts and EasyInputMessage without rewriting original field shapes or stateful requests", t => {
  const send = sender(t, "/responses", responseTool);
  const first = { role: "user", content: "start" };
  const firstPart = user({ type: "input_text", text: "start" });
  const upload = { ...user({ type: "input_image", image_url: url(red) }), extra: "keep" };
  const last = { type: "message", role: "user", content: "next" };
  const input = [first, upload, answer, last];
  const out = send({ input }, null);
  assert.equal(out.report.replaced.length, 1);
  assert.deepEqual(out.body.input[0], first);
  assert.equal(out.body.input[1].role, "developer");
  assert.equal(out.body.input[2].extra, "keep");
  assert.equal("type" in out.body.input[2], false);
  assert.deepEqual(out.body.input.slice(-2), [answer, last]);
  assert.equal(send({ input: [firstPart, ...input.slice(1)] }, null).session, out.session);
  for (const extra of [{ previous_response_id: "r1" }, { conversation: "conv" }]) {
    assert.ok(send({ input, ...extra }).unchanged);
  }
});

test("Chat honors nested allowlists and rejects absent, conflicting or disabled fetch access", t => {
  const send = sender(t, "/chat/completions", chatTool);
  const messages = [user(text("start"), chatImage(red)), answer, user(text("next"))];
  const allowed = { mode: "auto", tools: [{ type: "function", function: { name } }] };
  const choice = { type: "allowed_tools", allowed_tools: allowed };
  assert.equal(send({ messages, tool_choice: choice }).report.replaced.length, 1);
  for (const tool_choice of [
    { ...choice, allowed_tools: { ...allowed, mode: "none" } },
    { ...choice, allowed_tools: { ...allowed, tools: [] } },
    { ...choice, allowed_tools: { ...allowed, tools: [{ type: "function", function: { name: "other" } }] } },
    { ...choice, mode: "auto", tools: allowed.tools },
  ]) assert.ok(send({ messages, tool_choice }).unchanged);
  assert.ok(send({ messages, tools: [chatTool, chatTool], tool_choice: choice }).unchanged);
});

test("Chat restores a current fetch after an earlier image-only upload becomes text", t => {
  const send = sender(t, "/chat/completions", chatTool);
  const messages = [user(chatImage(red)), user(text("first")), answer, user(text("next"))];
  const id = send({ messages }).report.replaced[0].id;
  const result = { role: "tool", content: [text("[Image " + id + " fetched original | image]"),
    text("[Image unchanged] An identical image is included elsewhere in this request.")] };
  const out = send({ messages: [...messages, result] });
  assert.equal(out.report.restoredFetches, 1);
  assert.deepEqual(out.body.messages.at(-1).content[1], chatImage(red));
});

test("Antigravity split uploads stay with their prompt without changing native reads or offloaded fetches", t => {
  const send = sender(t, "/v1internal:streamGenerateContent", { functionDeclarations: [fn, { name: "read_file" }] }, "antigravity");
  const image = (data: string) => ({ role: "user", parts: [{ inlineData: { mimeType: "image/png", data } }] });
  const ask = (text: string) => ({ role: "user", parts: [{ text }] });
  const model = (part: Json) => ({ role: "model", parts: [part] });
  const media = model({ functionResponse: { name: "read_file", response: { output: "audio" },
    parts: [{ inlineData: { mimeType: "audio/mpeg", data: "YQ==" } }] } });
  const history = [ask("first"), image(red), model({ functionCall: { name: "read_file", args: { path: "/test.mp3" } } }),
    media, model({ text: "done" }), image(blue)];
  // A standalone image cannot authorize retirement of native audio.
  const pending = send({ contents: history });
  assert.deepEqual(pending.body.contents[3], media);
  const rows = [...history, ask("recall")];
  const out = send({ contents: rows });
  assert.deepEqual(out.body.contents[5], history[5]);
  assert.equal(out.report.omittedMedia, 1);
  assert.equal(out.report.replaced.length, 1);
  const id = out.report.replaced[0].id;
  const output = "[Image " + id + " fetched original | image]\n[Resource offloaded to file:///fixture.png]";
  const fetch = model({ functionResponse: { name, response: { output } } });
  const active = [...rows, model({ functionCall: { name, args: { ids: [id] } } }), fetch];
  const restored = send({ contents: active });
  assert.equal(restored.report.restoredFetches, 1);
  assert.equal(restored.body.contents.at(-1).parts[0].functionResponse.parts[0].inlineData.data, red);
  assert.deepEqual(restored.body.contents[5], history[5]);
  const next = send({ contents: [...active, model({ text: "found" }), ask("next")] });
  assert.equal(next.report.restoredFetches, undefined);
  assert.equal(next.report.replaced.length, 2);
});
