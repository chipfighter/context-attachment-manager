// Purpose: v0.11 — platforms that use the core alone, without a panel (docs/history/v0.11/plan.md 3.8): the engine's rewrite
// of their requests in each format (automatic selection always on, ids that stay from request to request, a fetched copy
// sent in its own turn only), the session a request belongs to, the model's fetch tool, the registry and routes.
// Input: synthetic requests in a temporary data folder. Output: test results.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { formatOf, rewritePlatformRequest, sessionOfRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { workbuddy } from "../../plugin/src/adapters/workbuddy/platform.ts";
import { pruneDiskCaches } from "../../plugin/src/core/disk-cache.ts";
import { requestUsage } from "../../plugin/src/core/engine/request-usage.ts";
import { readRoute, registerRoute } from "../../plugin/src/core/routes.ts";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";
import { corePlatformOf, isPlatform } from "../../plugin/src/platforms.ts";
import { claudeToolsFor } from "../../plugin/src/mcp-claude.ts";
import { toolsFor } from "../../plugin/src/mcp-codex.ts";
import { callPlatformTool, platformToolsFor } from "../../plugin/src/plugin-server.ts";
import { forwardHeaders } from "../../plugin/src/proxy.ts";
import { png } from "./testkit.ts";

type Json = Record<string, any>;
const red = png(4, 4, () => [255, 0, 0]).toString("base64");
const blue = png(4, 4, () => [0, 0, 255]).toString("base64");
const green = png(4, 4, () => [0, 255, 0]).toString("base64");
const root = () => mkdtempSync(join(tmpdir(), "cam-platforms-"));
const send = (platform: string, path: string, body: Json, data: string, session: string | null = "conv-1") => {
  const out = rewritePlatformRequest(platform, path, Buffer.from(JSON.stringify(body)), undefined, session, data, "en");
  return { json: JSON.parse(out.body.toString("utf8")) as Json, report: out.report, session: out.session };
};
const texts = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(texts);
  if (!value || typeof value !== "object") return [];
  const node = value as Json;
  return [...(typeof node.text === "string" ? [node.text] : []), ...Object.values(node).flatMap(texts)];
};

// Chat Completions, as WorkBuddy sends it.
const chatUrl = (data: string) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } });
const chatTurns = (n: number): Json[] => {
  const turns: Json[][] = [
    [{ role: "user", content: [{ type: "text", text: "first look" }, chatUrl(red)] }, { role: "assistant", content: "a red square" }],
    [{ role: "user", content: [{ type: "text", text: "and this" }, chatUrl(blue)] }, { role: "assistant", content: "a blue square" }],
    [{ role: "user", content: [{ type: "text", text: "compare with the first" }] }, { role: "assistant", content: null, tool_calls: [{ id: "f1", type: "function", function: { name: "cam_view_image", arguments: "{\"ids\":[\"IMG-001\"]}" } }] },
      { role: "tool", tool_call_id: "f1", content: [{ type: "text", text: "[Image IMG-001 fetched original | user upload | turn 1 | 4×4]" }, chatUrl(red)] }, { role: "assistant", content: "same red" }],
    [{ role: "user", content: [{ type: "text", text: "thanks" }, chatUrl(green)] }],
  ];
  return [{ role: "system", content: "rules" }, ...turns.slice(0, n).flat()];
};
const fetchTool = { name: "cam_view_image", description: `Fetch images. ${CORE_FETCH_REF_MARKER}` };
const chat = (n: number) => ({ model: "m", stream: true, tools: [{ type: "function", function: fetchTool }], messages: chatTurns(n) });
const refs = (out: ReturnType<typeof send>) => out.report.replaced.map((entry: Json) => String(entry.id));
const labels = (out: ReturnType<typeof send>) => refs(out).map((id: string) => id.split("-").slice(0, 2).join("-"));

test("the format is told by the path", () => {
  assert.equal(formatOf("/v2/chat/completions"), "openai-chat");
  assert.equal(formatOf("/v1/messages"), "anthropic-messages");
  assert.equal(formatOf("/v1/responses"), "openai-responses");
  assert.equal(formatOf("/v1beta/models/gemini-3-pro:streamGenerateContent"), "gemini");
  assert.equal(formatOf("/v1internal:generateContent"), "gemini");
  assert.equal(formatOf("/v1/models"), null);
});

