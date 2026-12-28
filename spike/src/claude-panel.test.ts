// Purpose: v0.4 — the Claude panel's data: the engine's local panel API (claudePanelApi in proxy.ts) for a session's
// images, checking and unchecking, images for thumbnails and automatic selection; and the plugin service's
// cam_view_image under Claude Code (callClaudeTool in plugin-server.ts). All from the session's transcript and the
// selection kept for Claude sessions.
// Input: a synthetic transcript under a temporary Claude config dir and a temporary data dir; output: assertions only.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { claudeSelectionDirOf } from "../../plugin/src/core/paths.ts";
import { callClaudeTool, claudeToolsFor } from "../../plugin/src/mcp-claude.ts";
import { claudeNeedsRewrite, rewriteClaudeBody } from "../../plugin/src/adapters/claude/engine.ts";
import { claudePanelApi, claudePanelPage } from "../../plugin/src/adapters/claude/panel-web.ts";
import { ownRequest } from "../../plugin/src/core/engine/transport.ts";
import { ensureAutoDefault } from "../../plugin/src/core/selection.ts";
import { readUsage, recordUsage } from "../../plugin/src/core/usage.ts";
import { pngC, usualRequest, usualSession } from "./claude-fixtures.ts";

process.env.CAM_LANG = "zh";
const session = "11111111-2222-4333-8444-555555555555";
const panelHeaders = { "x-cam-panel": "1", host: "127.0.0.1:17891" };

function setup() {
  const home = mkdtempSync(join(tmpdir(), "cam-claude-home-"));
  const dataRoot = mkdtempSync(join(tmpdir(), "cam-claude-data-"));
  const desktopSettings = join(home, "desktop-config.json");
  writeFileSync(desktopSettings, JSON.stringify({ locale: "zh-CN" }));
  const { t, p1 } = usualSession();
  mkdirSync(join(home, "projects", "D--work"), { recursive: true });
  writeFileSync(join(home, "projects", "D--work", `${session}.jsonl`), t.records.map((record) => JSON.stringify(record)).join("\n") + "\n");
  return { options: { home, dataRoot, panelLocaleFiles: [desktopSettings] }, p1 };
}
const get = (path: string, options: object) => claudePanelApi("GET", path, panelHeaders, "", options);
const post = (path: string, change: object, options: object) => claudePanelApi("POST", path, panelHeaders, JSON.stringify(change), options);

test("Claude's panel follows its app setting without sharing the model or Codex language", () => {
  const { options } = setup();
  const originalTitle = get(`/__cam/claude/panel?session=${session}`, options).body.title;
  for (const [locale, expected] of [["ja-JP", "ja"], ["en-US", "en"], ["zh-CN", "zh"]]) {
    writeFileSync(options.panelLocaleFiles[0], JSON.stringify({ locale }));
    const answer = get(`/__cam/claude/panel?session=${session}`, options);
    assert.equal(answer.body.lang, expected);
    assert.equal(answer.body.title, originalTitle);
    assert.equal(post(`/__cam/claude/select?session=${session}`, { checkAll: true }, options).body.lang, expected);
  }
  assert.equal(process.env.CAM_LANG, "zh", "the model's language remains untouched");
});

test("under Claude Code only the fetch tool is listed for the model", () => {
  const tools = claudeToolsFor("zh");
  assert.equal(tools.length, 1);
  assert("name" in tools[0]);
  assert.equal(tools[0].name, "cam_view_image");
});

test("the panel API answers only the panel: our header, no browser Origin, a session id", () => {
  const { options } = setup();
  assert.equal(claudePanelApi("GET", `/__cam/claude/panel?session=${session}`, {}, "", options).status, 403);
  assert.equal(claudePanelApi("GET", `/__cam/claude/panel?session=${session}`, { ...panelHeaders, origin: "https://example.com" }, "", options).status, 403);
  assert.equal(get("/__cam/claude/panel?session=nope", options).status, 400);
  assert.equal(get(`/__cam/claude/other?session=${session}`, options).status, 404);
  assert.equal(claudePanelApi("POST", `/__cam/claude/select?session=${session}`, panelHeaders, null, options).status, 413);
});

test("usage is a separate read-only panel request with the usual origin, header and session checks", () => {
  const { options } = setup();
  recordUsage({ requests: 3, images: 8, omitted: 5, bytesReduced: 123456789 }, options.dataRoot);
  const path = `/__cam/claude/stats?session=${session}`;
  const { status, body } = get(path, options);
  assert.equal(status, 200);
  assert.equal(body.totals.bytesReduced, 123456789);
  assert.equal(body.daily.length, 30);
  assert.doesNotMatch(JSON.stringify(body), /11111111-2222|What are these/);
  assert.doesNotMatch(JSON.stringify(get(`/__cam/claude/panel?session=${session}`, options).body), /123456789|handoffImages/);
  for (const headers of [{ host: panelHeaders.host }, { ...panelHeaders, host: "evil.example" }, { ...panelHeaders, origin: "https://example.com" }]) {
    assert.equal(claudePanelApi("GET", path, headers, "", options).status, 403);
  }
  assert.equal(get("/__cam/claude/stats", options).status, 400);
  assert.equal(get("/__cam/claude/stats?session=nope", options).status, 400);
  assert.equal(post(path, {}, options).status, 404);
});

