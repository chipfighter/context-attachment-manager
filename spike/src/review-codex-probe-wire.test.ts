import assert from "node:assert/strict";
import { test } from "node:test";
import { outbound } from "./review-codex-probe-wire.ts";

const prompt = "Which draft did we approve?", image = "data:image/png;base64,c3ludGhldGlj";
const text = (text: string) => ({ type: "input_text", text });
function request() {
  const tools = [
    { type: "custom", name: "exec", description: "ALL_TOOLS" },
    { type: "function", name: "wait" },
    { type: "custom", name: "apply_patch" },
  ];
  const raw = [
    { type: "additional_tools", role: "developer", tools: [{ type: "namespace", name: "functions", tools }] },
    { type: "message", role: "developer", content: [
      text("<skills_instructions>fixture"), text("<permissions instructions>fixture"),
      text("<tools>\nDeferred tool namespaces:\n- mcp__codex_attachment_manager\n</tools>"),
    ] },
    { type: "message", role: "user", content: [text("<environment_context>fixture")] },
    { type: "message", role: "user", content: [text(prompt), text("Engine evidence")] },
    { type: "custom_tool_call", name: "exec", call_id: "call_1", input: "text(ALL_TOOLS)" },
    { type: "custom_tool_call_output", call_id: "call_1", output: [{ type: "input_image", image_url: image }] },
  ];
  return { input: raw, client_metadata: { path: "/home/fixture" } };
}

test("the conditional subscription path keeps actual user, CAM and Code Mode evidence only", () => {
  const q = request();
  const sent = outbound(q, [prompt], [image]).toString();
  assert(!/apply_patch|fixture|client_metadata/.test(sent));
  const { input } = JSON.parse(sent);
  assert.deepEqual(input.slice(-3), q.input.slice(-3));
  assert.deepEqual(input[0].tools[0].tools, q.input[0].tools![0].tools.slice(0, 2));
  assert.deepEqual(input[1].content, q.input[1].content!.slice(-1));
});

test("a mismatched trial, non-fixture media, personal instructions or untrusted tool aborts dispatch", () => {
  const q = request();
  assert.throws(() => outbound(q, ["Other question"], [image]));
  assert.throws(() => outbound(q, [prompt], []));
  assert.throws(() => outbound({ ...q, instructions: "Other instructions" }, [prompt], [image]));
  q.input[4].name = "apply_patch";
  assert.throws(() => outbound(q, [prompt], [image]));
  q.input[4].name = "exec";
  q.input[3].content!.push(text("/home/fixture/secret"));
  assert.throws(() => outbound(q, [prompt], [image]));
});
