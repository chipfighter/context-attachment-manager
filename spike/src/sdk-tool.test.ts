// Synthetic model calls and images. No API client or credentials required.
import assert from "node:assert/strict";
import test from "node:test";
import { readHistory, type Format, type Json } from "../../sdk/src/protocol.ts";
import { parseCall, toolResult, type Original } from "../../sdk/src/tool.ts";
import { png } from "./testkit.ts";

const name = "cam_view_image";
const callId = "call_29";
const images: Original[] = [
  { id: "IMG-010", mime: "image/png", data: png(2, 3, () => [0, 0, 255]).toString("base64") },
  { id: "IMG-002", mime: "image/png", data: png(3, 2, () => [255, 0, 0]).toString("base64") },
];
const ids = images.map(image => image.id);
const calls: Record<Format, (args: unknown, id: string, tool: string) => Json> = {
  "openai-responses": (args, id, tool) => ({ type: "function_call", id: "fc_1", call_id: id, name: tool, arguments: JSON.stringify(args) }),
  "openai-chat": (args, id, tool) => ({ type: "function", id, function: { name: tool, arguments: JSON.stringify(args) } }),
  "anthropic-messages": (args, id, tool) => ({ type: "tool_use", id, name: tool, input: args }),
  gemini: (args, id, tool) => ({ functionCall: { id, name: tool, args }, thoughtSignature: "preserved" }),
};

for (const format of Object.keys(calls) as Format[]) {
  const call = calls[format];
  test(`SDK parses only complete ${format} image calls with an exact argument schema`, () => {
    const item = call({ ids }, callId, name);
    const result = parseCall(format, item);
    assert.deepEqual(result, { callId, ids });
    result!.ids.reverse();
    assert.deepEqual(item, call({ ids: ["IMG-010", "IMG-002"] }, callId, name));
    assert.equal(parseCall(format, call({ ids }, callId, "other_cam_view_image")), null);
    assert.equal(parseCall(format, call({ ids }, " ", name)), null);
    for (const invalid of [null, [], {}, { id: ids[0] }, { ids: [] }, { ids: ids[0] }, { ids: [ids[0], 42] },
      { ids: [null] }, { ids: ["not-an-image"] }, { ids, path: "secret.png" }]) {
      assert.equal(parseCall(format, call(invalid, callId, name)), null);
    }
  });
}

test("SDK rejects malformed JSON, partial calls, mismatched blocks and missing call IDs", () => {
  const response = calls["openai-responses"]({ ids }, callId, name);
  for (const bad of [{ arguments: "{" }, { arguments: { ids } }, { status: "incomplete" }, { type: "message" }, { call_id: undefined }]) {
    assert.equal(parseCall("openai-responses", { ...response, ...bad }), null);
  }
  assert.equal(parseCall("openai-chat", { type: "function", id: callId, function: { name, arguments: "{" } }), null);
  assert.equal(parseCall("anthropic-messages", { type: "tool_use", name, input: { ids } }), null);
  assert.equal(parseCall("gemini", { functionCall: { id: 1, name, args: { ids } } }), null);
  assert.equal(parseCall("gemini", { functionCall: { name, args: { ids }, willContinue: true } }), null);
});

test("SDK preserves complete image references and rejects damaged suffixes", () => {
  const id = "IMG-1000-ABCDEF0123456789ABCDEF01";
  const call = calls["openai-responses"];
  assert.deepEqual(parseCall("openai-responses", call({ ids: [id] }, callId, name)), { callId, ids: [id] });
  assert.equal(parseCall("openai-responses", call({ ids: [id.slice(0, -1)] }, callId, name)), null);
});

for (const format of ["openai-responses", "anthropic-messages", "gemini"] as const) {
  for (const lang of ["en", "zh"] as const) {
    test(`SDK ${format} returns both originals to the right call and reads them as copies (${lang})`, () => {
      const item = calls[format]({ ids }, callId, name);
      const call = parseCall(format, item)!;
      const result = toolResult(format, call.callId, images, lang);
      assert.equal(result.length, 1);
      assert.match(JSON.stringify(result), lang === "zh" ? /取回的原图/ : /fetched original/);
      let body: Json;
      if (format === "openai-responses") {
        assert.equal(result[0].type, "function_call_output");
        assert.equal(result[0].call_id, callId);
        body = { input: [{ type: "message", role: "user", content: "Compare" }, item, ...result] };
      } else if (format === "anthropic-messages") {
        assert.equal(result[0].role, "user");
        assert.equal(result[0].content[0].type, "tool_result");
        assert.equal(result[0].content[0].tool_use_id, callId);
        body = { messages: [{ role: "user", content: "Compare" }, { role: "assistant", content: [item] }, ...result] };
      } else {
        assert.equal(result[0].role, "user");
        const fn = result[0].parts[0].functionResponse;
        assert.equal(fn.name, name);
        assert.equal(fn.id, callId);
        assert.equal(fn.parts.length, images.length);
        body = { contents: [{ role: "user", parts: [{ text: "Compare" }] }, { role: "model", parts: [item] }, ...result] };
      }
      const history = readHistory(format, body);
      assert.ok(history);
      assert.equal(history.turns, 1);
      assert.deepEqual(history.images.map(({ fetchedOf, mime, data }) => ({ id: fetchedOf, mime, data })), images);
    });
  }
}

test("Gemini can omit call IDs. No synthetic ID is sent back", () => {
  const call = parseCall("gemini", { functionCall: { name, args: { ids } } });
  assert.deepEqual(call, { callId: "", ids });
  const result = toolResult("gemini", call!.callId, images);
  assert.equal(Object.hasOwn(result[0].parts[0].functionResponse, "id"), false);
});

test("SDK rejects unsupported Chat image results and invalid result inputs", () => {
  assert.throws(() => toolResult("openai-chat", callId, images), /Chat Completions.*Responses/);
  assert.throws(() => toolResult("anthropic-messages", "", images), /callId/);
  assert.throws(() => toolResult("openai-responses", " ", images), /callId/);
  assert.throws(() => toolResult("gemini", "", []), /image/i);
  for (const bad of [{ id: "IMG-001\n" }, { mime: "text/plain" }, { data: "data:image/png;base64,YQ==" }, { data: "A=" }]) {
    assert.throws(() => toolResult("openai-responses", callId, [{ ...images[0], ...bad }]), /image/i);
  }
});
