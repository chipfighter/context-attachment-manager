// Purpose: P3-3 — the plugin's MCP server: thread resolution, the rule that only the user may check or uncheck,
// thumbnails kept out of model-visible content, and a full stdio session (engine supervision switched off).
// P4 — the panel's entrypoint and page resource. v0.1-10 — a panel on a new chat is offered the thread the user just
// started and follows it once bound. The model's retrieval tools are read-only.
// Input: synthetic rollouts in temporary folders; output: Node test assertions only.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { callTool, fromModel, PANEL_MIME, PANEL_URI, readResource, threadOf, TOOLS } from "../../plugin/src/mcp-codex.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { loadThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import { recordUsage } from "../../plugin/src/core/usage.ts";
import { line, red, sampleSessions, startThread, THREAD, turn, upload } from "./testfixtures.ts";

// These tests check the Chinese wording: the language is fixed, so neither the system's language nor one a panel
// reported on this machine decides it (v0.1-14).
process.env.CAM_LANG = "zh";

const here = dirname(fileURLToPath(import.meta.url));
const modelMeta = { callId: "exec-1", "x-codex-turn-metadata": { thread_id: THREAD, turn_id: "t9" } };
const panelMeta = { thread_id: THREAD, threadId: THREAD, progressToken: 3 };

test("the thread comes from the arguments, the panel's meta, or the model's turn metadata", () => {
  assert.equal(threadOf({ threadId: "x" }, panelMeta), "x");
  assert.equal(threadOf({}, panelMeta), THREAD);
  assert.equal(threadOf({}, modelMeta), THREAD);
  assert.equal(threadOf({}, undefined), null);
  assert.equal(fromModel(modelMeta), true);
  assert.equal(fromModel(panelMeta), false);
});

test("the panel is a thread entrypoint with a fixed page; only the entry tool renders it", () => {
  const panel = TOOLS.find((tool) => tool.name === "cam_panel");
  assert(panel && "_meta" in panel);
  assert.deepEqual(panel._meta, { ui: { resourceUri: PANEL_URI, visibility: ["app"] }, "openai/ui": { entrypoints: [{ type: "thread" }] } });
  const readers = ["cam_view_image", "cam_read_log", "cam_read_audio"];
  for (const tool of TOOLS.filter(t => !readers.includes(t.name))) {
    assert("_meta" in tool);
    assert.deepEqual(tool._meta?.ui.visibility, ["app"], `${tool.name} is for the panel, not the model`);
  }
  for (const name of readers) {
    const fetch = TOOLS.find(t => t.name === name);
    assert(fetch && "annotations" in fetch);
    assert(!("_meta" in fetch));
    assert.deepEqual(fetch.annotations, { readOnlyHint: true });
  }
  const [page] = readResource(PANEL_URI).contents;
  assert.equal(page.mimeType, PANEL_MIME);
  assert.match(page.text, /<title>上下文素材<\/title>/);
  assert.doesNotMatch(page.text, /https?:\/\/(?!www\.w3\.org)/, "the page loads nothing from the network");
  assert.throws(() => readResource("ui://codex-attachment-manager/other.html"), /unknown resource/);
});

test("the model can read the panel state but never change the selection", () => {
  const { sessionsDir, dataRoot } = sampleSessions();
  process.env.CAM_DATA_DIR = dataRoot;
  try {
    assert.equal(callTool("cam_panel", {}, modelMeta, sessionsDir).structuredContent.totals.images, 3);
    assert.throws(() => callTool("cam_set_selection", { uncheck: ["IMG-001"] }, modelMeta, sessionsDir), /只有用户能勾选或取消/);
    const done = callTool("cam_set_selection", { uncheck: ["IMG-001"] }, panelMeta, sessionsDir);
    assert.equal(done.structuredContent.totals.unchecked, 1);
  } finally {
    delete process.env.CAM_DATA_DIR;
  }
});

test("image data stays in _meta, out of the model-visible content", () => {
  const { sessionsDir, dataRoot } = sampleSessions();
  process.env.CAM_DATA_DIR = dataRoot;
  try {
    const result = callTool("cam_image", { id: "IMG-002" }, panelMeta, sessionsDir);
    assert.match(result._meta.dataUrl, /^data:image\/png;base64,/);
    assert.equal(result._meta.threadId, THREAD);
    assert.equal(result._meta.revision, callTool("cam_panel", {}, panelMeta, sessionsDir).structuredContent.images[1].revision);
    assert.doesNotMatch(JSON.stringify(result.content) + JSON.stringify(result.structuredContent), /base64/);
  } finally {
    delete process.env.CAM_DATA_DIR;
  }
});

