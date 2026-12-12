// Offline replay: node spike/src/media-batch-replay.ts <synthetic PNG directory>
// Compare the real auto-selection engines with a spike-only guard for unseen tool results.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IndexedImage } from "../../plugin/src/adapters/codex/thread-index.ts";
import { image, text, transcript } from "./claude-fixtures.ts";

type Json = Record<string, any>;
type Platform = "codex" | "claude" | "antigravity";
const folder = process.argv[2];
assert.ok(folder, "Pass the directory containing f01.png … f16.png, wave.png and spectrum.png");
const names = [...Array.from({ length: 16 }, (_, i) => `f${String(i + 1).padStart(2, "0")}.png`), "wave.png", "spectrum.png"];
const batch = names.map((name) => readFileSync(join(folder, name), "base64"));
const bytes = (body: Json) => Buffer.from(JSON.stringify(body));
const lines = (records: Json[]) => records.map((record) => JSON.stringify(record)).join("\n") + "\n";
const root = mkdtempSync(join(tmpdir(), "cam-media-replay-"));
// Set before importing the engines, including the MCP log, selection and pixel cache paths.
Object.assign(process.env, { CAM_DATA_DIR: root, CAM_LANG: "en", CODEX_HOME: root, CLAUDE_CONFIG_DIR: root });

