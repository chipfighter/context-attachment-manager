// Synthetic Antigravity App MCP calls. No client, real session or engine is needed.
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { makeReceipt, newRef, receiptKey, verifyReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { namedRequestSession, openRequestIndex, platformDirOf, remember, saveRequestIndex } from "../../plugin/src/core/request-index.ts";
import { callPlatformTool, createCoreHost } from "../../plugin/src/mcp-core.ts";

const home = mkdtempSync(join(tmpdir(), "cam-ag-receipt-"));
test.after(() => rmSync(home, { recursive: true, force: true }));
process.env.CAM_DATA_DIR = join(home, "data");
process.env.CAM_LANG = "en";
const platform = "antigravity", tool = "cam_view_image", session = randomUUID(), other = randomUUID();
const conversation = "antigravity.google/conversation_id", rootConversation = "antigravity.google/root_conversation_id";
const main = { [conversation]: session, [rootConversation]: session };
const denied = { isError: true, content: [{ type: "text", text: "cannot be shown" }] };

test("Antigravity signs one text receipt for the main session and ordered ids, independently of progress or turn", () => {
  const host = createCoreHost(platform);
  for (const [count, meta] of [[1, main], [20, { ...main, progressToken: other }]] as const) {
    const ids = Array.from({ length: count }, newRef);
    const fetch = () => host.callTool(tool, { ids }, meta);
    const result = fetch(), text = result.content[0].text;
    assert.deepEqual(result, { isError: false, content: [{ type: "text", text }] });
    const key = receiptKey(process.env.CAM_DATA_DIR!);
    const nonce = text.split(" ")[2];
    assert.match(nonce, /^[0-9a-f]{24}$/);
    const payload = JSON.stringify(["CAM_REF_V1", platform, session, null, tool, ids, nonce]);
    const mac = createHmac("sha256", key).update(payload).digest("hex");
    assert.equal(text, `[CAM_REF_V1 ${ids.join(",")} ${nonce} ${mac}]`);
    assert.notEqual(fetch().content[0].text, text);
    assert.deepEqual(verifyReceipt(text, key, platform, session, "", tool), ids);
    assert.deepEqual(verifyReceipt(text, key, platform, session, other, tool), ids);
    assert.equal(verifyReceipt(text, key, platform, other, "", tool), null);
    assert.equal(verifyReceipt(text, key, platform, session, "", other), null);
    assert.equal(verifyReceipt(text, key, "claude", session, "", tool), null);
    assert.equal(verifyReceipt(text, key, "codex", session, other, tool), null);
  }
  assert.deepEqual(readdirSync(process.env.CAM_DATA_DIR!), ["state"]);
});

test("missing, conflicting or non-UUID main identities, other platforms and extra arguments cannot obtain receipts", () => {
  const root = join(home, "denied"), id = newRef(), ids = [id], env = { CAM_SESSION_ID: session };
  for (const meta of [undefined, {}, { progressToken: session }, { [conversation]: session }, { [rootConversation]: session },
    { ...main, [conversation]: other }, { ...main, [rootConversation]: other, progressToken: session },
    ...["", "invalid", session + " ", null, 0].map(value => ({ [conversation]: value, [rootConversation]: value }))]) {
    assert.deepEqual(callPlatformTool(platform, tool, { ids }, root, meta, env), denied);
  }
  for (const name of ["opencode", "gemini-cli", "workbuddy", "unknown"]) {
    assert.deepEqual(callPlatformTool(name, tool, { ids }, root, main, env), denied);
  }
  for (const args of [
    { id }, { ids: id }, { ids: [ids] }, { ids: [id, id] }, { ids: [id, null] }, { ids: [id.toLowerCase()] },
    { ids: [id.slice(0, -1)] }, { ids: Array.from({ length: 21 }, newRef) }, { ids, lang: "en" }, { ids, path: home },
    { ids, sessionId: session }, { ids, progressToken: other }, { ids, toolSummary: "view" }, { ids: ["CAM_REF_V1"] },
  ]) assert.deepEqual(callPlatformTool(platform, tool, args, root, main, env), denied);
  assert.equal(makeReceipt(root, platform, session, "", ids, other), null);
  assert.deepEqual(callPlatformTool(platform, "unknown", { ids }, root, main, env), denied);
  assert.equal(existsSync(root), false);
  assert.equal(existsSync(join(process.env.CAM_DATA_DIR!, "plugin-server.jsonl")), false);
});

test("mixed references cannot return even an accessible image or echo an extra argument", () => {
  const root = join(home, "mixed"), env = { CAM_SESSION_ID: session }, id = newRef();
  const index = openRequestIndex(platform, namedRequestSession(platform, session), root);
  const contentId = createHash("sha256").update("YWJj").digest("hex");
  const seen = remember(index, { contentId, mime: "image/png", kind: "upload", width: 1, height: 1 }, "YWJj", 1, root);
  saveRequestIndex(index, root);
  for (const args of [{ ids: [seen.id, id] }, { ids: [id, seen.id] }, { ids: [seen.id], extra: { id } }]) {
    assert.deepEqual(callPlatformTool(platform, tool, args, root, main, env), denied);
  }
  assert.deepEqual(callPlatformTool(platform, tool, { ids: [id], lang: "zh" }, root, main, env),
    { isError: true, content: [{ type: "text", text: "无法显示" }] });
  assert.deepEqual(readdirSync(root), ["platforms"]);
  assert.equal(existsSync(join(process.env.CAM_DATA_DIR!, "plugin-server.jsonl")), false);
  assert.equal(callPlatformTool(platform, tool, { ids: [seen.id] }, root, main, env).content[1].data, "YWJj");
  writeFileSync(join(platformDirOf(root, platform), "images", contentId), "YWJk");
  const corrupt = callPlatformTool(platform, tool, { ids: [seen.id] }, root, main, env);
  assert(corrupt.isError);
  assert(corrupt.content.every((row: { type: string }) => row.type === "text"));
});