test("chat completions: earlier turns' images become placeholders; this turn's stay; the ids stay from request to request", () => {
  const data = root();
  const one = send("workbuddy", "/v2/chat/completions", chat(1), data);
  assert.deepEqual(one.report.replaced, [], "nothing earlier yet");
  assert.equal(JSON.stringify(one.json), JSON.stringify(chat(1)), "the request goes out as it came");
  const two = send("workbuddy", "/v2/chat/completions", chat(2), data);
  assert.deepEqual(labels(two), ["IMG-001"]);
  assert.match(refs(two)[0], /^IMG-001-[0-9A-F]{24}$/);
  const turn1 = two.json.messages[1].content;
  assert.ok(turn1.every((part: Json) => part.type === "text"), "the red image is gone");
  assert.ok(turn1.some((part: Json) => /IMG-001/.test(part.text) && /omitted/.test(part.text)), "its placeholder names it");
  assert.ok(turn1.some((part: Json) => /cam_view_image/.test(part.text)), "the note says how to fetch it");
  assert.equal(two.json.messages[3].content[1].type, "image_url", "this turn's image is sent");
  const four = send("workbuddy", "/v2/chat/completions", chat(4), data);
  assert.deepEqual(labels(four), ["IMG-001", "IMG-002"], "the same ids as before");
  assert.equal(refs(four)[0], refs(two)[0]);
  assert.deepEqual(four.report.copies, ["IMG-001"], "the copy fetched in turn 3 is a short note now");
  const tool = four.json.messages.find((message: Json) => message.role === "tool");
  assert.ok(tool.content.every((part: Json) => part.type === "text"), "no image left in the tool result");
  assert.equal(four.json.messages.at(-1).content[1].type, "image_url", "the new green image is sent");
});

test("chat completions: a copy the model fetched is sent in its own turn", () => {
  const data = root();
  send("workbuddy", "/v2/chat/completions", chat(2), data);
  const three = send("workbuddy", "/v2/chat/completions", chat(3), data);
  const tool = three.json.messages.find((message: Json) => message.role === "tool");
  assert.equal(tool.content[1].type, "image_url", "the fetched copy goes out");
  assert.deepEqual(labels(three), ["IMG-001", "IMG-002"]);
});

test("the fetch tool uses the reference from its own request even after another session replaces latest.json", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const a = send("workbuddy", "/v2/chat/completions", chat(3), data, "a");
  const other = chat(2);
  other.messages[1].content[1] = chatUrl(green);
  const b = send("workbuddy", "/v2/chat/completions", other, data, "b");
  assert.equal(labels(b)[0], "IMG-001");
  assert.notEqual(refs(a)[0], refs(b)[0]);
  writeFileSync(join(data, "platforms", "workbuddy", "latest.json"), JSON.stringify({ key: b.session }));
  const [first, second] = refs(a);
  const result = callPlatformTool("workbuddy", "cam_view_image", { ids: [first, second.toLowerCase(), "IMG-009"], lang: "en" }, data, undefined, {});
  assert.equal(result.isError, false);
  const images = result.content.filter((part: Json) => part.type === "image");
  assert.deepEqual(images.map((part: Json) => part.data), [red, blue]);
  assert.ok(result.content[0].text.startsWith(`[Image ${first} fetched original`), "the copy label carries the same reference");
  assert.ok(result.content.some((part: Json) => part.type === "text" && /IMG-009/.test(part.text)), "an unknown id is said so");
  assert.equal(callPlatformTool("workbuddy", "cam_view_image", { ids: [refs(b)[0]] }, data).content[1].data, green);
  assert.equal(callPlatformTool("opencode", "cam_view_image", { ids: [first] }, data).isError, true);
  const again = send("workbuddy", "/v2/chat/completions", chat(3), data, "a");
  assert.deepEqual(again.json, a.json, "the same request keeps its prefix byte-for-byte");
});

test("identical first prompts can share ordinals safely through the exact per-image reference", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const first = send("opencode", "/v1/chat/completions", chat(2), data, null);
  const other = chat(2);
  other.messages[1].content[1] = chatUrl(green);
  const second = send("opencode", "/v1/chat/completions", other, data, null);
  assert.equal(first.session, second.session);
  assert.notEqual(refs(first)[0], refs(second)[0]);
  const meta = { "ai.opencode/sessionID": "native-without-request-hook" };
  const fetch = (id: string) => callPlatformTool("opencode", "cam_view_image", { ids: [id] }, data, meta, {});
  assert.equal(fetch(refs(first)[0]).content[1].data, red);
  assert.equal(fetch(refs(second)[0]).content[1].data, green);
  assert.equal(fetch("IMG-001").isError, true);
});

test("bare IDs need trusted binding, and bound callers cannot use another namespace's reference", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const a = send("opencode", "/v1/chat/completions", chat(2), data, "a");
  const b = send("opencode", "/v1/chat/completions", chat(2), data, "b");
  const fetch = (id: string, meta?: Json, env: NodeJS.ProcessEnv = {}) => callPlatformTool("opencode", "cam_view_image", { ids: [id], sessionId: "b" }, data, meta, env);
  assert.equal(fetch("IMG-001").isError, true);
  assert.equal(fetch("IMG-001", undefined, { CAM_SESSION_ID: "a" }).content[1].data, red);
  assert.equal(fetch(refs(b)[0], undefined, { CAM_SESSION_ID: "a" }).isError, true);
  assert.equal(fetch(refs(a)[0], { "ai.opencode/sessionID": "a" }).content[1].data, red);
  assert.equal(fetch("IMG-001", { "ai.opencode/sessionID": "a" }).content[1].data, red);
  assert.equal(fetch(refs(b)[0], { "ai.opencode/sessionID": "a" }).isError, true);
  assert.equal(fetch(refs(b)[0], { "ai.opencode/sessionID": "never-seen" }).isError, true);
  assert.equal(fetch(refs(a)[0].replace("IMG-001-", "IMG-002-")).isError, true);
});

