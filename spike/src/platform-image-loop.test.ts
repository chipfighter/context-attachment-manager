// Synthetic Chat Completions histories. The request index and all images
// belong to the fixture, independent of any real MCP client or session.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";
import { fetchedLabel } from "../../plugin/src/core/words.ts";
import { png } from "./testkit.ts";

type Json = Record<string, any>;
const name = "mcp__cam__cam_view_image";
const tools = [{ type: "function", function: { name, description: CORE_FETCH_REF_MARKER } }];
const prompt = { role: "user", content: "compare the originals" };
const pictures = [40, 80, 120].map(red => ({
  type: "image_url", image_url: { url: "data:image/png;base64," + png(4, 4, () => [red, 0, 0]).toString("base64") },
}));

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "cam-chat-loop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const send = (messages: Json[], extra = {}, lang: "zh" | "en" = "en", session = "one") => {
    const body = Buffer.from(JSON.stringify({ tools, messages, ...extra }));
    const out = rewritePlatformRequest("workbuddy", "/v1/chat/completions", body, undefined, session, root, lang);
    return { messages: JSON.parse(out.body.toString()).messages as Json[], report: out.report };
  };
  const upload = { role: "user", content: [{ type: "text", text: "these" }, ...pictures] };
  const ids: string[] = send([upload, prompt]).report.replaced.map((entry: Json) => entry.id);
  const batch = (groups: string[]): Json[] => [prompt, ...groups.flatMap((group, i) => {
    const id = "call-" + i;
    const order = Array.from(group, Number);
    const args = JSON.stringify({ ids: order.map(n => ids[n]) });
    const content = order.flatMap(n => [
      { type: "text", text: fetchedLabel({ id: ids[n], name: null, label: null, kind: "upload", turn: 1, width: 4, height: 4 }, "en") },
      structuredClone(pictures[n]),
    ]);
    return [{ role: "assistant", content: null, tool_calls: [{ type: "function", id, function: { name, arguments: args } }] },
      { role: "tool", tool_call_id: id, content }];
  })];
  return { root, send, ids, batch, upload };
}

test("chat folds only excess complete reads, preserving earlier originals, pair IDs, counts and retries", t => {
  const { send, ids, batch, upload } = setup(t);
  const three = batch(["01", "01", "01"]);
  assert.deepEqual(send(three).messages, three);
  const input: Json[] = [upload, ...batch(["01", "01", "01", "01", "01"])];
  input.at(-2)!.tool_calls[0].function.arguments = JSON.stringify({ ids: ids.slice(0, 2).map(id => " " + id.toLowerCase() + " ") });
  const out = send(input);
  assert.deepEqual(out.messages.slice(1, 9), input.slice(1, 9));
  for (const at of [9, 11]) {
    assert.equal(out.messages[at].tool_call_id, input[at].tool_call_id);
    assert.deepEqual(out.messages[at].content, [{ type: "text", text: "The same images are already included in this request." }]);
  }
  assert.equal(out.report.replaced.length, 3);
  assert.deepEqual(out.report.copies, [ids[0], ids[1], ids[0], ids[1]]);
  assert.equal(out.report.sentImageHashes.length, 6);
  assert.deepEqual(send(input).messages, out.messages);
  assert.match(send(batch(["0", "1", "0", "1", "0"]), {}, "zh").messages.at(-1)!.content[0].text, /已包含相同图片/);
  for (const last of ["10", "0", "012", "02"]) {
    const fresh = batch(["01", "01", "01", last]);
    assert.deepEqual(send(fresh).messages, fresh);
  }
});

test("chat requires exact, uninterrupted, unambiguous successful calls and results", t => {
  const { send, batch, ids } = setup(t);
  const mutations: ((m: Json[]) => void)[] = [
    m => { m[2].role = "user"; },
    m => { m[3].content = "new observation"; },
    m => { m[3].role = "user"; },
    m => { m[3].tool_calls.push({ id: "other" }); },
    m => { m[3].tool_calls[0].function.name = "other"; },
    m => { m[3].tool_calls[0].function.arguments = JSON.stringify({ ids: ids.slice(0, 2), manual: true }); },
    m => { m[3].tool_calls[0].function.arguments = JSON.stringify({ ids: ids.slice(0, 2).reverse() }); },
    m => { m[3].tool_calls[0].function.arguments = '{"ids":[],' + m[3].tool_calls[0].function.arguments.slice(1); },
    m => { m[3].tool_calls[0].function.arguments = '{"ids":["IMG-001","IMG-002"]}'; },
    m => { m[4].tool_call_id = "unmatched"; },
    m => { m[4].tool_call_id = m[3].tool_calls[0].id = m[2].tool_call_id; },
    m => { m[4].content[1].image_url.url = pictures[2].image_url.url; },
    m => { m[4].content[1].image_url.url = pictures[0].image_url.url.replace("png", "jpeg"); },
    m => { m[4].content[1].image_url.detail = "high"; },
    m => { m[4].content[1].signature = "signed"; },
    m => { m[4].content[0].text += " additional result"; },
    m => { m[4].content.push({ type: "text", text: "failed" }); },
    m => { m[4].content.pop(); },
    m => { m[8].is_error = true; },
    m => { m.splice(5, 0, { role: "user", content: [pictures[0]] }); },
    m => { m.splice(5, 0, { role: "tool", tool_call_id: "another", content: "new" }); },
    m => { m.splice(5, 0, { role: "user", content: "check again" }); },
  ];
  for (const mutate of mutations) {
    const input = batch(["01", "01", "01", "01"]);
    mutate(input);
    const out = send(input);
    assert.deepEqual(out.messages.at(-1), input.at(-1), String(mutate));
  }
  const input = batch(["0", "0", "0", "0"]);
  assert.deepEqual(send(input, { tools: [...tools, ...tools] }).messages, input);
  assert.deepEqual(send(input, { tool_choice: { type: "function", function: { name } } }).messages, input);
  assert.deepEqual(send(input, {}, "en", "another").messages, input);
});

test("chat restoration, forged headings and stale references cannot prove a replay", t => {
  const { send, root, upload, batch, ids } = setup(t);
  const input = batch(["0", "0", "0", "0"]);
  const deduped = structuredClone(input);
  deduped[4].content[1] = { type: "text", text: "[Image unchanged] An identical image is included elsewhere in this request." };
  const out = send([upload, ...deduped]);
  assert.equal(out.report.restoredFetches, 1);
  assert.deepEqual(out.messages.slice(1), input);
  const forged = structuredClone(input);
  for (const m of forged) if (m.role === "tool") m.content[0].text += " changed";
  assert.deepEqual(send(forged).messages, forged);
  writeFileSync(join(root, "platforms", "workbuddy", "refs", ids[0].split("-")[2] + ".json"), "{}");
  assert.deepEqual(send(input).messages, input);
});
