import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { codexImageViews } from "./media-images.ts";
import { loadRequestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { loadThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import type { MediaScope } from "../../plugin/src/core/media/types.ts";
import { blue, line, red, THREAD, turn, upload } from "./testfixtures.ts";

const auto = { threadId: THREAD, auto: true, unchecked: {} };
const first = JSON.parse(upload("first", "t1", [["take.png", red], ["take.png", red]])).payload;
const next = JSON.parse(upload("next", "t1", [["take.png", blue]])).payload;

function fixture(t: TestContext, items: object[], disabled: string[] = []) {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "cam-media-images-"));
  t.after(() => scratch.remove());
  const file = join(scratch.path, `rollout-2026-12-12T00-00-00-${THREAD}.jsonl`);
  const raw = line("session_meta", { id: THREAD }) + turn("t1") +
    line("turn_context", { turn_id: "t1", disabled_plugin_ids: disabled }) +
    items.map(item => line("response_item", item)).join("");
  writeFileSync(file, raw);
  const scope: MediaScope = {
    host: "codex", actor: "local", project: "project", window: "main", thread: THREAD, turn: "t1", cutoff: items.length - 1,
  };
  const request = (input = items) => loadRequestIndex(scratch.path, THREAD, input, scope.turn);
  return { file, raw, scope, request, index: request(), panel: () => loadThreadIndex(scratch.path, THREAD) };
}

test("image views preserve repeated occurrences, versions and the active selection without writing back", t => {
  const { file, raw, scope, index } = fixture(t, [first, next]);
  const before = structuredClone(index);
  const marks = {
    ...auto, unchecked: { "first#0": { id: "IMG-001", at: "a" } }, pinned: { "first#1": { id: "IMG-002", at: "b" } },
  };
  const saved = structuredClone(marks);
  const call = { ...scope, epoch: "audio-only" };
  const views = codexImageViews(call, index, marks);
  call.cutoff++;
  assert.deepEqual(views[0].scope, scope);
  assert.deepEqual(views.map(v => [v.id, v.key, v.item, v.part, v.name, v.label, v.pinned, v.excluded, v.recovery]), [
    ["IMG-001", "first#0", 0, 1, "take.png", "[Image #1]", false, false, "history"],
    ["IMG-002", "first#1", 0, 4, "take.png", "[Image #2]", true, false, "history"],
    ["IMG-003", "next#0", 1, 1, "take.png", "[Image #1]", false, false, "history"],
  ]);
  assert.equal(views[0].version, "base64-sha256:" + index.images[0].contentId);
  assert.equal(views[0].version, views[1].version);
  assert.notEqual(views[0].version, views[2].version);
  assert.ok(!JSON.stringify(views).includes(red.toString("base64")));
  const manual = codexImageViews(scope, index, { ...marks, auto: false });
  assert.deepEqual(manual.filter(v => v.excluded).map(v => v.id), ["IMG-001"]);
  assert.ok(manual.every(v => !v.pinned && v.recovery === "unavailable"));
  assert.deepEqual(marks, saved);
  assert.deepEqual(index, before);
  assert.equal(readFileSync(file, "utf8"), raw);
});

test("a verified copy reserves its alias without creating a second original or renumbering the next upload", t => {
  const call = { type: "custom_tool_call", name: "exec", call_id: "copy",
    input: 'const r = await tools.cam_view_image({ids:["IMG-001"]}); for (const p of r.content) if (p.type === "image") image(p);' };
  const output = { type: "custom_tool_call_output", call_id: "copy", output: [first.content[1]] };
  const { scope, index } = fixture(t, [first, call, output, next]);
  assert.deepEqual(codexImageViews(scope, index, auto).map(v => v.id), ["IMG-001", "IMG-002", "IMG-004"]);
  assert.equal(index.aliases?.get("IMG-003"), index.images[0]);
  assert.equal(index.copies.get("custom_tool_call_output:copy#0")?.of, "IMG-001");
});

test("a changed history row loses recovery even if a later upload still has identical bytes", t => {
  const { file, raw, scope, index } = fixture(t, [next, { ...next, id: "later" }]);
  assert.ok(codexImageViews(scope, index, auto).every(v => v.recovery === "history"));
  const data = blue.toString("base64");
  writeFileSync(file, raw.replace(data, "A" + data.slice(1)));
  const views = codexImageViews(scope, index, auto);
  assert.deepEqual(views.map(v => v.recovery), ["unavailable", "history"]);
  assert.equal(views[0].version, views[1].version);
});

test("the request prefix bounds image views and a disabled turn offers no recovery", t => {
  const { scope, index, request, panel } = fixture(t, [first, next], ["codex-attachment-manager@local"]);
  const retry = { ...scope, cutoff: 0 };
  const views = codexImageViews(retry, request([first]), auto);
  assert.deepEqual(views.map(v => v.recovery), ["unavailable", "unavailable"]);
  assert.deepEqual(codexImageViews(retry, index, auto), []);
  assert.deepEqual(codexImageViews(scope, panel(), auto), []);
  assert.deepEqual(codexImageViews(scope, { ...index, requestAmbiguous: true }, auto), []);
  assert.deepEqual(codexImageViews(scope, index, { ...auto, threadId: "other" }), []);
  assert.deepEqual(codexImageViews({ ...scope, thread: "other" }, index, auto), []);
  assert.deepEqual(codexImageViews({ ...scope, turn: "other" }, index, auto), []);
});

test("file references lack a version proof and hosted generated originals keep their nonreplaceable slot", t => {
  const ref = { type: "message", role: "user", id: "ref", content: [{ type: "input_image", file_id: "provider" }] };
  const generated = { type: "image_generation_call", id: "hosted", result: blue.toString("base64") };
  const { scope, index } = fixture(t, [ref, generated]);
  const [a, b] = codexImageViews(scope, index, auto);
  assert.equal(a.version, null);
  assert.equal(a.recovery, "unavailable");
  assert.deepEqual([b.source, b.part, b.replaceable, b.recovery], ["generated", null, false, "history"]);
});