test("core image IDs use the full placeholder reference, and unbound short IDs get a recovery hint", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const [first, second] = refs(send("workbuddy", "/v2/chat/completions", chat(3), data));
  for (const lang of ["zh", "en"] as const) {
    const schema = platformToolsFor(lang)[0].inputSchema.properties.ids;
    assert.equal(schema.minItems, 1);
    assert.match(schema.description, /\["IMG-\d{3}-[A-F0-9]{24}"\]/);
    assert.doesNotMatch(schema.description, /"IMG-\d{3}"/);
    const fetch = (ids?: string[]) => callPlatformTool("workbuddy", "cam_view_image", { lang, ids }, data, undefined, {});
    for (const result of [fetch(), fetch([])]) {
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /ids/);
    }
    const short = fetch(["IMG-001"]);
    assert.equal(short.isError, true);
    assert.match(short.content[0].text, lang === "zh" ? /IMG-001.*占位文字.*后缀/ : /IMG-001.*suffix.*placeholder/);
    const mixed = fetch([first, "IMG-001", second]);
    assert.equal(mixed.isError, false);
    assert.deepEqual(mixed.content.map((part: Json) => part.data ?? part.text), [
      fetch([first]).content[0].text, red, short.content[0].text, fetch([second]).content[0].text, blue,
    ]);
  }
});

test("disk cleanup preserves the only fetchable image and its id", async (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const first = refs(send("workbuddy", "/v2/chat/completions", chat(2), data))[0];
  const fetchFirst = () => callPlatformTool("workbuddy", "cam_view_image", { ids: [first], lang: "en" }, data);
  assert.equal(fetchFirst().content[1].data, red);
  await pruneDiskCaches(data, 0);
  assert.equal(fetchFirst().content[1].data, red);
  const again = send("workbuddy", "/v2/chat/completions", chat(2), data);
  assert.equal(again.report.replaced[0].id, first);
  assert.equal(fetchFirst().content[1].data, red);
});

test("the engine leaves original images in a request when disk caching fails", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const platform = join(data, "platforms", "workbuddy");
  mkdirSync(platform, { recursive: true });
  writeFileSync(join(platform, "images"), "synthetic write failure");
  const original = chat(2);
  const result = send("workbuddy", "/v2/chat/completions", original, data);
  assert.deepEqual(result.json, original);
  assert.deepEqual(result.report.replaced, []);
});

test("the engine keeps original images if the fetch tool cannot resolve their session or ids", (t) => {
  for (const failure of ["sessions", "refs"]) {
    const data = root();
    t.after(() => rmSync(data, { recursive: true, force: true }));
    const platform = join(data, "platforms", "workbuddy");
    mkdirSync(platform, { recursive: true });
    const blocker = join(platform, failure);
    writeFileSync(blocker, "");
    assert.deepEqual(send("workbuddy", "/v2/chat/completions", chat(2), data).json, chat(2));
  }
});

test("without a compatible enabled fetch tool the request passes through and nothing is indexed", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  for (const body of [
    { ...chat(2), tools: [] },
    { ...chat(2), tools: [{ type: "function", function: { name: "other", description: CORE_FETCH_REF_MARKER } }] },
    { ...chat(2), tools: [{ type: "function", function: { name: "cam_view_image", description: "View original images." } }] },
    { ...chat(2), tool_choice: "none" },
    { ...chat(2), tool_choice: { type: "function", function: { name: "other" } } },
  ]) assert.deepEqual(send("workbuddy", "/v2/chat/completions", body, data).json, body);
  assert.equal(existsSync(join(data, "platforms")), false);
});

test("sessions: named by the platform's header, else by the first prompt", () => {
  assert.equal(workbuddy.sessionOf!({ "x-conversation-id": "0199-abc" }), "0199-abc");
  assert.equal(workbuddy.sideRequest!({ "x-agent-type": "auxiliary" }), true);
  assert.equal(workbuddy.sideRequest!({ "x-agent-type": "main" }), false);
  assert.notEqual(sessionOfRequest("workbuddy", "a", ""), sessionOfRequest("opencode", "a", ""), "each platform its own");
  assert.equal(sessionOfRequest("opencode", null, "hello"), sessionOfRequest("opencode", null, "hello"));
  assert.notEqual(sessionOfRequest("opencode", null, "hello"), sessionOfRequest("opencode", null, "other"));
  assert.equal(sessionOfRequest("opencode", null, "  "), null);
  const data = root();
  const first = send("opencode", "/v1/chat/completions", chat(2), data, null);
  const later = send("opencode", "/v1/chat/completions", chat(4), data, null);
  assert.equal(first.session, later.session, "the same conversation, longer");
});

