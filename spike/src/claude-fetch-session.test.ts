// #35: real Claude hook, image lookup and MCP transport, synthetic profiles and model input.
// The MCP process keeps its startup session even when Claude replaces the active session.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ClaudeFetchBindings } from "../../plugin/src/adapters/claude/fetch-binding.ts";
import { newRef, receiptKey, verifyReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { claudeSelectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { callReviewedClaudeTool } from "../../plugin/src/mcp-claude.ts";
import { image, pngA, pngB, pngC, text, transcript } from "./claude-fixtures.ts";
import { pdfFile } from "./pdf-fixtures.ts";

type Json = Record<string, any>;
const tool = "mcp__plugin_codex-attachment-manager_codex_attachment_manager__cam_view_image";
const img = { ids: ["IMG-001"] };
const id = () => "toolu_" + randomUUID();

async function fixture(t: TestContext) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "cam-reviewed-"));
  const home = join(dir.path, "home"), dataRoot = join(dir.path, "data");
  const old = process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR = dataRoot;
  t.after(() => {
    if (old === undefined) delete process.env.CAM_DATA_DIR;
    else process.env.CAM_DATA_DIR = old;
    dir.remove();
  });
  const project = join(home, "projects", "example");
  mkdirSync(project, { recursive: true });
  const sessions = [pngA, pngB, pngC].map((data, n) => {
    const sessionId = randomUUID();
    const tr = transcript(10 * n);
    const filePath = "C:\\example\\sample-" + n + ".pdf";
    tr.prompt([text("Screenshot"), image(data)]);
    tr.assistant({ type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: filePath } });
    tr.toolResult("toolu_read", [text("PDF file read: " + filePath + " (1KB)"),
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdfFile({ pages: 3 }).toString("base64") } }],
      { toolUseResult: { type: "pdf", file: { filePath } } });
    const rows = tr.records.map(r => JSON.stringify({ ...r, sessionId }));
    writeFileSync(join(project, sessionId + ".jsonl"), rows.join("\n") + "\n");
    writeSelection({ threadId: sessionId, unchecked: {}, auto: true }, claudeSelectionDirOf(dataRoot));
    return sessionId;
  });

  const bindings = new ClaudeFetchBindings();
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/__cam/claude/fetch") { res.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { status, body } = bindings.handle(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address !== "string");
  const env = { CLAUDE_CODE_SESSION_ID: sessions[0] };
  const call = (toolUse: string | null, args: Json = img) => callReviewedClaudeTool("cam_view_image", args, { home, dataRoot },
    env, toolUse ? { "claudecode/toolUseId": toolUse } : undefined, address.port);

  const { register } = await import(new URL("../../hooks/register.js?fetch=" + randomUUID(), import.meta.url).href);
  let current = sessions[0];
  const handlers = new Map<string, Function>();
  register((name: string, ...args: any[]) => { handlers.set(name, args.at(-1)); return { catch() {} }; });
  const variables = new Map<string, string>();
  const $ = {
    env: { get: async (k: string) => variables.get(k), set: async (k: string, v: string) => variables.set(k, v) },
    session: { id: async () => current },
    state: { get: async () => ({}), set: async () => {} },
    command: { register: async () => {} }, ui: { invalidate: async () => {} },
    clock: { after: () => ({ cancel() {} }), now: async () => 0 },
    http: { fetch: async (url: string, req: Json) => {
      const path = new URL(url).pathname;
      if (path === "/__cam/health") return { ok: true, text: JSON.stringify({ service:"codex-attachment-manager", routingVersion:1, routingPort:17892 }) };
      if (path === "/__cam/routes") return { ok: true, text: JSON.stringify({ id:"demo", baseUrl:"http://127.0.0.1:17892/__cam/routes/demo", handoffVersion:1 }) };
      if (path === "/__cam/handoff") return { ok: true, text: "" };
      assert.equal(path, "/__cam/claude/fetch");
      assert.equal(req.method, "POST");
      const { status, body } = bindings.handle(JSON.parse(req.body));
      return { ok: status >= 200 && status < 300, status, text: JSON.stringify(body) };
    } },
  };
  const send = async (name: string, e: Json, decision: Json = {}) => {
    const seen: unknown[] = [];
    const result = await handlers.get(name)!($, Object.freeze(e), async (value: Json) => {
      seen.push(value);
      return typeof decision === "function" ? decision() : decision;
    });
    assert.deepEqual(seen, [e], name + " must forward the reviewed input exactly once, unchanged");
    return result;
  };
  await send("session.start", {});
  return {
    sessions, call, dataRoot,
    async switchTo(source: "clear" | "resume" | "fork", n: number) {
      if (source !== "fork") await send("session.end", { reason: source });
      current = sessions[n];
      await send("classic.SessionStart", { source, session_id: current });
    },
    async review(toolUse: string, args: Json = img, decision: Json = {}) {
      const event = { tool, tool_use_id: toolUse, ...args, ids: Object.freeze([...args.ids]) };
      if (handlers.has("tool.call")) await send("tool.call", event);
      return send("classic.PreToolUse", event, decision);
    },
  };
}

