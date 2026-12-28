import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hasCompactionReader, hasCopyReader } from "../../plugin/src/adapters/codex/history-readers.ts";
import { requestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { toolsFor } from "../../plugin/src/mcp-codex.ts";

type Json = Record<string, any>;
const namespace = "mcp__codex_attachment_manager";
const name = "cam_view_image", qualified = namespace + "__" + name;
const parameters = toolsFor("en").find(t => t.name === name)!.inputSchema;
const fn = { type: "function", name, parameters };
const exec = { type: "custom", name: "exec", description: "Use image(item) and discover tools via ALL_TOOLS." };
const group = (name: string, tool: Json) => ({ type: "namespace", name, tools: [tool] });
const additional = (...tools: Json[]) => ({ type: "additional_tools", role: "developer", tools });
const text = (role: string, text: string) => ({ type: "message", role, content: [{ type: "input_text", text }] });
const notice = (kind: string, entry = namespace) =>
  text("developer", "<tools>\n" + kind + " tool namespaces:\n- " + entry + "\n</tools>");
const full = notice("Deferred");
const source = (turn_id: string) => ({ internal_chat_message_metadata_passthrough: { turn_id } });
const removed = { ...notice("Removed deferred"), ...source("now") };
const header = additional(group("functions", exec));
const local = text("user", "Summary"), opaque = { type: "compaction", id: "cut" };

function fixture(marker: Json, replacement: Json[] = [], tail: Json[] = [], disabled: string[] = []) {
  const record = (type: string, payload: Json) => ({ type, payload, offset: 0, timestamp: null });
  const task = (turn_id: string) => record("event_msg", { type: "task_started", turn_id });
  const item = (p: Json) => record("response_item", p);
  const history = [task("earlier"), task("now"), record("turn_context", { turn_id: "now", disabled_plugin_ids: disabled }),
    item({ ...full, ...source("now") }), record("compacted", { message: "Summary", replacement_history: [...replacement, marker] }),
    ...tail.map(item)];
  const input = [...replacement, marker, ...tail];
  const index = requestIndex("synthetic", history, input, "now");
  assert(index.compaction && !index.requestAmbiguous);
  return { index, input };
}

test("compacted originals need a usable IDs declaration for this turn", () => {
  const { input, index } = fixture(local);
  const check = (tools: Json[], more = {}) => hasCompactionReader({ input, tools, ...more }, index, "now", "");
  for (const tool of [fn, { ...fn, name: qualified }, group("functions", fn), group(namespace, fn), { ...fn, namespace }]) {
    assert(check([tool]));
    assert(hasCompactionReader({ input: [additional(tool), ...input] }, index, "now", ""));
  }
  assert(!hasCompactionReader({ input }, index, "now", ""));
  assert(!check([]));
  assert(!check([fn], { input: [] }));
  assert(!check([exec]));
  assert(!check([{ ...fn, namespace: "other" }]));
  assert(!check([group("other", fn)]));
  assert(!check([], { input: [additional(fn), additional(), ...input] }));
  assert(!check([], { input: [{ ...additional(fn), role: "user" }, ...input] }));
  for (const tool_choice of ["none", "required", { type: "function", name: "another" }])
    assert(!check([fn], { tool_choice }));
  for (const invalid of [{}, { ...parameters, required: ["path"] }, { ...parameters, properties: {
    ids: { type: "array", items: { type: "string", enum: ["unavailable"] } },
  } }]) assert(!check([{ ...fn, parameters: invalid }]));
  const json = { input, tools: [fn] };
  assert(!hasCompactionReader(json, fixture(local, [], [], ["codex-attachment-manager@test"]).index, "now", ""));
  assert(!hasCompactionReader(json, { ...index, requestAmbiguous: true }, "now", ""));
  assert(!hasCompactionReader(json, index, "earlier", ""));
});

const inline = (name: string, args: string) => ({ ...exec, description: exec.description + "\n### `" + name +
  "`\ndeclare const tools: { " + name + "(args: { " + args + " }): Promise<unknown> };" });

test("Code Mode needs the image helper and a compatible signature", () => {
  const { input, index } = fixture(opaque);
  const check = (tool: Json) => hasCompactionReader({ input: [additional(group("functions", tool)), ...input] }, index, "now", "");
  const explicit = inline(qualified, "ids: string[] /* minItems: 1 */");
  assert(check(explicit));
  assert(check(inline(name, "ids: Array<string>")));
  assert(!check({ ...explicit, namespace: "other" }));
  assert(!check({ ...explicit, description: explicit.description.replace("image(", "text(") }));
  assert(!check(inline(name, "ids: string[], path: string")));
  assert(!check(inline(name, "ids: number[]")));
  assert(!check({ ...exec, description: exec.description + qualified }));
});

test("live comparisons require a callable image reader, including inline Code Mode declarations", () => {
  const { input, index } = fixture(opaque);
  const reader = inline(qualified, "ids: string[] /* minItems: 1 */");
  const check = (tools: Json[], more = {}) => hasCopyReader({ input, tools, ...more }, index, "now", "");
  assert(check([reader]));
  assert(check([group(namespace, fn)]));
  assert(check([], { input: [...input, additional(group("functions", reader))] }));
  assert(!check([], { input: [...input, additional(reader), additional()] }));
  assert(!check([reader], { tool_choice: "none" }));
  assert(!check([inline(name, "ids: string[], target: string")]));
  assert(!check([{ ...reader, description: reader.description.replace("image(", "text(") }]));
  assert(!check([fn, fn]));
  assert(!check([{ ...fn, parameters: {} }, reader]));
  assert(!hasCopyReader({ input, tools: [reader] }, index, "earlier", ""));
  assert(!hasCopyReader({ input, tools: [reader] }, fixture(opaque, [], [], ["codex-attachment-manager"]).index, "now", ""));
});

for (const marker of [local, opaque]) test("deferred image discovery checks the matched " + marker.type + " header", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-image-reader-"));
  const { input, index } = fixture(marker, [header, full]);
  const check = (wire = input, stored = index) => hasCompactionReader({ input: wire }, stored, "now", dir.path);
  assert(!check());
  mkdirSync(join(dir.path, "readers"));
  const file = join(dir.path, "readers", String(process.pid));
  writeFileSync(file, "cam_read_log/1\ncam_read_audio/1");
  assert(check());
  assert(!hasCopyReader({ input }, index, "now", dir.path));
  assert(!check([header, marker]));
  assert(!check([header, { ...full, role: "user" }, marker]));
  assert(!check([header, full, marker, removed]));
  assert(!check([header, full, marker, additional()]));
  assert(!check([additional(inline(name, "id: string")), full, marker]));
  assert(!check([additional({ ...exec, description: "ALL_TOOLS" }), full, marker]));
  assert(!check([additional({ ...exec, description: "image(item)" }), full, marker]));
  assert(!check(input, fixture(marker).index));
  const known = fixture(marker, [header, { ...full, id: "a", ...source("now") }]);
  assert(check(input, known.index));
  const provenance = (kind: string, namespace: string) => ({ ...full, internal_chat_message_metadata_passthrough: {
    turn_id: "now", content_item_kinds: [kind], content_item_metadata: [{ provenance: { type: "tool", namespace } }],
  } });
  assert(check([header, provenance("tools.deferred_namespaces", "tool_search"), marker], known.index));
  assert(!check([header, provenance("other", "tool_search"), marker], known.index));
  assert(!check([header, provenance("tools.deferred_namespaces", "other"), marker], known.index));
  assert(!check([header, { ...full, id: "b" }, marker], known.index));
  assert(!check([header, { ...full, ...source("earlier") }, marker], known.index));
  assert(!check([header, { ...full, turn_id: "earlier", ...source("now") }, marker], known.index));
  const stale = new Date(Date.now() - 120_000);
  utimesSync(file, stale, stale);
  assert(!check());
});

test("post-summary updates must match the recorded tool changes and retain turn metadata", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-image-reader-"));
  mkdirSync(join(dir.path, "readers"));
  writeFileSync(join(dir.path, "readers", String(process.pid)), "cam_read_log/1");
  const check = (tail: Json[], omitLast = false) => {
    const { index, input } = fixture(local, [header, notice("Deferred", "another")], [...tail, text("user", "continue")]);
    return hasCompactionReader({ input: omitLast ? input.toSpliced(-2, 1) : input }, index, "now", dir.path);
  };
  const added = { ...notice("Added deferred"), ...source("now") };
  assert(check([added]));
  assert(!check([notice("Added deferred")]));
  assert(!check([added, removed]));
  assert(!check([added, removed], true));
  assert(!check([added, { ...notice("Deferred", "another"), ...source("now") }]));
});
