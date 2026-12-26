// C1 fixture only. The caller supplies the host's independently checked scope,
// raw rollout rows and the complete Responses input. This grants no file access.
import { isUserThread } from "../../plugin/src/adapters/codex/binding.ts";
import { PLUGIN, PLUGIN_ID, SERVER_NAME } from "../../plugin/src/adapters/codex/install.ts";
import { THREAD_ID } from "../../plugin/src/core/selection.ts";

type Json = Record<string, any>;
type Scope = { thread: string; turn: string; work: string; plugin: string };
type Verdict = { ok: boolean; reason: string; callId?: string; itemId?: string };
const deny = (reason: string): Verdict => ({ ok: false, reason });
const present = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0;
const record = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);

function consistent(obj: Json, s: Scope) {
  return ["threadId", "thread_id", "sessionId", "session_id"].every(k => !(k in obj) || obj[k] === s.thread)
    && ["turnId", "turn_id"].every(k => !(k in obj) || obj[k] === s.turn)
    && ["pluginId", "plugin_id"].every(k => !(k in obj) || obj[k] === s.plugin)
    && ["forked_from_id", "forked_from_thread_id", "parent_thread_id", "subagent_kind", "parent_turn_id",
      "x-codex-parent-thread-id", "x-openai-subagent", "initiating_agent_path", "turn_trigger"].every(k => obj[k] == null)
    && (obj.root_turn_id == null || obj.root_turn_id === s.turn)
    && (!("cwd" in obj) || obj.cwd === s.work);
}

const successful = (i: Json) => (i.status == null || i.status === "completed") && !i.error && !i.isError && !i.is_error;
const exec = (i: Json) => i.type === "custom_tool_call" && i.name === "exec" &&
  (i.namespace == null || i.namespace === "functions");
const native = (i: Json) => i.type === "function_call" && (
  (i.name === "cam_listen" && (i.namespace == null || i.namespace === "mcp__" + SERVER_NAME)) ||
  (i.name === "mcp__" + SERVER_NAME + "__cam_listen" && i.namespace == null));

export function verifyCall(meta: Json, history: Json[], s: Scope): Verdict {
  const turn = meta?.["x-codex-turn-metadata"];
  if (!present(s.thread) || !THREAD_ID.test(s.thread) || !present(s.turn) || !present(s.work) ||
      s.plugin !== PLUGIN_ID) return deny("scope");
  if (!record(meta) || !record(turn) || meta.threadId !== s.thread || turn.thread_id !== s.thread ||
      meta.plugin_id !== s.plugin || !present(meta.callId) || /\s/.test(meta.callId) ||
      turn.turn_id !== s.turn || !present(meta.itemId) || !consistent(meta, s) || !consistent(turn, s) ||
      [meta.call_id, turn.call_id, turn.callId].some(id => id != null && id !== meta.callId) ||
      [meta.item_id, turn.item_id, turn.itemId].some(id => id != null && id !== meta.itemId))
    return deny("metadata");
  if (!Array.isArray(history)) return deny("history");
  const session = history[0]?.payload;
  if (history[0]?.type !== "session_meta" || !record(session) || session.id !== s.thread || session.cwd !== s.work ||
      session.history_base != null || session.agent_id != null || session.agent_path != null ||
      !isUserThread(session) || !consistent(session, s) ||
      (!["cli", "vscode", "appServer", "app_server", "desktop"].includes(session.source) && session.source?.custom !== "desktop"))
    return deny("session");

  let active = false, enabled = false, call: Json | undefined;
  for (const row of history.slice(1)) {
    if (!record(row) || !record(row.payload) || !present(row.type) || row.type === "session_meta") return deny("history");
    const p = row.payload;
    if (row.type === "event_msg") {
      if (p.type === "task_started") {
        if (active) return deny("turn");
        active = p.turn_id === s.turn;
        const a = p.turn_attribution;
        if (active && (!consistent(p, s) || (a != null && (!record(a) || !consistent(a, s))))) return deny("turn");
      }
      if (active && ["task_complete", "turn_aborted", "thread_rolled_back", "entered_review_mode"].includes(p.type))
        return deny("inactive");
    }
    if (row.type === "compacted" && active) return deny("compacted");
    if (row.type === "turn_context" && (active || p.turn_id === s.turn)) {
      if (!active || p.turn_id !== s.turn || !consistent(p, s) || !Array.isArray(p.disabled_plugin_ids) ||
          p.disabled_plugin_ids.some((id: unknown) => !present(id) || id.split("@")[0] === PLUGIN))
        return deny("context");
      enabled = true;
    }
    if (row.type !== "response_item") continue;
    if (p.id === meta.itemId) {
      if (call || !active || !enabled || !successful(p) || !present(p.call_id) || !consistent(p, s) ||
          (!exec(p) && !native(p))) return deny("item");
      const passthrough = p.internal_chat_message_metadata_passthrough;
      if (passthrough != null && (!record(passthrough) || !consistent(passthrough, s))) return deny("item-turn");
      // Code Mode gives MCP a nested callId. Only the rollout knows the outer call_id.
      if (native(p) && meta.callId !== p.call_id) return deny("native-call");
      call = p;
    }
  }
  if (!call) return deny("missing-item");
  // At preparation time this id cannot already have an output or another call.
  const callId = call.call_id;
  if (history.some(row => row.type === "response_item" && row.payload !== call &&
      (row.payload.call_id === callId || row.payload.call_id === meta.callId)))
    return deny("ambiguous-call");
  return { ok: true, reason: "verified", itemId: meta.itemId, callId };
}