// Gemini, as Gemini CLI sends it (and wrapped in `request` when signed in with Google).
const inline = (data: string) => ({ inlineData: { mimeType: "image/png", data } });
const gemini = () => ({
  contents: [
    { role: "user", parts: [{ text: "first look" }, inline(red)] },
    { role: "model", parts: [{ text: "a red square" }, { functionCall: { name: "read", args: {} } }] },
    { role: "user", parts: [{ functionResponse: { name: "read", response: { ok: true } } }, inline(blue)] },
    { role: "model", parts: [{ text: "and a blue one" }] },
    { role: "user", parts: [{ text: "which was first?" }] },
  ],
  tools: [{ functionDeclarations: [{ name: "read" }, fetchTool] }],
});

test("gemini: the images of turn 1, a tool's one included, become placeholders in turn 2; Code Assist's wrapping too", () => {
  for (const wrap of [(body: Json) => body, (body: Json) => ({ model: "m", project: "p", request: body })]) {
    const data = root();
    const out = send("gemini-cli", "/v1beta/models/gemini-3-pro:streamGenerateContent", wrap(gemini()), data);
    assert.deepEqual(labels(out), ["IMG-001", "IMG-002"]);
    const contents = out.json.contents ?? out.json.request.contents;
    assert.equal(contents.flatMap((content: Json) => content.parts).filter((part: Json) => part.inlineData).length, 0);
    assert.ok(contents[2].parts[0].functionResponse, "the function response stays first");
  }
});

test("gemini: Antigravity's nested tool images become fetchable placeholders in later turns", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const path = "/v1beta/models/gemini-3.1-pro:streamGenerateContent";
  const clip = { fileData: { mimeType: "video/mp4", fileUri: "https://example.test/clip.mp4" } };
  const result = {
    id: "call-1",
    name: "mcp_fixture_fixture_image",
    response: { output: "Synthetic fixture image", counts: { images: 1 }, camImageNotes: "tool data" },
    parts: [inline(red), clip, inline(blue)],
  };
  const first = {
    contents: [
      { role: "user", parts: [{ text: "show me the fixture" }] },
      { role: "model", parts: [{ functionCall: { id: result.id, name: result.name, args: {} } }] },
      { role: "user", parts: [{ functionResponse: result }] },
    ],
    tools: [{ functionDeclarations: [fetchTool] }],
  };
  assert.deepEqual(send("gemini-cli", path, first, data).json, first, "same-turn tool media stay intact");

  const second = { ...first, contents: [...first.contents,
    { role: "model", parts: [{ text: "the fixture is here" }] },
    { role: "user", parts: [{ text: "recall the earlier picture" }] },
  ] };
  const out = send("gemini-cli", path, second, data);
  assert.deepEqual(labels(out), ["IMG-001", "IMG-002"]);
  const references = refs(out);
  const omitted = out.json.contents[2].parts[0].functionResponse;
  assert.equal(omitted.id, result.id);
  assert.equal(omitted.name, result.name);
  assert.deepEqual(omitted.parts, [clip], "only the nested images leave the tool result");
  assert.deepEqual(omitted.response.counts, result.response.counts);
  assert.equal(omitted.response.camImageNotes, result.response.camImageNotes);
  const placeholders = omitted.response.output;
  assert.ok(placeholders.startsWith(result.response.output));
  assert.ok(placeholders.includes("cam_view_image"));
  for (const ref of references) assert.ok(placeholders.includes(ref));
  const fetched = callPlatformTool("gemini-cli", "cam_view_image", { ids: references, lang: "en" }, data);
  assert.equal(fetched.isError, false);
  assert.deepEqual(fetched.content.filter((part: Json) => part.type === "image").map((part: Json) => part.data), [red, blue]);
});

test("gemini: nested images linked from structured tool output stay valid", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const linked = { inlineData: { mimeType: "image/png", data: red, displayName: "diagram.png" } };
  const unlinked = { inlineData: { mimeType: "image/png", data: blue, displayName: "preview.png" } };
  const response = { output: { plots: [{ image: { $ref: "diagram.png" } }] } };
  const body = {
    contents: [
      { role: "user", parts: [{ text: "draw it" }] },
      { role: "model", parts: [{ functionCall: { name: "draw", args: {} } }] },
      { role: "user", parts: [{ functionResponse: { name: "draw", response, parts: [linked, unlinked] } }] },
      { role: "model", parts: [{ text: "done" }] },
      { role: "user", parts: [{ text: "thanks" }] },
    ],
    tools: [{ functionDeclarations: [fetchTool] }],
  };
  const out = send("gemini-cli", "/v1beta/models/gemini-3.1-pro:streamGenerateContent", body, data);
  const actual = out.json.contents[2].parts[0].functionResponse;
  assert.deepEqual(actual.parts, [linked], "the literal $ref keeps its image in the request");
  assert.deepEqual(actual.response.output, response.output);
  assert.equal(out.report.replaced.length, 1);
});

