// Real proxy lifecycle with a synthetic TLS replacement confined to loopback.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";
import { ANTIGRAVITY_GOOGLE_ENDPOINT } from "../../plugin/src/core/routes.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { text, transcript, usualRequest, usualSession } from "./claude-fixtures.ts";
import { engineTestPort } from "./proxy-test-ports.ts";

type Row = Record<string, any>;

test("platform usage requires a single completed delivery and discloses only protocol counts", { timeout: 25000 }, async t => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-platform-usage-"));
  const root = tmp.path, port = await engineTestPort("provider");
  const upstream = http.createServer();
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const child = spawn(process.execPath, [join(import.meta.dirname, "proxy-http-fixture.ts")], {
    cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: {
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: root, HOME: root, USERPROFILE: root,
      LOCALAPPDATA: root, APPDATA: root, TMP: root, TEMP: root, TMPDIR: root, NO_PROXY: "*",
      CAM_DATA_DIR: root, CODEX_HOME: root, CODEX_SQLITE_HOME: root, CLAUDE_CONFIG_DIR: join(root, "claude"), GEMINI_HOME: root,
      CAM_AUTO_UPDATE: "0", CAM_UPSTREAM_H2: "0", CAM_TEST_PROXY_PORT: String(port), CAM_TEST_ENGINE_ARGS: "--test-no-workers",
      CAM_TEST_UPSTREAM_PORT: String((upstream.address() as { port: number }).port),
    },
  });
  const exit = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exit;
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    tmp.remove();
  });
  let output = "";
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => reject(new Error("test proxy exited: " + output)));
    child.stderr.on("data", data => { output += data; });
    child.stdout.on("data", data => {
      output += data;
      if (output.includes(`http://127.0.0.1:${port}/`)) resolve();
    });
  });

  function post(path: string, body: object, headers: Record<string, string>) {
    const req = http.request({ host: "127.0.0.1", port: path.startsWith("/__cam/routes/") ? port + 1 : port,
      path, method: "POST", agent: false, headers: { "content-type": "application/json", ...headers } });
    const response = once(req, "response");
    req.end(JSON.stringify(body));
    return response.then(([res]) => res as http.IncomingMessage);
  }
  async function route(platform: string, baseUrl = "https://private-upstream.example") {
    const res = await post("/__cam/routes", { platform, baseUrl }, { "x-cam-panel": "1" });
    const bytes = await buffer(res);
    assert.equal(res.statusCode, 200, bytes.toString());
    return new URL(JSON.parse(bytes.toString()).baseUrl).pathname;
  }
  let requests = 0;
  async function reply(path: string, body: object, value: object | string, headers: Record<string, string> = {},
    mode: "ok" | "cut" | "failed" | "signature" = "ok") {
    requests++;
    const status = mode === "failed" ? 503 : 200;
    const stream = typeof value === "string";
    const bytes = Buffer.from(stream ? value : JSON.stringify(value));
    let cut!: () => void;
    const send = async (req: http.IncomingMessage, res: http.ServerResponse) => {
      await buffer(req);
      assert.equal(req.headers["accept-encoding"], "gzip, br");
      res.writeHead(status, { "content-type": stream ? "text/event-stream" : "application/json" });
      if (mode === "cut") {
        cut = () => res.destroy();
        res.write(bytes);
      } else res.end(bytes);
    };
    if (mode === "signature") upstream.once("request", async (req, res) => {
      await buffer(req);
      upstream.once("request", send);
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid signature in thinking block" } }));
    });
    else upstream.once("request", send);
    const res = await post(path, body, { "accept-encoding": "gzip, br", "x-cam-session": "private-session", ...headers });
    assert.equal(res.statusCode, status);
    if (mode === "cut") {
      let received = 0;
      res.on("data", chunk => { if ((received += chunk.length) === bytes.length) cut(); });
      await assert.rejects(buffer(res), /aborted|reset|premature close/i);
      assert.equal(received, bytes.length);
    } else assert.deepEqual(await buffer(res), bytes);
  }
  const tool = { name: "cam_view_image", description: CORE_FETCH_REF_MARKER };
  const prompt = "private-prompt";
  const messages = [{ role: "user", content: prompt }];
  const chat = { messages, tools: [{ type: "function", function: tool }] };
  const chatAnswer = { object: "chat.completion", choices: [{ finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0 } } };
  const path = await route("workbuddy") + "/chat/completions";
  await reply(path, chat, chatAnswer);
  await reply(path, chat, chatAnswer, { "x-agent-type": "auxiliary" });
  await reply(path, { messages }, chatAnswer);
  await reply(path, chat, chatAnswer, {}, "failed");
  await reply(await route("opencode") + "/v1/responses", { input: messages, tools: [{ type: "function", ...tool }] },
    { object: "response", status: "completed", id: "private-id", usage: { input_tokens: 200 } });
  const answer = { type: "message", role: "assistant", stop_reason: "end_turn",
    usage: { input_tokens: 30, cache_read_input_tokens: 240, cache_creation_input_tokens: 30, output_tokens: 3 } };
  await reply(await route("pi") + "/v1/messages", { messages, tools: [tool] }, answer);
  const gemini = { contents: [{ role: "user", parts: [{ text: prompt }] }], tools: [{ functionDeclarations: [tool] }] };
  const generated = { responseId: "private-id", candidates: [{ finishReason: "STOP", content: { parts: [{ text: "private-answer" }] } }],
    usageMetadata: { promptTokenCount: 400, cachedContentTokenCount: 365, candidatesTokenCount: 4 } };
  await reply(await route("gemini-cli") + "/v1beta/models/test:generateContent", gemini, generated);
  const app = await route("antigravity", ANTIGRAVITY_GOOGLE_ENDPOINT) + "/v1internal:streamGenerateContent?alt=sse";
  const event = "data: " + JSON.stringify({ response: generated }) + "\n\n";
  await reply(app, { request: gemini }, event, {}, "cut");
  await reply(app, { request: gemini }, event + event);
  await reply(app, { request: gemini }, event);

  const session = "21111111-2222-4333-8444-123456789012";
  const project = join(root, "claude", "projects", "P");
  mkdirSync(project, { recursive: true });
  const tr = transcript();
  tr.prompt([text(prompt)]);
  writeFileSync(join(project, session + ".jsonl"), tr.records.map(r => JSON.stringify(r)).join("\n") + "\n");
  writeSelection({ threadId: session, auto: true, autoSince: "2026-01-01T00:00:00Z", unchecked: {} }, join(root, "claude", "selection"));
  const official = await route("claude", "https://api.anthropic.com") + "/v1/messages";
  const headers = { authorization: "Bearer sk-ant-oat01-private-token", "x-claude-code-session-id": session };
  const claude = { messages, tools: [{ name: "Read" }], model: "claude-offline" };
  await reply(await route("claude") + "/v1/messages", claude, answer, headers);
  await reply(official, claude, answer, { ...headers, "x-api-key": "private-key" });
  await reply(official, { messages }, answer, headers);
  await reply(official, claude, answer, { ...headers, "x-claude-code-agent-id": "child" });
  // Neither the retried success nor a later first attempt in strict signature
  // mode can be treated as an ordinary cache observation.
  const signed = "21111111-2222-4333-8444-123456789013";
  const signedHeaders = { ...headers, "x-claude-code-session-id": signed };
  const signedBody = { ...claude, messages: usualRequest() };
  writeFileSync(join(project, signed + ".jsonl"), usualSession().t.records.map(r => JSON.stringify(r)).join("\n") + "\n");
  writeSelection({ threadId: signed, auto: true, autoSince: "2026-01-01T00:00:00Z", unchecked: {} }, join(root, "claude", "selection"));
  await reply(official, signedBody, answer, signedHeaders, "signature");
  await reply(official, signedBody, answer, signedHeaders);
  await reply(official, claude, answer, headers);
  await reply("/v1/messages", claude, answer, headers);

  const dir = join(root, "proxy");
  let rows: Row[] = [];
  for (let i = 0; i < 100; i++) {
    rows = readdirSync(dir).filter(name => name.endsWith(".jsonl")).flatMap(name =>
      readFileSync(join(dir, name), "utf8").split("\n").slice(0, -1).map(line => JSON.parse(line)));
    if (rows.filter(row => row.method === "POST").length >= requests && rows.filter(row => row.event === "platform-usage").length >= 7) break;
    await delay(10);
  }
  assert(!rows.some(row => row.event === "codex-usage"));
  const strict = rows.filter(row => row.claudeSessionId === signed);
  assert.equal(strict.length, 2);
  assert.equal(strict[0].rewrite.retry, "thinking-signature");
  assert(strict[1].rewrite.thinking);
  const samples = rows.filter(row => row.event === "platform-usage");
  assert.equal(new Set(samples.map(row => row.id)).size, samples.length);
  const counts = { inputTokens: 300, cachedTokens: 240, cacheWriteTokens: 30, outputTokens: 3 };
  const geminiCounts = { format: "gemini", inputTokens: 400, cachedTokens: 365, outputTokens: 4 };
  assert.deepEqual(samples.map(({ at, id, engineId, transport, event, ...sample }) => {
    assert(Number.isFinite(Date.parse(at)));
    assert.equal(transport, "http");
    assert.equal(typeof engineId, "string");
    const request = rows.find(row => row.method === "POST" && row.id === id && row.engineId === engineId);
    assert.equal(request?.status, 200);
    assert.equal(request?.error, null);
    return sample;
  }), [
    { platform: "workbuddy", format: "openai-chat", inputTokens: 100, cachedTokens: 0, outputTokens: 10 },
    { platform: "opencode", format: "openai-responses", inputTokens: 200 },
    { platform: "pi", format: "anthropic-messages", ...counts },
    { platform: "gemini-cli", ...geminiCounts }, { platform: "antigravity", ...geminiCounts },
    { platform: "claude", format: "anthropic-messages", ...counts },
    { platform: "claude", format: "anthropic-messages", ...counts },
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /private-/);
});
