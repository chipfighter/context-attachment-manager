// Send only the host's built-in Code Mode tools, the synthetic exchange
// (including CAM's actual production edits) and its own tool results.
import assert from "node:assert/strict";

type Json = Record<string, any>;
export const privateText = /# AGENTS\.md instructions|<skills_instructions>|<environment_context>|<permissions instructions>|\b[a-z]:[\\/]|(?:\/Users|\/home|\/mnt|\/tmp|\/private|\/var)\/|\.codex[\\/]|Bearer \S+|data:(?:image|audio)\/\w+;base64,/i;
const deferred = "<tools>\nDeferred tool namespaces:\n- mcp__codex_attachment_manager\n</tools>";

export function outbound(q: Json, prompts: string[], images: string[]) {
  assert(!q.instructions, "Unexpected top-level host instructions");
  let exec = 0, found = 0;
  function allowedTools(entries: Json[]): Json[] {
    const keep: Json[] = [];
    for (const tool of entries) {
      if (tool.name === "functions" && tool.type === "namespace") keep.push({ ...tool, tools: allowedTools(tool.tools) });
      if (tool.name === "wait" && tool.type === "function") keep.push(tool);
      if (tool.name === "exec" && tool.type === "custom") {
        assert(tool.description.includes("ALL_TOOLS") && !/^### /m.test(tool.description));
        exec++;
        keep.push(tool);
      }
    }
    return keep;
  }
  const tools = q.tools && allowedTools(q.tools);
  const input: Json[] = [];
  for (const item of q.input) {
    if (item.type === "additional_tools" && item.role === "developer") {
      input.push({ ...item, tools: allowedTools(item.tools) });
      continue;
    }
    if (item.type === "message") {
      if (item.role === "assistant") input.push(item);
      if (item.role === "developer") {
        // Drop permissions, local skill catalog and all personal instructions.
        const kinds = item.internal_chat_message_metadata_passthrough?.content_item_kinds;
        const content = item.content.filter((part: Json, i: number) => {
          if (part.text === deferred) { found++; return true; }
          return kinds?.[i] === "model.base_instructions" && part.text?.startsWith("You are Codex,");
        });
        if (content.length) input.push({ type: "message", role: "developer", content });
      }
      if (item.role === "user" && item.content.some((p: Json) => prompts.includes(p.text))) {
        input.push({ type: "message", role: "user", content: item.content });
      }
      continue;
    }
    assert(["reasoning", "custom_tool_call", "custom_tool_call_output", "function_call", "function_call_output"].includes(item.type));
    if (item.type.endsWith("_call")) assert(["exec", "wait"].includes(item.name));
    input.push(item);
  }
  assert(exec === 1 && found === 1, "Missing native Code Mode or CAM namespace");
  const users = input.filter(i => i.role === "user");
  assert.deepEqual(users.flatMap(i => i.content.filter((p: Json) => prompts.includes(p.text)).map((p: Json) => p.text)), prompts);
  const body = { model: q.model, input, tools, stream: true, store: q.store,
    reasoning: q.reasoning, tool_choice: q.tool_choice, include: q.include, parallel_tool_calls: q.parallel_tool_calls,
    prompt_cache_key: q.prompt_cache_key, service_tier: q.service_tier };
  return Buffer.from(JSON.stringify(body, (k, v) => {
    if (typeof v === "string") {
      if (k === "image_url") assert(images.includes(v), "Unexpected image");
      else assert(!privateText.test(v), "Non-fixture text");
    }
    return v;
  }));
}