test("local usage is available only to a panel with a host-supplied thread", (t) => {
  const { sessionsDir, dataRoot } = sampleSessions();
  const previous = process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR = dataRoot;
  t.after(() => { if (previous === undefined) delete process.env.CAM_DATA_DIR; else process.env.CAM_DATA_DIR = previous; });
  recordUsage({ requests: 7, images: 36, omitted: 24, bytesReduced: 123456789 }, dataRoot);
  for (const meta of [panelMeta, { threadId: THREAD }, { thread_id: THREAD }]) {
    const result = callTool("cam_stats", { lang: "en" }, meta, sessionsDir);
    assert.deepEqual(result, { content: [], _meta: { stats: result._meta.stats } });
    assert.equal(result._meta.stats.totals.bytesReduced, 123456789);
    assert.equal(result._meta.stats.daily.length, 30);
  }
  for (const meta of [undefined, {}, { progressToken: THREAD }, { threadId: "invalid" },
    { ...panelMeta, thread_id: "11111111-2222-4333-8444-555555555555" }, modelMeta, { ...panelMeta, ...modelMeta }]) {
    assert.throws(() => callTool("cam_stats", {}, meta, sessionsDir), /只能从素材面板/);
  }
  assert.throws(() => callTool("cam_stats", { threadId: THREAD }, undefined, sessionsDir), /只能从素材面板/);
  assert.throws(() => callTool("cam_stats", { days: 90 }, panelMeta, sessionsDir), /只能从素材面板/);
  for (const meta of [panelMeta, modelMeta]) {
    assert.doesNotMatch(JSON.stringify(callTool("cam_panel", {}, meta, sessionsDir)), /123456789|handoffImages/);
  }
});

test("the model fetches originals by id only where automatic selection is on (v0.3)", () => {
  const { sessionsDir, dataRoot } = sampleSessions();
  process.env.CAM_DATA_DIR = dataRoot;
  try {
    const off = callTool("cam_view_image", { ids: ["IMG-001"] }, modelMeta, sessionsDir);
    assert.equal(off.isError, true);
    assert.match(off.content[0].text, /没有开自动选图.*需要 IMG-xxx/);
    writeSelection({ threadId: THREAD, unchecked: {}, auto: true, autoAt: "2026-10-06T10:00:00Z", autoSince: "2026-10-06T10:00:00Z" }, join(dataRoot, "selection"));
    const on = callTool("cam_view_image", { ids: ["img-001", "IMG-009"] }, modelMeta, sessionsDir);
    assert.equal(on.isError, false);
    assert.deepEqual(on.content.map((part: any) => part.type), ["text", "image", "text"]);
    // The line before the image names it (no "[Image #1]"), so the index knows the image as a copy of IMG-001.
    assert.equal(on.content[0].text, "[图片 IMG-001 取回的原图｜a.png｜用户上传｜第 1 轮｜64×32]");
    assert.equal(on.content[1].mimeType, "image/png");
    assert.equal(Buffer.from(on.content[1].data, "base64").equals(red), true, "the original bytes, not a thumbnail");
    assert.match(on.content[2].text, /没有 IMG-009/);
    assert.equal(callTool("cam_view_image", { ids: ["IMG-009"] }, modelMeta, sessionsDir).isError, true);
  } finally {
    delete process.env.CAM_DATA_DIR;
  }
});

// v0.7: Codex keeps a side chat in memory only; the model's calls there name the task it was forked from.
test("in a side chat the model fetches the originals of the task it came from", () => {
  const { sessionsDir, dataRoot } = sampleSessions();
  process.env.CAM_DATA_DIR = dataRoot;
  try {
    const SIDE = "01a0d307-0000-7000-8000-0000000000d1";
    const sideMeta = { callId: "exec-2", threadId: SIDE, "x-codex-turn-metadata": { thread_id: SIDE, session_id: SIDE, turn_id: "s1", forked_from_thread_id: THREAD } };
    const input = loadThreadIndex(sessionsDir, THREAD).items;
    rewriteBody(Buffer.from(JSON.stringify({ input })), undefined, SIDE, sessionsDir, join(dataRoot, "selection"), "s1", THREAD);
    // The task's own automatic selection is off; its side chats have it all the same.
    const on = callTool("cam_view_image", { ids: ["IMG-001"] }, sideMeta, sessionsDir);
    assert.equal(on.isError, false);
    assert.equal(on.content[0].text, "[图片 IMG-001 取回的原图｜a.png｜用户上传｜第 1 轮｜64×32]");
    assert.equal(Buffer.from(on.content[1].data, "base64").equals(red), true);
    // v0.8: no switch for side chats any more; one v0.7 turned off changes nothing.
    writeSelection({ threadId: THREAD, unchecked: {}, childrenAuto: false } as Parameters<typeof writeSelection>[0], join(dataRoot, "selection"));
    assert.equal(callTool("cam_view_image", { ids: ["IMG-001"] }, sideMeta, sessionsDir).isError, false);
  } finally {
    delete process.env.CAM_DATA_DIR;
  }
});