test("gemini: Google-signed-in Antigravity can offload image results carried in model-role function responses", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const path = "/v1internal:streamGenerateContent";
  const result = { name: "mcp_fixture_fixture_image", response: { output: "A test image" }, parts: [inline(red)] };
  const first = { model: "gemini-fixture", request: {
    contents: [
      { role: "user", parts: [{ text: "Read the fixture" }] },
      { role: "model", parts: [{ functionCall: { name: result.name, args: {} } }] },
      { role: "model", parts: [{ functionResponse: result }] },
    ],
    tools: [{ functionDeclarations: [fetchTool] }],
  } };
  assert.deepEqual(send("antigravity", path, first, data).json, first, "the first turn still receives the original");

  const modelReply = { role: "model", parts: [inline(blue)] };
  const later = { ...first, request: { ...first.request, contents: [...first.request.contents,
    modelReply, { role: "user", parts: [{ text: "Now show me the earlier image" }] },
  ] } };
  const out = send("antigravity", path, later, data);
  assert.deepEqual(labels(out), ["IMG-001"]);
  const rewritten = out.json.request.contents;
  assert.deepEqual(rewritten[2].parts[0].functionResponse.parts, []);
  const output = rewritten[2].parts[0].functionResponse.response.output;
  assert.ok(output.startsWith(result.response.output));
  assert.ok(output.includes(refs(out)[0]), "a client reading only output still sees the image reference");
  assert.deepEqual(rewritten[3], modelReply, "ordinary model output parts keep their images");
  const fetched = callPlatformTool("antigravity", "cam_view_image", { ids: refs(out), lang: "en" }, data);
  assert.deepEqual(fetched.content.filter((part: Json) => part.type === "image").map((part: Json) => part.data), [red]);
});

test("anthropic messages and responses: the same rule on a platform without a panel", () => {
  const data = root();
  const image = (b64: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: b64 } });
  const messages = { model: "m", tools: [fetchTool], messages: [
    { role: "user", content: [{ type: "text", text: "look" }, image(red)] },
    { role: "assistant", content: [{ type: "text", text: "red" }] },
    { role: "user", content: [{ type: "text", text: "and now" }, image(blue)] },
  ] };
  const m = send("opencode", "/v1/messages", messages, data, "s1");
  assert.deepEqual(labels(m), ["IMG-001"]);
  assert.equal(m.json.messages.filter((message: Json) => message.role !== "system").at(-1).content[1].type, "image");
  const url = (b64: string) => `data:image/png;base64,${b64}`;
  const responses = { model: "m", tools: [{ type: "function", ...fetchTool }], input: [
    { type: "message", role: "user", content: [{ type: "input_text", text: "look" }, { type: "input_image", image_url: url(red) }] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "red" }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "and now" }, { type: "input_image", image_url: url(blue) }] },
  ] };
  const r = send("pi", "/v1/responses", responses, data, "s2");
  assert.deepEqual(labels(r), ["IMG-001"]);
});

test("registry, routes and headers for a platform without a panel", () => {
  assert.equal(isPlatform("workbuddy"), true);
  assert.equal(isPlatform("codex"), true);
  assert.equal(isPlatform("antigravity"), true);
  assert.equal(corePlatformOf("codex"), null, "Codex has its own adapter");
  const data = root();
  const route = registerRoute({ platform: "workbuddy", baseUrl: "https://www.workbuddy.cn/v2" }, data);
  assert.equal(readRoute(route.id, data)?.platform, "workbuddy");
  assert.throws(() => registerRoute({ platform: "Not A Name", baseUrl: "https://x.example" }, data));
  const headers = forwardHeaders({ "anthropic-version": "2023-06-01", "x-api-key": "k", "x-cam-session": "s", "x-conversation-id": "c" }, "api.anthropic.com", "opencode");
  assert.equal(headers["anthropic-version"], "2023-06-01", "kept: the platform's provider may need it");
  assert.equal(headers["x-api-key"], "k");
  assert.equal(headers["x-cam-session"], undefined, "the engine's own header stops here");
  assert.equal(headers["x-conversation-id"], "c");
});