test("the panel's data for a session: images, turns, title, the language", () => {
  const { options } = setup();
  const { status, body } = get(`/__cam/claude/panel?session=${session}`, options);
  assert.equal(status, 200);
  assert.deepEqual(body.images.map((image: any) => [image.id, image.kind, image.turn, image.checked]), [["IMG-001", "upload", 1, true], ["IMG-002", "upload", 1, true], ["IMG-003", "view", 2, true], ["IMG-004", "upload", 3, true]]);
  assert.equal(body.title, "What are these?");
  assert.equal(body.started, true);
  assert.deepEqual(body.images[0].sameAs, ["IMG-004"]);
  assert.equal(body.turns, 3);
  assert.equal(body.auto, false);
  assert.equal(body.lang, "zh");
});

test("v0.13: the panel's data carries the plugin's version and its updates; the switch and the seen note are saved", (t) => {
  // The switch's default, whatever the machine running the tests set.
  const saved = process.env.CAM_AUTO_UPDATE;
  delete process.env.CAM_AUTO_UPDATE;
  t.after(() => { if (saved !== undefined) process.env.CAM_AUTO_UPDATE = saved; });
  const { options } = setup();
  const withVersion = { ...options, version: "0.13.0" };
  const panel = get(`/__cam/claude/panel?session=${session}`, withVersion).body.update;
  assert.deepEqual([panel.version, panel.auto, panel.notes], ["0.13.0", true, "https://github.com/chipfighter/context-attachment-manager/releases/tag/v0.13.0"]);
  const off = post(`/__cam/claude/update?session=${session}`, { auto: false }, withVersion);
  assert.deepEqual([off.status, off.body.update.auto], [200, false]);
  assert.equal(get(`/__cam/claude/panel?session=${session}`, withVersion).body.update.auto, false, "kept");
  const seen = post(`/__cam/claude/update?session=${session}`, { seen: "0.13.0" }, withVersion);
  assert.equal(seen.body.update.updated, null);
  assert.equal(JSON.parse(readFileSync(join(options.dataRoot, "state", "update.json"), "utf8")).seen.claude, "0.13.0");
  assert.equal(claudePanelApi("POST", `/__cam/claude/update?session=${session}`, panelHeaders, null, withVersion).status, 413);
});

test("unchecking and checking again are written to the Claude selection, by key", () => {
  const { options, p1 } = setup();
  const off = post(`/__cam/claude/select?session=${session}`, { uncheck: ["IMG-002"] }, options);
  assert.equal(off.body.totals.unchecked, 1);
  const file = JSON.parse(readFileSync(join(claudeSelectionDirOf(options.dataRoot), `${session}.json`), "utf8"));
  assert.deepEqual(Object.keys(file.unchecked), [`${p1}#1`]);
  assert.equal(post(`/__cam/claude/select?session=${session}`, { check: ["IMG-002"] }, options).body.totals.unchecked, 0);
  assert.equal(post(`/__cam/claude/select?session=${session}`, { uncheck: ["IMG-099"] }, options).status, 400);
});

test("images for thumbnails come from the transcript", () => {
  const { options } = setup();
  const { body } = get(`/__cam/claude/image?session=${session}&id=IMG-003&max=72`, options);
  assert.equal(body.dataUrl, `data:image/png;base64,${pngC}`);
  assert.equal(body.threadId, session);
  assert.equal(body.revision, get(`/__cam/claude/panel?session=${session}`, options).body.images[2].revision);
});

test("cam_view_image works only with automatic selection on, and returns the original after its label", () => {
  const { options } = setup();
  const off = callClaudeTool("cam_view_image", { sessionId: session, ids: ["IMG-003"] }, options);
  assert.equal(off.isError, true);
  assert.match(off.content[0].text, /没有开自动选图/);
  assert.equal(post(`/__cam/claude/select?session=${session}`, { auto: true }, options).body.auto, true);
  const on = callClaudeTool("cam_view_image", { sessionId: session, ids: ["img-003", "IMG-099"] }, options);
  assert.equal(on.isError, false);
  assert.match(on.content[0].text, /^\[图片 IMG-003 取回的原图｜c\.png｜工具查看的图片｜第 2 轮｜16×8\]$/);
  assert.deepEqual(on.content[1], { type: "image", data: pngC, mimeType: "image/png" });
  assert.match(on.content[2].text, /没有 IMG-099/);
  // The startup session alone cannot identify a request after /clear or /resume.
  const unresolved = callClaudeTool("cam_view_image", { ids: ["IMG-003"] }, options, { CLAUDE_CODE_SESSION_ID: session });
  assert.equal(unresolved.isError, true);
  assert.equal(readUsage(options.dataRoot).totals.fetched, 1);
  assert.ok(unresolved.content.every((block: any) => block.type === "text"));
});