function refused(result: Json) {
  assert.equal(result.isError, true);
  assert.ok(result.content.every((block: Json) => block.type === "text"));
}

test("Claude auto review keeps inputs intact and IMG-001 follows clear, resume and fork on one MCP process", async t => {
  const { call, review, switchTo } = await fixture(t);
  const fetch = async (expected: string) => {
    const toolUse = id();
    assert.equal((await review(toolUse)).allow, true);
    const result = await call(toolUse);
    assert.equal(result.isError, false);
    assert.deepEqual(result.content.filter((b: Json) => b.type === "image").map((b: Json) => b.data), [expected]);
    refused(await call(toolUse));
  };
  await fetch(pngA);
  const pending = id();
  await review(pending);
  await switchTo("clear", 1);
  refused(await call(pending));
  await fetch(pngB);
  await switchTo("resume", 0);
  await fetch(pngA);
  await switchTo("fork", 2);
  await fetch(pngC);
  await switchTo("resume", 1);
  await fetch(pngB);
});

test("Claude never trusts a caller-supplied session, an unreviewed call or a call blocked by a user hook", async t => {
  const { sessions, call, review, switchTo } = await fixture(t);
  await switchTo("clear", 1);
  refused(await call(id()));
  const toolUse = id();
  await review(toolUse);
  refused(await call(null));
  refused(await call(toolUse, { ...img, sessionId: sessions[0] }));
  const blocked = id();
  assert.deepEqual(await review(blocked, img, { deny: "blocked" }), { deny: "blocked" });
  refused(await call(blocked));
  // Claude may call the tool after the user confirms. CAM must neither approve
  // the request itself nor lose the correct session while waiting for that call.
  const pending = id();
  assert.deepEqual(await review(pending, img, { ask: "confirm" }), { ask: "confirm" });
  assert.equal((await call(pending)).content[1].data, pngB);
});

test("Claude PDF pages follow the current session and cannot change after review", async t => {
  const { call, review, switchTo } = await fixture(t);
  await switchTo("resume", 1);
  const pages = { ids: ["PDF-001"], pages: "3" };
  const [first, second] = [id(), id()];
  await review(first, pages);
  refused(await call(first, { ...pages, pages: "1" }));
  await review(second, pages);
  const result = await call(second, pages);
  assert.equal(result.isError, false);
  assert.match(result.content[0].text, /sample-1\.pdf.*3/);
});

test("a session switch during approval invalidates the old call even when the same session is resumed", async t => {
  const { review, call, switchTo } = await fixture(t);
  const old = id();
  const decision = await review(old, img, async () => {
    await switchTo("clear", 1);
    await switchTo("resume", 0);
    return {};
  });
  assert.equal(decision?.deny, true);
  refused(await call(old));
  const next = id();
  await review(next);
  assert.equal((await call(next)).content[1].data, pngA);
});

test("Claude auto-select and handoff checks still apply after an authorized fetch", async t => {
  const { sessions, review, call, switchTo, dataRoot } = await fixture(t);
  const refs = { ids: [newRef()] };
  const first = id();
  await review(first, refs);
  const signed = await call(first, refs);
  assert.equal(signed.isError, false);
  assert.deepEqual(verifyReceipt(signed.content[0].text, receiptKey(dataRoot), "claude", sessions[0], "", first), refs.ids);
  await switchTo("clear", 1);
  const second = id();
  await review(second, refs);
  refused(await call(second, refs));
  writeSelection({ threadId: sessions[1], unchecked: {}, auto: false }, claudeSelectionDirOf(dataRoot));
  const disabled = id();
  await review(disabled);
  refused(await call(disabled));
});
