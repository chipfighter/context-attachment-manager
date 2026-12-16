// Synthetic MCP calls only. Neither host has a transcript, selection or handoff index.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { isRefList, newRef, receiptKey, verifyReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { fetchWords } from "../../plugin/src/core/words.ts";
import { callClaudeTool } from "../../plugin/src/mcp-claude.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";

const home = mkdtempSync(join(tmpdir(), "cam-receipt-"));
test.after(() => rmSync(home, { recursive: true, force: true }));
const root = join(home, "data");
process.env.CAM_LANG = "en";
process.env.CAM_DATA_DIR = root;
process.env.CODEX_HOME = join(home, "codex");
const thread = randomUUID(), other = randomUUID(), turn = randomUUID(), item = "ctc_2_0", tool = "cam_view_image";
const turnMeta = { thread_id: thread, session_id: thread, turn_id: turn };
const meta = {
  threadId: thread, sessionId: thread, itemId: item, callId: "exec-" + randomUUID(),
  plugin_id: "codex-attachment-manager@codex-attachment-manager", "x-codex-turn-metadata": turnMeta,
};
const env = { CLAUDE_CODE_SESSION_ID: thread }, claudeMeta = { "claudecode/toolUseId": "toolu_1" };
const options = { home, dataRoot: root };
const denied = { isError: true, content: [{ type: "text", text: fetchWords("en").unavailable("REF") }] };

test("MCP signs exactly one text receipt, bound to the host, session, turn, response item and ordered batch", () => {
  const ids = Array.from({ length: 20 }, newRef);
  assert.ok(isRefList(ids));
  for (const id of ids) assert.match(id, /^REF-[a-f0-9]{24}$/);
  const fetch = () => callTool(tool, { ids }, meta);
  const result = fetch(), text = result.content[0].text;
  assert.deepEqual(result, { isError: false, content: [{ type: "text", text }] });
  assert.ok(text.startsWith("[CAM_REF_V1 "));
  assert.notEqual(fetch().content[0].text, text, "fresh nonce on each invocation");
  for (const value of [thread, turn, item, home]) assert.equal(text.includes(value), false);
  const key = receiptKey(root);
  const verify = (value: string) => verifyReceipt(value, key, "codex", thread, turn, item);
  assert.deepEqual(verify(text), ids);
  for (const tampered of [
    " " + text, text + "\n", text + text, text.slice(0, -1), text.replace("V1", "V2"),
    text.replace(ids[0], ids[1]), text.replace(ids[0], newRef()), text.replace(ids.join(","), [...ids].reverse().join(",")),
    text.replace(/ [a-f0-9]{24} /, " " + "0".repeat(24) + " "), text.replace(/[a-f0-9]{64}/, "0".repeat(64)),
  ]) assert.equal(verify(tampered), null);
  assert.equal(verifyReceipt(text, key, "claude", thread, turn, item), null);
  assert.equal(verifyReceipt(text, key, "codex", other, turn, item), null);
  assert.equal(verifyReceipt(text, key, "codex", thread, other, item), null);
  assert.equal(verifyReceipt(text, key, "codex", thread, turn, meta.callId), null);
  assert.equal(verifyReceipt(text, receiptKey(join(home, "second")), "codex", thread, turn, item), null);
  assert.deepEqual(readdirSync(root), ["state"]);
  assert.deepEqual(readdirSync(join(root, "state", "handoff")), ["receipt"]);
});

test("Claude signs the hook session and native tool_use_id, leaving turn checks to the engine", () => {
  const ids = [newRef(), newRef()], args = { ids, sessionId: thread };
  const result = callClaudeTool(tool, args, options, env, claudeMeta), text = result.content[0].text;
  assert.deepEqual(result, { isError: false, content: [{ type: "text", text }] });
  const key = receiptKey(root);
  for (const current of ["", turn, other]) assert.deepEqual(verifyReceipt(text, key, "claude", thread, current, "toolu_1"), ids);
  assert.equal(verifyReceipt(text, key, "claude", thread, turn, "toolu_2"), null);
  assert.equal(verifyReceipt(text, key, "claude", other, turn, "toolu_1"), null);
  assert.deepEqual(callClaudeTool(tool, { ids }, options, env, claudeMeta), denied);
  assert.deepEqual(callClaudeTool(tool, args, options, {}, claudeMeta), denied);
  assert.deepEqual(callClaudeTool(tool, args, options, env), denied);
  assert.deepEqual(callClaudeTool(tool, { ...args, sessionId: other }, options, env, claudeMeta), denied);
});