// v0.6 (user 2026-10-13): automatic selection is on by default in a session started after this version first ran here.
test("v0.6: a session started after the default began has automatic selection on; one from before keeps its own", () => {
  const started = (at: string) => {
    const { options } = setup();
    // Claude Code stamps its records: the first one says when the session started.
    const file = join(options.home, "projects", "D--work", `${session}.jsonl`);
    const records = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    records[0].timestamp = at;
    writeFileSync(file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
    ensureAutoDefault(claudeSelectionDirOf(options.dataRoot), new Date("2026-10-13T00:00:00Z"));
    return options;
  };
  const request = Buffer.from(JSON.stringify({ model: "claude-haiku-5-5", tools: [{ name: "Read", input_schema: { type: "object" } }], messages: usualRequest() }));
  const fresh = started("2026-10-13T01:00:00Z");
  const dir = claudeSelectionDirOf(fresh.dataRoot);
  assert.equal(get(`/__cam/claude/panel?session=${session}`, fresh).body.auto, true);
  assert.equal(claudeNeedsRewrite(session, dir, fresh.home), true);
  assert.equal(rewriteClaudeBody(request, undefined, session, dir, fresh.home, {}).report.auto, true);
  assert.equal(callClaudeTool("cam_view_image", { sessionId: session, ids: ["IMG-003"] }, fresh).isError, false);
  // Switched off in the panel: written down, and it stays off.
  assert.equal(post(`/__cam/claude/select?session=${session}`, { auto: false }, fresh).body.auto, false);
  assert.equal(get(`/__cam/claude/panel?session=${session}`, fresh).body.auto, false);
  const old = started("2026-10-12T23:00:00Z");
  assert.equal(get(`/__cam/claude/panel?session=${session}`, old).body.auto, false);
  // v0.8: still rewritten, as every session with images is (the feature line note), though nothing is left out.
  assert.equal(claudeNeedsRewrite(session, claudeSelectionDirOf(old.dataRoot), old.home), true);
});

test("the panel page and API answer only requests naming the engine by a loopback name, from no other site", () => {
  assert.equal(ownRequest({ host: "localhost:17891" }), true, "the mod: no Origin");
  assert.equal(ownRequest({ host: "localhost:17891", origin: "http://localhost:17891" }), true, "the page itself");
  assert.equal(ownRequest({ host: "[::1]:17891", origin: "http://[::1]:17891" }), true);
  assert.equal(ownRequest({ host: "localhost:17891", origin: "https://example.com" }), false, "another site");
  assert.equal(ownRequest({ host: "evil.example:17891", origin: "http://evil.example:17891" }), false, "a name rebound to 127.0.0.1");
  assert.equal(ownRequest({}), false);
  const { options } = setup();
  assert.equal(claudePanelApi("GET", `/__cam/claude/panel?session=${session}`, { "x-cam-panel": "1", host: "localhost:17891", origin: "http://localhost:17891" }, "", options).status, 200);
});

test("the panel page is the Codex panel.html with the engine bridge before its own script", () => {
  const page = claudePanelPage();
  const bridge = page.indexOf("window.camHost = {");
  const own = page.indexOf("const post = (message) => (window.camHost");
  assert.ok(bridge > 0 && own > bridge);
});

function browserBridge(fetch: (path: string, init: RequestInit) => Promise<unknown>) {
  const script = readFileSync(new URL("../../plugin/src/panel/panel-web.js", import.meta.url), "utf8");
  const messages: any[] = [];
  const window = {
    innerHeight: 700,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    dispatchEvent: (event: MessageEvent) => { messages.push(event.data); return true; },
    camHost: null as any,
  };
  new Function("window", "navigator", "location", "fetch", "MessageEvent", script)(window, { language: "en-US" }, { search: `?session=${session}` }, fetch, MessageEvent);
  return { window, messages };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test("the Claude bridge delivers usage only in panel metadata", async () => {
  const stats = { totals: { requests: 48 }, daily: [], partial: true };
  const { window, messages } = browserBridge(async (path, init) => {
    assert.equal(path, `/__cam/claude/stats?session=${session}`);
    assert.equal(init.method ?? "GET", "GET");
    assert.equal(new Headers(init.headers).get("x-cam-panel"), "1");
    return { ok: true, json: async () => stats };
  });
  window.camHost.post({ id: 1, method: "tools/call", params: { name: "cam_stats", arguments: { lang: "en" } } });
  await flush();
  assert.deepEqual(messages, [{ jsonrpc: "2.0", id: 1, result: { content: [], _meta: { stats } } }]);
});

test("the Claude browser bridge uses the app language and notifies an already open panel when it changes", async () => {
  let language = "ja";
  const { window, messages } = browserBridge(async () => ({ ok: true, json: async () => ({ lang: language }) }));
  window.camHost.post({ id: 1, method: "ui/initialize", params: {} });
  await flush();
  assert.equal(messages.find(message => message.id === 1).result.hostContext.locale, "ja");
  language = "en";
  window.camHost.post({ id: 2, method: "tools/call", params: { name: "cam_panel" } });
  await flush();
  assert.ok(messages.some(message => message.method === "ui/notifications/host-context-changed" && message.params.locale === "en"));
});