// A yielded exec and a later wait have separate output positions. Support a
// single complete receipt. A model can print a successful shell result in
// the same exec. It is inert text, never evidence of a grant or of audio.
export function verifyOutput(input: Json[], callId: string, marker: string): boolean {
  if (!present(callId) || !present(marker) || !Array.isArray(input) || !input.every(record)) return false;
  const pair = input.filter(i => i.call_id === callId);
  if (pair.length !== 2 || !exec(pair[0]) || pair[1].type !== "custom_tool_call_output" ||
      !pair.every(successful)) return false;
  for (const item of pair) {
    if (item.role != null || (item.id != null && (!present(item.id) ||
        input.some(other => other !== item && other.id === item.id)))) return false;
  }
  const turns = pair.flatMap(i => [i.turn_id, i.internal_chat_message_metadata_passthrough?.turn_id])
    .filter(id => id != null);
  if (turns.some(id => !present(id) || id !== turns[0])) return false;
  for (let i = input.indexOf(pair[0]) + 1; input[i] !== pair[1]; i++) {
    if (input[i].type === "compaction" || input[i].role === "user") return false;
  }
  const output = pair[1].output;
  if (output !== marker) {
    if (!Array.isArray(output) || output.at(-1)?.type !== "input_text" || output.at(-1).text !== marker) return false;
    if (output.length !== 1 && !([2,3].includes(output.length) && output[0]?.type === "input_text" && present(output[0].text) &&
        /^Script completed(?:\r?\nWall time:? \d+(?:\.\d+)? seconds?\r?\nOutput:)?\s*$/.test(output[0].text))) return false;
    if (output.length === 3) {
      if (output[1]?.type !== "input_text" || !present(output[1].text) || output[1].text.length > 1024) return false;
      try {
        const info=JSON.parse(output[1].text);
        if (!record(info) || !present(info.chunk_id) || info.exit_code !== 0 || info.output !== "" ||
            info.session_id != null || info.error != null || output[1].text.includes("CAM-READY-")) return false;
      } catch { return false; }
    }
  }
  // Reject copies anywhere in this full request, including quoted/logged text.
  let seen = 0;
  function unique(value: unknown): boolean {
    if (typeof value === "string") return !value.includes(marker) || (value === marker && ++seen === 1);
    return value === null || typeof value !== "object" || Object.values(value).every(unique);
  }
  return unique(input) && seen === 1;
}