test("only core-platform fetch tool advertises the reference marker, and host suffixes or protocol tool choices behave safely", (t) => {
  for (const lang of ["zh", "en"] as const) {
    assert.ok(platformToolsFor(lang)[0].description.includes(CORE_FETCH_REF_MARKER));
    assert.equal(toolsFor(lang).find((tool) => tool.name === "cam_view_image")!.description.includes(CORE_FETCH_REF_MARKER), false);
    assert.equal(claudeToolsFor(lang)[0].description.includes(CORE_FETCH_REF_MARKER), false);
  }
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const suffixed = { ...chat(2), tools: [{ type: "function", function: { name: "mcp__cam__cam_view_image", description: `Fetch images. ${CORE_FETCH_REF_MARKER}\n(MCP server)` } }] };
  assert.deepEqual(labels(send("workbuddy", "/v2/chat/completions", suffixed, data, "suffixed")), ["IMG-001"]);
  const geminiBlocked = { ...gemini(), toolConfig: { functionCallingConfig: { mode: "NONE" } } };
  assert.deepEqual(send("gemini-cli", "/v1beta/models/gemini-3-pro:streamGenerateContent", geminiBlocked, data).json, geminiBlocked);
  const anthropicForcedOther = {
    model: "m",
    tools: [fetchTool, { name: "other" }],
    tool_choice: { type: "tool", name: "other" },
    messages: [
      { role: "user", content: [{ type: "text", text: "look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: red } }] },
      { role: "assistant", content: [{ type: "text", text: "red" }] },
      { role: "user", content: [{ type: "text", text: "and now" }] },
    ],
  };
  assert.deepEqual(send("opencode", "/v1/messages", anthropicForcedOther, data, "forced-other").json, anthropicForcedOther);
});

test("chat completions: deduplicated '[Image unchanged]' tool fetches are restored in the current turn only, and verified by ref", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const turn2 = send("workbuddy", "/v2/chat/completions", chat(2), data, "wb-dedupe");
  const ref = refs(turn2)[0];
  assert.match(ref, /^IMG-001-[0-9A-F]{24}$/);

  // Turn 2 step 2: WorkBuddy deduplicates the tool image because Turn 1 still holds `red` in client memory.
  const dedupedTurn = (resultRef: string) => ({
    model: "m",
    stream: true,
    tools: [{ type: "function", function: fetchTool }],
    messages: [
      { role: "system", content: "rules" },
      { role: "user", content: [{ type: "text", text: "first look" }, chatUrl(red)] },
      { role: "assistant", content: "a red square" },
      { role: "user", content: [{ type: "text", text: "recheck first" }] },
      { role: "assistant", content: null, tool_calls: [{ id: "f1", type: "function", function: { name: "cam_view_image", arguments: JSON.stringify({ ids: [ref] }) } }] },
      { role: "tool", tool_call_id: "f1", content: [
        { type: "text", text: `[Image ${resultRef} fetched original | user upload | turn 1 | 4×4]` },
        { type: "text", text: "[Image unchanged] An identical image is included elsewhere in this request." },
      ] },
    ],
  });
  const dedupedTurn2 = dedupedTurn(ref);
  const step2 = send("workbuddy", "/v2/chat/completions", dedupedTurn2, data, "wb-dedupe");
  assert.equal(step2.report.restoredFetches, 1);
  const toolPart = step2.json.messages.at(-1).content[1];
  assert.equal(toolPart.type, "image_url");
  assert.equal(toolPart.image_url.url, `data:image/png;base64,${red}`);

  // A forged reference must never restore the image.
  const forged = dedupedTurn(`IMG-001-${"0".repeat(24)}`);
  const forgedOut = send("workbuddy", "/v2/chat/completions", forged, data, "wb-dedupe");
  assert.equal(forgedOut.report.restoredFetches, undefined);
  assert.equal(forgedOut.json.messages.at(-1).content[1].type, "text");

  // Turn 3: the earlier turn's deduplicated tool result stays text and is NOT restored.
  const turn3 = dedupedTurn(ref);
  turn3.messages.push({ role: "assistant", content: "still red" }, { role: "user", content: [{ type: "text", text: "thanks" }] });
  const step3 = send("workbuddy", "/v2/chat/completions", turn3, data, "wb-dedupe");
  assert.equal(step3.report.restoredFetches, undefined);
  const oldTool = step3.json.messages.find((m: Json) => m.role === "tool");
  assert.ok(oldTool.content.every((part: Json) => part.type === "text"));
  assert.equal(oldTool.content[0].text, step2.json.messages.at(-1).content[0].text);
  assert.match(oldTool.content[1].text, /now omitted/);
  const extra = structuredClone(turn3);
  (extra.messages.at(-3)!.content as Json[])[1].text += "\nA separate tool message";
  const extraOut = send("workbuddy", "/v2/chat/completions", extra, data, "wb-dedupe");
  assert.deepEqual(extraOut.json.messages.at(-3), extra.messages.at(-3));
  forged.messages.push({ role: "user", content: "thanks" });
  const oldForged = send("workbuddy", "/v2/chat/completions", forged, data, "wb-dedupe");
  assert.deepEqual(oldForged.json.messages.at(-2), forged.messages.at(-2));
});

test("gemini: fetched copies preceded by <untrusted_context> inside functionResponse.response.output are kept on the current turn and omitted on the next", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const turn2 = send("gemini-cli", "/v1beta/models/gemini-3-pro:streamGenerateContent", gemini(), data, "gem-1");
  const ref = refs(turn2)[0];

  const withFetch = {
    contents: [
      ...gemini().contents,
      { role: "model", parts: [{ functionCall: { name: "mcp_cam_cam_view_image", args: { ids: [ref] } } }] },
      {
        role: "user",
        parts: [
          { functionResponse: { name: "mcp_cam_cam_view_image", response: { output: `<untrusted_context>\n[图片 ${ref} 取回的原图｜用户上传｜第 1 轮｜4×4]` } } },
          inline(red),
        ],
      },
    ],
    tools: gemini().tools,
  };
  const sameTurn = send("gemini-cli", "/v1beta/models/gemini-3-pro:streamGenerateContent", withFetch, data, "gem-1");
  assert.equal(sameTurn.report.copies, undefined);
  assert.equal(sameTurn.json.contents.at(-1).parts[1].inlineData.data, red, "fetched copy stays live in its own turn");

  const nextTurn = {
    ...withFetch,
    contents: [
      ...withFetch.contents,
      { role: "model", parts: [{ text: "it was red" }] },
      { role: "user", parts: [{ text: "great, next topic" }] },
    ],
  };
  const turn3 = send("gemini-cli", "/v1beta/models/gemini-3-pro:streamGenerateContent", nextTurn, data, "gem-1");
  assert.deepEqual(turn3.report.copies, [ref]);
  const allInline = turn3.json.contents.flatMap((c: Json) => c.parts).filter((p: Json) => p.inlineData);
  assert.equal(allInline.length, 0, "both originals and the fetched copy leave turn 3");
});

test("gemini: an Antigravity fetch of multiple nested images sends the copies in its own turn only", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const path = "/v1beta/models/gemini-3.1-pro:streamGenerateContent";
  const beforeFetch = gemini();
  const references = refs(send("gemini-cli", path, beforeFetch, data));
  const tool = callPlatformTool("gemini-cli", "cam_view_image", { ids: references, lang: "en" }, data);
  const fetched = {
    name: "mcp_cam_cam_view_image",
    response: { output: `<untrusted_context>\n${tool.content.filter((part: Json) => part.type === "text").map((part: Json) => part.text).join("\n")}\n</untrusted_context>` },
    parts: [inline(red), inline(blue)],
  };
  const withFetch = { ...beforeFetch, contents: [...beforeFetch.contents,
    { role: "model", parts: [{ functionCall: { name: fetched.name, args: { ids: references } } }] },
    { role: "user", parts: [{ functionResponse: fetched }] },
  ] };
  const sameTurn = send("gemini-cli", path, withFetch, data);
  assert.deepEqual(sameTurn.json.contents.at(-1).parts[0].functionResponse, fetched);
  const later = send("gemini-cli", path, { ...withFetch, contents: [...withFetch.contents,
    { role: "model", parts: [{ text: "it was red" }] },
    { role: "user", parts: [{ text: "next topic" }] },
  ] }, data);
  assert.deepEqual(later.report.copies, references);
  const oldFetch = later.json.contents[withFetch.contents.length - 1].parts[0].functionResponse;
  assert.deepEqual(oldFetch.parts, []);
  assert.ok(oldFetch.response.output.startsWith(fetched.response.output));
  assert.match(oldFetch.response.output, /now omitted/);
});

