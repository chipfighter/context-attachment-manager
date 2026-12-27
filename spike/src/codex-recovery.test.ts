import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexRecovery, recoveryNotice } from "../../plugin/src/adapters/codex/recovery.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

test("Codex recovery counts consecutive failures per task and expires without another request", () => {
  const state = new CodexRecovery();
  for (const at of [0, 1000, 301000, 302000]) state.record("a", true, at);
  assert.equal(state.active("a", 302001), undefined);
  state.record("a", false, 302002);
  for (const at of [303000, 304000]) state.record("a", true, at);
  assert.equal(state.active("a", 304001), undefined);
  assert.ok(state.record("a", true, 305000));
  assert.equal(state.active("a", 305001)?.notice, "pending");
  assert.equal(state.active("b", 305001), undefined);
  state.record("a", true, 420000);
  assert.equal(state.active("a", 424999)?.notice, "pending");
  assert.equal(state.active("a", 425000), undefined);
  assert.ok(state.pending("a", 425000));
  assert.equal(state.pending("a", 1205000), undefined);
  state.record("a", true, 425001);
  assert.equal(state.active("a", 425002), undefined);
});

test("the recovery message is outbound only and respects the turn, output format and budget", () => {
  using data = mkdtempDisposableSync(join(tmpdir(), "cam-notice-"));
  const user = { type: "message", role: "user", content: [{ type: "input_text", text: "Hello" }] };
  const input = [user];
  const context = (disabled_plugin_ids: string[]) => turn("t") + line("turn_context", { turn_id: "t", disabled_plugin_ids });
  const other = THREAD.slice(0,-1) + "f";
  startThread(data.path, THREAD, { source: "cli" }, 0, context([]));
  startThread(data.path, other, { source: "cli" }, 0, context(["codex-attachment-manager@local"]));
  const notice = (json: object, id = THREAD, limit = 4096, turnId = "t") =>
    recoveryNotice({ json, text: JSON.stringify(json) }, id, turnId, data.path, "zh", limit);
  const raw = notice({ input });
  assert.ok(raw);
  const parsed = JSON.parse(raw.toString());
  assert.deepEqual(parsed.input[0], user);
  assert.match(parsed.input[1].content[0].text, /CAM/);
  assert.deepEqual(input, [user]);
  assert.equal(notice({ input }, THREAD, raw.length - 1), undefined);
  assert.equal(notice({ input }, THREAD, 4096, "old"), undefined);
  assert.equal(notice({ input }, other), undefined);
  for (const change of [{ input: [...input, { type: "function_call_output" }] }, { previous_response_id: "r" },
    { text: { format: { type: "json_schema" } } }, { tool_choice: "required" }, { n: 2 ** 54 }])
    assert.equal(notice({ input, ...change }), undefined);
});
