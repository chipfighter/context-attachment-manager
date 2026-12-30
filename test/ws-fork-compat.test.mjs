// Synthetic records only. No provider, proxy listener, CLI or model.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "cam-fork-compat-"));
after(() => rmSync(home, { recursive: true, force: true }));
Object.assign(process.env, { HOME: home, USERPROFILE: home, CAM_DATA_DIR: join(home, "data"), CODEX_HOME: join(home, "codex") });
const { forkInput, forkItem, forkMatches, forkResults, verifyFork } = await import("../plugin/src/adapters/codex/ws-fork.ts");
const key = "internal_chat_message_metadata_passthrough", turn = "turn-a";
const harness = { type: "harness", hook: false };

test("only checked local provenance may be absent from a full fork frame", () => {
  for (const [role, kinds, origins] of [
    ["developer", ["host_skills.instructions", "permissions.instructions"], [{ type: "skills" }, harness]],
    ["user", ["agents_md.instructions", "environments.environment_context"], [{ type: "agents_md" }, harness]],
    ["user", ["user.text", "user.image"], [{ type: "user" }, { type: "user" }]],
  ]) {
    const wire = { type: "message", role, content: kinds.map(kind => kind === "user.image"
      ? { type: "input_image", image_url: "data:image/png;base64,AQID" }
      : { type: "input_text", text: "synthetic" }),
      [key]: { turn_id: turn, content_item_kinds: kinds, create_time: 102.625 } };
    const entries = origins.map(provenance => ({ provenance }));
    const local = changes => ({ ...wire, [key]: { ...wire[key], content_item_metadata: entries, ...changes } });
    assert.ok(forkInput([wire], [local()]));
    assert.ok(!forkInput([wire], [local({ turn_id: "elsewhere" })]));
    assert.ok(!forkInput([wire], [local({ create_time: 102.626 })]));
    assert.ok(!forkInput([wire], [local({ content_item_metadata: entries.slice(1) })]));
    assert.ok(!forkInput([wire], [local({ content_item_metadata: entries.map(e => ({ ...e, flag: true })) })]));
    assert.ok(!forkInput([wire], [local({ content_item_metadata: entries.map(e => ({ provenance: { ...e.provenance, hook: true } })) })]));
    assert.ok(!forkInput([{ ...wire, [key]: { ...wire[key], content_item_metadata: [] } }], [local()]));
    assert.ok(!forkInput([{ ...wire, content: [] }], [local()]));
  }
});

test("a recorded call may add only the verified turn, and fractional receipt times remain exact", () => {
  const call = { type: "function_call", id: "f", status: "completed", name: "read", call_id: "c", arguments: "{}" };
  const output = { type: "function_call_output", id: "o", call_id: "c", output: "done",
    [key]: { turn_id: turn, create_time: 123.1234567 } };
  const local = { ...call, [key]: { turn_id: turn } };
  const rows = (a, b) => [a, b].map(payload => ({ type: "response_item", payload }));
  const answer = forkItem(undefined, call);
  const proof = forkResults([output], answer, turn);
  assert.ok(proof && forkMatches(rows(local, output), proof, turn));
  for (const wrong of [{ ...local, arguments: "[]" }, { ...local, [key]: { turn_id: "other" } },
    { ...local, [key]: { turn_id: turn, extra: 1 } }])
    assert.ok(!forkMatches(rows(wrong, output), proof, turn));
  assert.ok(!forkMatches(rows(local, { ...output, [key]: { turn_id: turn, create_time: 123.1234568 } }), proof, turn));
  for (const change of [{ turn_id: "other" }, { create_time: "123.1234567" }, { create_time: Infinity }, { extra: true }]) {
    const wrong = { ...output, [key]: { ...output[key], ...change } };
    assert.equal(forkResults([wrong], answer, turn), undefined);
    assert.ok(!forkMatches(rows(local, wrong), proof, turn));
  }
  assert.throws(() => forkItem(undefined, { ...call, other: 1.25 }));
});

test("only a warm fork prewarm may leave the turn ID empty, and the inherited ordinal must agree", () => {
  const parent = "11111111-2222-3333-4444-555555555555", id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const dir = join(home, "sessions"), date = new Date().toISOString().slice(0, 10);
  const folder = join(dir, ...date.split("-"));
  mkdirSync(folder, { recursive: true });
  const file = owner => join(folder, `rollout-${date}T00-00-00-${owner}.jsonl`);
  const row = (type, payload) => JSON.stringify({ type, payload }) + "\n";
  const base = row("session_meta", { id: parent, source: "vscode", session_id: parent });
  writeFileSync(file(parent), base);
  writeFileSync(file(id), row("session_meta", { id, source: "vscode", session_id: id, forked_from_id: parent,
    forked_from_ordinal_exclusive: 1, history_base: { thread_id: parent, end_ordinal_exclusive: 1, end_byte_offset: Buffer.byteLength(base) } }) +
    row("event_msg", { type: "task_started", turn_id: turn }) +
    row("turn_context", { turn_id: turn, disabled_plugin_ids: [] }) +
    row("response_item", { type: "message", role: "user", content: [] }));
  const header = { thread_id: id, session_id: id, agent_name: "/root", turn_id: "", request_kind: "prewarm",
    history_initialization: "warm_fork", forked_from_thread_id: parent, forked_from_ordinal_exclusive: 1 };
  const binding = verifyFork(dir, id, parent, header);
  const next = { ...header, request_kind: "turn", turn_id: turn };
  assert.ok(binding.frame({ thread_id: id, turn_id: "" }, header));
  assert.ok(binding.frame({ thread_id: id, turn_id: turn }, next));
  assert.ok(binding.history(binding.read(), turn));
  assert.ok(!binding.history(binding.read(), "unknown"));
  assert.ok(!binding.frame({ thread_id: id, turn_id: turn }, { ...next, forked_from_ordinal_exclusive: 2 }));
  for (const change of [{ history_initialization: "other" }, { request_kind: "turn" }, { forked_from_ordinal_exclusive: 2 },
    { root_turn_id: "conflict" }])
    assert.equal(verifyFork(dir, id, parent, { ...header, ...change }), undefined);
});