test("a stdio session lists the tools and answers calls", async () => {
  const { sessionsDir, dataRoot } = sampleSessions();
  const child = spawn(process.execPath, [join(here, "..", "..", "plugin", "src", "plugin-server.ts")], { env: { ...process.env, CAM_NO_ENGINE: "1", CAM_DATA_DIR: dataRoot, CODEX_HOME: dirname(sessionsDir) }, stdio: ["pipe", "pipe", "inherit"] });
  const replies: Record<number, any> = {};
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, end));
      replies[message.id] = message;
      buffer = buffer.slice(end + 1);
    }
  });
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test" } } });
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/list" });
  send({ id: 3, method: "tools/call", params: { name: "cam_panel", arguments: {}, _meta: panelMeta } });
  send({ id: 4, method: "tools/call", params: { name: "cam_set_selection", arguments: { uncheck: ["IMG-002"] }, _meta: modelMeta } });
  send({ id: 5, method: "resources/list" });
  send({ id: 6, method: "resources/read", params: { uri: PANEL_URI } });
  send({ id: 7, method: "tools/call", params: { name: "cam_stats", arguments: {}, _meta: panelMeta } });
  send({ id: 8, method: "tools/call", params: { name: "cam_stats", arguments: {}, _meta: { ...panelMeta, ...modelMeta } } });
  send({ id: 9, method: "tools/call", params: { name: "cam_panel_project", arguments: { action: "status" }, _meta: { ...panelMeta, ...modelMeta } } });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no replies")), 10_000);
    const check = setInterval(() => { if (replies[8] && replies[9]) { clearInterval(check); clearTimeout(timer); resolve(); } }, 20);
  });
  child.stdin.end();
  assert.deepEqual(replies[1].result.capabilities, { tools: {}, resources: {} });
  const manifest = JSON.parse(readFileSync(join(here, "../../plugin/.codex-plugin/plugin.json"), "utf8"));
  assert.equal(replies[1].result.serverInfo.version, manifest.version);
  assert.deepEqual(replies[1].result.serverInfo.icons.map((icon: any) => [icon.theme, icon.src.slice(0, 26)]), [["light", "data:image/svg+xml;base64,"], ["dark", "data:image/svg+xml;base64,"]]);
  assert.deepEqual(replies[2].result.tools.map((tool: any) => tool.name), ["cam_panel", "cam_set_selection", "cam_image", "cam_setup", "cam_bind", "cam_update", "cam_stats", "cam_panel_project", "cam_view_image", "cam_read_log", "cam_read_audio"]);
  assert.equal(replies[3].result.structuredContent.images.length, 3);
  assert.equal(replies[3].result.structuredContent.engineRunning, null, "engine supervision is off in this test");
  assert.equal(replies[4].result.isError, true);
  assert.deepEqual(replies[5].result.resources.map((resource: any) => [resource.uri, resource.mimeType]), [[PANEL_URI, PANEL_MIME]]);
  assert.equal(replies[6].result.contents[0].mimeType, PANEL_MIME);
  assert.equal(replies[7].result._meta.stats.totals.requests, 0);
  assert.equal(replies[8].result.isError, true);
  assert.equal(replies[8].result._meta, undefined);
  assert.equal(replies[8].result.structuredContent, undefined);
  assert.match(replies[8].result.content[0].text, /只能从素材面板/);
  assert.deepEqual(replies[9].result, { content: [], _meta: { project: { status: "denied" } } });
});