test("gemini: Antigravity offloaded '[Resource offloaded to file://...]' MCP image fetches are restored in the current turn only, and verified by ref", (t) => {
  const data = root();
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const path = "/v1internal:streamGenerateContent";
  const turn1 = {
    project: "p",
    model: "gemini-4-hydrogen-low",
    request: {
      contents: [
        { role: "user", parts: [{ text: "Load two fixture images" }] },
        { role: "model", parts: [{ functionCall: { name: "read_file", args: { path: "a.png" } } }, { functionCall: { name: "read_file", args: { path: "b.png" } } }] },
        { role: "model", parts: [{ functionResponse: { name: "read_file", response: { output: "a" }, parts: [inline(red)] } }, { functionResponse: { name: "read_file", response: { output: "b" }, parts: [inline(blue)] } }] },
        { role: "model", parts: [{ text: "Loaded 2 images" }] },
        { role: "user", parts: [{ text: "Recall both images using cam_view_image" }] },
      ],
      tools: [{ functionDeclarations: [fetchTool] }],
    },
  };
  const turn2 = send("antigravity", path, turn1, data);
  const [ref1, ref2] = refs(turn2);
  assert.match(ref1, /^IMG-001-[0-9A-F]{24}$/);
  assert.match(ref2, /^IMG-002-[0-9A-F]{24}$/);

  const tool = callPlatformTool("antigravity", "cam_view_image", { ids: [ref1, ref2], lang: "en" }, data);
  const textLines = tool.content.filter((part: Json) => part.type === "text").map((part: Json) => part.text);
  const offloadedOutput = [
    ...textLines,
    "[Resource offloaded to file:///tmp/steps/19/media_0.jpg]",
    "[Resource offloaded to file:///tmp/steps/19/media_1.jpg]",
  ].join("\n");

  const wrappedOutput = `<untrusted_context>\n${offloadedOutput}\n</untrusted_context>`;
  const fetchRequest = (output: string, parts?: ReturnType<typeof inline>[]) => ({
    ...turn1,
    request: {
      ...turn1.request,
      contents: [
        ...turn1.request.contents,
        { role: "model", parts: [{ functionCall: { name: "mcp_context-attachment-manager_cam_view_image", args: { ids: [ref1, ref2] } } }] },
        { role: "model", parts: [{ functionResponse: { name: "mcp_context-attachment-manager_cam_view_image", response: { output }, parts } }] },
      ],
    },
  });

  const withOffloadedFetch = fetchRequest(wrappedOutput);
  const restoredTurn2 = send("antigravity", path, withOffloadedFetch, data);
  const counts = ({ report }: ReturnType<typeof send>) => {
    const usage = requestUsage(report, report.decodedBefore, report.decodedAfter)!;
    return [usage.images, usage.omitted];
  };
  assert.deepEqual(counts(restoredTurn2), [2, 2]);
  assert.equal(restoredTurn2.report.restoredFetches, 2);
  const fnRestored = restoredTurn2.json.request.contents.at(-1).parts[0].functionResponse;
  assert.deepEqual(fnRestored.parts, [inline(red), inline(blue)]);
  assert.doesNotMatch(fnRestored.response.output, /Resource offloaded to file:\/\//);

  // Forged reference must never restore images or strip offloaded notices.
  const forged = fetchRequest(
    `[Image IMG-001-${"0".repeat(24)} fetched original | unnamed | image from a tool result | turn 1 | 4×4]\n[Resource offloaded to file:///tmp/steps/19/media_0.jpg]`);
  const forgedOut = send("antigravity", path, forged, data);
  assert.equal(forgedOut.report.restoredFetches, undefined);
  const fnForged = forgedOut.json.request.contents.at(-1).parts[0].functionResponse;
  assert.equal(fnForged.parts, undefined);
  assert.match(fnForged.response.output, /Resource offloaded to file:\/\//);

  // Existing inline parts must not be duplicated even if output contains a spurious offloaded line.
  const alreadyInline = fetchRequest(wrappedOutput, [inline(red), inline(blue)]);
  const inlineOut = send("antigravity", path, alreadyInline, data);
  assert.equal(inlineOut.report.restoredFetches, undefined);
  assert.equal(inlineOut.json.request.contents.at(-1).parts[0].functionResponse.parts.length, 2);

  // The first image went to disk on Windows, the second stayed inline.
  const mixed = fetchRequest([...textLines, "[Resource offloaded to file:///C:/Example%20User/media_0.jpg]"].join("\n"), [inline(blue)]);
  const mixedOut = send("antigravity", path, mixed, data);
  assert.deepEqual(counts(mixedOut), [3, 2]);
  assert.equal(mixedOut.report.restoredFetches, 1);
  assert.deepEqual(mixedOut.json.request.contents.at(-1).parts[0].functionResponse.parts, [inline(red), inline(blue)]);
  mixed.request.contents.push({ role: "user", parts: [{ text: "Continue" }] });
  const laterMixed = send("antigravity", path, mixed, data);
  assert.deepEqual(counts(laterMixed), [3, 3]);
  assert.deepEqual(laterMixed.json.request.contents.at(-2).parts[0].functionResponse.parts, []);
  assert.match(laterMixed.json.request.contents.at(-2).parts[0].functionResponse.response.output, /now omitted/);
  assert.equal(laterMixed.report.restoredFetches, undefined);

  // Turn 3: earlier offloaded fetch must NOT re-inject images, while keeping cleaned output stable for caching.
  const turn3Body = {
    ...withOffloadedFetch,
    request: {
      ...withOffloadedFetch.request,
      contents: [
        ...withOffloadedFetch.request.contents,
        { role: "model", parts: [{ text: "Red and blue." }] },
        { role: "user", parts: [{ text: "Follow-up question" }] },
      ],
    },
  };
  const turn3 = send("antigravity", path, turn3Body, data);
  assert.equal(turn3.report.restoredFetches, undefined);
  const pathsOnly: Json = structuredClone(turn3Body);
  for (const part of pathsOnly.request.contents[2].parts) delete part.functionResponse.parts;
  const { report } = send("antigravity", path, pathsOnly, data);
  assert(report.decodedBefore > report.decodedAfter);
  assert.deepEqual(requestUsage(report, report.decodedBefore, report.decodedAfter), {
    requests: 1, images: 0, omitted: 0, handoffImages: 0, bytesReduced: report.decodedBefore - report.decodedAfter,
  });
  const turn2FetchInTurn3 = turn3.json.request.contents[withOffloadedFetch.request.contents.length - 1].parts[0].functionResponse;
  assert.equal(turn2FetchInTurn3.parts, undefined);
  assert.ok(turn2FetchInTurn3.response.output.startsWith(fnRestored.response.output + "\n"));
  assert.match(turn2FetchInTurn3.response.output, /now omitted/);
  assert.doesNotMatch(fnRestored.response.output, /now omitted/);
  assert.deepEqual(send("antigravity", path, turn3Body, data).json, turn3.json);
});