test("Codex refuses missing or conflicting provenance, side chats, forks and subagents", () => {
  const args = { ids: [newRef()] };
  for (const bad of [undefined, {}, { ...meta, threadId: other }, { ...meta, sessionId: other }, { ...meta, plugin_id: "other" },
    { ...meta, itemId: "" }, { ...meta, turnId: other }, { ...meta, "x-codex-turn-metadata": "invalid" }]) {
    assert.deepEqual(callTool(tool, args, bad), denied);
  }
  for (const claim of [{ thread_id: other }, { session_id: other }, { turn_id: null }, { turn_id: " " },
    { forked_from_thread_id: other }, { subagent_kind: "thread_spawn" }, { parent_thread_id: other }]) {
    assert.deepEqual(callTool(tool, args, { ...meta, "x-codex-turn-metadata": { ...turnMeta, ...claim } }), denied);
  }
});

test("malformed references and extra parameters fail the whole batch before either local lookup or logging", () => {
  const id = newRef();
  assert.equal(isRefList([]), false);
  for (const args of [
    { id }, { ids: id }, { ids: [[id]] }, { ids: [id, null] }, { ids: [id, id] }, { ids: [id, "PDF-001"] },
    { ids: ["IMG-001", id] }, { ids: [" " + id] }, { ids: [id + "\n"] }, { ids: ["ref-" + id.slice(4)] },
    { ids: ["REF-" + "A".repeat(24)] }, { ids: [id.slice(0, -1)] }, { ids: Array.from({ length: 21 }, newRef) },
    { ids: [id], threadId: thread }, { ids: [id], pages: null }, { ids: [id], lang: "en" }, { ids: [id], id: "IMG-001" },
    { ids: [id], path: "source" }, { ids: ["IMG-001"], pages: id },
  ]) {
    assert.deepEqual(callTool(tool, args, meta), denied);
    assert.deepEqual(callClaudeTool(tool, { ...args, sessionId: thread }, options, env, claudeMeta), denied);
  }
  assert.deepEqual(callTool(tool, { ids: [id], sessionId: thread }, meta), denied);
  assert.equal(existsSync(join(root, "plugin-server.jsonl")), false);
});

test("concurrent engine and MCP processes atomically publish one independent key", async () => {
  const data = join(home, "concurrent");
  const module = new URL("../../plugin/src/core/handoff/receipt.ts", import.meta.url).href;
  const script = `import { receiptKey } from ${JSON.stringify(module)}; process.stdout.write(receiptKey(process.argv[1]).toString("hex"))`;
  const calls = await Promise.all(Array.from({ length: 4 }, () => promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, data])));
  const key = receiptKey(data);
  assert.equal(key.length, 32);
  for (const { stdout } of calls) assert.equal(stdout, key.toString("hex"));
  assert.deepEqual(readdirSync(join(data, "state", "handoff")), ["receipt"]);
});

test("a malformed key store is unavailable and never repaired by overwriting", () => {
  const data = join(home, "invalid"), key = join(data, "state", "handoff", "receipt", "key");
  receiptKey(data);
  writeFileSync(key, "bad");
  assert.throws(() => receiptKey(data));
  assert.deepEqual(callClaudeTool(tool, { ids: [newRef()], sessionId: thread }, { ...options, dataRoot: data }, env, claudeMeta), denied);
  assert.equal(readFileSync(key, "utf8"), "bad");
  if (process.platform !== "win32") {
    writeFileSync(key, Buffer.alloc(32));
    chmodSync(key, 0o644);
    assert.throws(() => receiptKey(data));
  }
});

test("a redirected state directory cannot receive a key", t => {
  const redirected = join(home, "redirected"), target = join(home, "target");
  mkdirSync(redirected, { mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  try { symlinkSync(target, join(redirected, "state"), "junction"); }
  catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") return t.skip("Windows sandbox cannot create junctions");
    throw error;
  }
  assert.throws(() => receiptKey(redirected));
  assert.deepEqual(readdirSync(target), []);
});