test("a panel on a new chat is offered the thread the user just started, and follows it once bound", () => {
  const { sessionsDir, dataRoot } = sampleSessions();
  process.env.CAM_DATA_DIR = dataRoot;
  const PANEL = "01a0d301-0000-7000-8000-00000000f00d";
  const NEW = "01a0d301-0000-7000-8000-0000000000d1";
  const SUB = "01a0d301-0000-7000-8000-0000000000d2";
  const meta = { thread_id: PANEL, threadId: PANEL };
  try {
    const shown = [[Date.now() - 5_000, Date.now()]];
    assert.deepEqual(callTool("cam_panel", { shown }, meta, sessionsDir).structuredContent.newTasks, []);
    startThread(sessionsDir, NEW, {}, 1_000, line("event_msg", { type: "user_message", message: "看看这张图" }) + turn("t1") + upload("msg_n", "t1", [["n.png", red]]));
    startThread(sessionsDir, SUB, { source: { subagent: { thread_spawn: { parent_thread_id: NEW, depth: 1 } } }, thread_source: "subagent", parent_thread_id: NEW }, 500);
    const waiting = callTool("cam_panel", { shown }, meta, sessionsDir).structuredContent;
    assert.equal(waiting.started, false);
    assert.deepEqual(waiting.newTasks.map((task: any) => [task.threadId, task.title]), [[NEW, "看看这张图"]], "the sub-agent is not offered");
    assert.equal(callTool("cam_panel", {}, meta, sessionsDir).structuredContent.newTasks, undefined, "Codex's own call gets no list");
    assert.throws(() => callTool("cam_bind", { target: NEW }, { ...meta, "x-codex-turn-metadata": { thread_id: PANEL } }, sessionsDir), /只有用户能切换/);
    assert.throws(() => callTool("cam_bind", { target: SUB }, meta, sessionsDir), /只能切到用户自己开始的任务/);
    const bound = callTool("cam_bind", { target: NEW }, meta, sessionsDir).structuredContent;
    assert.deepEqual([bound.threadId, bound.switchedFrom, bound.images.length, bound.title], [NEW, PANEL, 1, "看看这张图"]);
    const later = callTool("cam_panel", { shown }, meta, sessionsDir).structuredContent;
    assert.deepEqual([later.threadId, later.switchedFrom, later.newTasks], [NEW, PANEL, undefined]);
    callTool("cam_set_selection", { uncheck: ["IMG-001"] }, meta, sessionsDir);
    assert.equal(callTool("cam_panel", {}, { thread_id: NEW, threadId: NEW }, sessionsDir).structuredContent.totals.unchecked, 1, "the change is the new thread's");
    assert.throws(() => callTool("cam_bind", { target: NEW }, panelMeta, sessionsDir), /已经开始/, "a panel on a started thread stays");
  } finally {
    delete process.env.CAM_DATA_DIR;
  }
});

test("a core-only stdio session skips Codex/Claude setup, exposes only cam_view_image, and answers early messages", async (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), "cam-core-mcp-"));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const child = spawn(process.execPath, [join(here, "..", "..", "plugin", "src", "plugin-server.ts")], {
    env: { ...process.env, CAM_HOST: "gemini-cli", CAM_NO_ENGINE: "1", CAM_DATA_DIR: dataRoot },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const replies: Record<number, any> = {};
  let buffer = "";
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, end));
      replies[message.id] = message;
      buffer = buffer.slice(end + 1);
    }
  });
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test" } } });
  send({ id: 2, method: "tools/list" });
  send({ id: 3, method: "resources/list" });
  send({ id: 4, method: "resources/read", params: { uri: PANEL_URI } });
  send({ id: 5, method: "tools/call", params: { name: "cam_view_image", arguments: { ids: ["IMG-001"] } } });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no replies; stderr=${stderr}`)), 10_000);
    const check = setInterval(() => { if (replies[5]) { clearInterval(check); clearTimeout(timer); resolve(); } }, 20);
  });
  child.stdin.end();
  assert.deepEqual(replies[2].result.tools.map((tool: any) => tool.name), ["cam_view_image"]);
  assert.deepEqual(replies[3].result.resources, []);
  assert.equal(replies[4].error.code, -32002);
  assert.equal(replies[5].result.isError, true);
  assert.equal(existsSync(join(dataRoot, "selection")), false, "Codex selection dir not touched");
  assert.equal(existsSync(join(dataRoot, "claude")), false, "Claude selection dir not touched");
  assert.equal(stderr.includes("ExperimentalWarning: SQLite"), false, "SQLite never loaded for core-only host");
});