async function replay(platform: Platform, guard: boolean) {
  const { rewriteBody } = await import("../../plugin/src/adapters/codex/engine.ts");
  const { loadThreadIndex } = await import("../../plugin/src/adapters/codex/thread-index.ts");
  const { rewriteClaudeBody } = await import("../../plugin/src/adapters/claude/engine.ts");
  const { loadClaudeIndex } = await import("../../plugin/src/adapters/claude/claude-index.ts");
  const { rewritePlatformRequest } = await import("../../plugin/src/adapters/protocols/any.ts");
  const { selectionDirOf, claudeSelectionDirOf } = await import("../../plugin/src/core/paths.ts");
  const { writeSelection } = await import("../../plugin/src/core/selection.ts");
  const { callTool } = await import("../../plugin/src/mcp-codex.ts");
  const { callClaudeTool } = await import("../../plugin/src/mcp-claude.ts");
  const { callPlatformTool, platformToolsFor } = await import("../../plugin/src/mcp-core.ts");
  const threadId = randomUUID();
  const home = join(root, threadId);
  const sessions = join(home, "sessions");
  const project = join(home, "projects", "fixture");
  const date = join(sessions, "2026", "12", "01");
  mkdirSync(project, { recursive: true });
  mkdirSync(date, { recursive: true });
  const records: Json[] = [{ type: "session_meta", payload: { id: threadId } }];
  const input: Json[] = [], contents: Json[] = [];
  const claude = transcript();
  let turn = 0;
  function append(item: Json) {
    input.push(item);
    records.push({ type: "response_item", payload: item });
  }
  function say(role: "user" | "assistant", value: string) {
    if (role === "user") {
      records.push({ type: "event_msg", payload: { type: "task_started", turn_id: String(++turn) } });
      claude.prompt([text(value)]);
    } else claude.assistant(text(value));
    append({ type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text: value }] });
    contents.push({ role: role === "user" ? role : "model", parts: [{ text: value }] });
  }
  function tool(name: string, args: Json, parts: Json[]) {
    const id = "call_" + input.length;
    append({ type: "function_call", name, call_id: id, arguments: JSON.stringify(args) });
    append({ type: "function_call_output", call_id: id, output: parts.map((p) => p.type === "text"
      ? { type: "input_text", text: p.text } : { type: "input_image", image_url: "data:image/png;base64," + p.data }) });
    claude.assistant({ type: "tool_use", id, name, input: args });
    claude.toolResult(id, parts.map((p) => p.type === "text" ? text(p.text) : image(p.data)));
    const output = parts.filter((p) => p.type === "text").map((p) => p.text).join("\n");
    const images = parts.filter((p) => p.type === "image").map(({ data }) => ({ inlineData: { mimeType: "image/png", data } }));
    contents.push({ role: "model", parts: [{ functionCall: { name, args } }] },
      { role: "model", parts: [{ functionResponse: { name, response: { output }, parts: images } }] });
  }
  // Use synthetic, per-request pins to exercise both real engines without patching production.
  // Retry sees the same suffix. Any subsequent model action makes the older results eligible again.
  function select(dir: string, history: Json[], images: IndexedImage[]) {
    let last = -1;
    history.forEach((item, i) => { if (item.role === "assistant" || item.type === "function_call") last = i; });
    const unseen = images.filter((img) => guard && img.turn === turn && img.kind === "tool" && img.item > last);
    const at = "2026-12-01T00:00:00Z";
    const pinned = Object.fromEntries(unseen.map(({ key, id }) => [key, { id, at }]));
    writeSelection({ threadId, unchecked: {}, auto: true, autoSince: at, autoAt: at, pinned }, dir);
  }
  function send() {
    if (platform === "codex") {
      writeFileSync(join(date, `rollout-2026-12-01T00-00-00-${threadId}.jsonl`), lines(records));
      select(selectionDirOf(), input, loadThreadIndex(sessions, threadId).images);
      return rewriteBody(bytes({ input }), undefined, threadId, sessions, selectionDirOf(), String(turn));
    }
    if (platform === "claude") {
      writeFileSync(join(project, threadId + ".jsonl"), lines(claude.records));
      const messages = claude.records.map((r) => r.message);
      select(claudeSelectionDirOf(), messages, loadClaudeIndex(threadId, home).images);
      return rewriteClaudeBody(bytes({ messages }), undefined, threadId, claudeSelectionDirOf(), home);
    }
    const request = { contents, tools: [{ functionDeclarations: platformToolsFor("en") }] };
    return rewritePlatformRequest(platform, "/v1internal:streamGenerateContent", bytes({ request }), undefined, threadId, root, "en");
  }
  // Inspect the actual rewritten bytes, including images nested inside Antigravity function responses.
  function check(expected: string[]) {
    const { body, report } = send();
    assert.equal(report.auto, true, JSON.stringify(report));
    const sent: string[] = [];
    const parsed = JSON.parse(body.toString(), (key, value) => {
      if (key === "image_url") sent.push(value.split(",")[1]);
      if (key === "data") sent.push(value);
      return value;
    });
    assert.equal(sent.length, expected.length, platform);
    assert.ok(sent.every((data, i) => data === expected[i]), `${platform}: image order or bytes changed`);
    const history: Json[] = parsed.input ?? parsed.messages ?? parsed.request.contents;
    return { body, report, count: sent.length, history };
  }
  say("user", "Inspect the frames and audio plots.");
  tool("extract_media", {}, batch.map((data) => ({ type: "image", data })));
  const current = platform === "antigravity" ? batch : batch.slice(10);
  const first = check(guard ? batch : current);
  const retry = check(guard ? batch : current);
  assert.ok(first.body.equals(retry.body), "retry changed the request");
  tool("read_metadata", {}, [text("duration: 12s")]);
  const continued = check(current);
  say("assistant", "Inspected.");
  say("user", "Recheck the spectrum, frames 8 and 9, and the waveform.");
  const next = check([]);
  const refs: string[] = next.report.replaced.map((entry: Json) => entry.id);
  assert.deepEqual(refs.map((ref) => ref.slice(0, 7)), batch.map((_, i) => "IMG-" + String(i + 1).padStart(3, "0")));
  const wanted = [17, 7, 8, 16];
  const ids = wanted.map((i) => refs[i]);
  const name = "cam_view_image";
  const result = platform === "codex" ? callTool(name, { ids, threadId }, undefined, sessions)
    : platform === "claude" ? callClaudeTool(name, { ids, sessionId: threadId }, { home, dataRoot: root })
    : callPlatformTool(platform, name, { ids, lang: "en" }, root, undefined, {});
  assert.ok(!result.isError);
  tool(name, { ids }, result.content);
  const recall = check(wanted.map((i) => batch[i]));
  say("assistant", "Rechecked.");
  say("user", "Continue.");
  const later = check([]);
  assert.deepEqual(later.report.copies, ids);
  for (const step of [recall, later]) {
    assert.ok(bytes(next.history).equals(bytes(step.history.slice(0, next.history.length))), platform + ": recall changed earlier history");
  }
  return { platform, guard, first: first.count, retry: retry.count, continued: continued.count, next: next.count, recall: recall.count, later: later.count };
}

try {
  const rows = [];
  for (const platform of ["codex", "claude", "antigravity"] as const) {
    rows.push(await replay(platform, false));
    if (platform !== "antigravity") rows.push(await replay(platform, true));
  }
  console.table(rows);
} finally {
  rmSync(root, { recursive: true, force: true });
}
