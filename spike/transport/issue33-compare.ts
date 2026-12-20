// Opt-in paired trial. Use only the local synthetic fixture below. The app-server
// client can check thread-bound tool state. The production HTTP proxy cannot.
// node spike/transport/issue33-compare.ts --live 1 keep after
// node spike/transport/issue33-compare.ts --live 1 --text after keep
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { AppServer } from "../src/appserver.ts";
import { png, runTurn, text } from "../src/testkit.ts";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { requestIdentity, rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { canFetch } from "../../plugin/src/adapters/codex/generated.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { encodeBodyAsync, outboundProxy, parseBody } from "../../plugin/src/core/engine/transport.ts";
import { closeConnections, sendUpstream } from "../../plugin/src/core/engine/upstream.ts";
import { forwardHeaders, routeOf } from "../../plugin/src/proxy.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";

type Json = Record<string, any>;
const [flag, seedText, ...arms] = process.argv.slice(2);
const textOnly = arms[0] === "--text";
if (textOnly) arms.shift();
const seed = Number(seedText);
assert(flag === "--live" && Number.isSafeInteger(seed) && seed > 0 && seed < 256);
assert(arms.length && arms.every(a => ["keep", "before", "after"].includes(a)));
const model = "gpt-6.2-sol", cli = findCodexCli();
assert(cli && (!process.env.CAM_TEST_EFFORT || process.env.CAM_TEST_EFFORT === "low"));
const catalogue = JSON.parse(readFileSync(join(codexHome(), "models_cache.json"), "utf8"));
assert(catalogue.models.some((m: Json) => m.slug === model));
const host = "chatgpt.com", path = "/backend-api/codex/responses";
const target = { host, port: 443, secure: true, via: outboundProxy(process.env, undefined, host) };
const parent = resolve(import.meta.dirname, textOnly ? "../../local/issue33-compare-text" : "../../local/issue33-compare");
mkdirSync(parent, { recursive: true });
const expected = textOnly ? "frame+1" : Array.from({ length: 8 }, (_, i) => (seed >> i) & 1 ? "R" : "G").join("");
function card(left: boolean) {
  let state = seed * 53193;
  const random = () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return 190 + (state & 63);
  };
  const data = png(810, 810, (x, y) => {
    if (x > 150 && x < 640 && y > 190 && y < 590 && !(y > 350 && y < 430 && (left ? x < 240 : x > 550))) return [5, 45, 190];
    if (y >= 660 && y < 714 && x >= 70 && x < 750 && (x - 70) % 85 < 54)
      return ((left ? seed : seed ^ 255) >> Math.floor((x - 70) / 85)) & 1 ? [222, 14, 10] : [2, 151, 10];
    return [random(), random(), random()];
  });
  return { type: "input_image", image_url: "data:image/png;base64," + data.toString("base64") };
}
const cards = [card(false), card(true)];
// Prefix 47 completed steps. Step 18 is one batch containing two generated images.
// No model generation service is called. Only the fixture bytes are transmitted.
const prefix = Array.from({ length: 47 }, (_, i) => {
  const call_id = "call_render_" + i;
  const input = i === 17 ? "generatedImage(await tools.image_gen__imagegen({}))" : "text(" + (i + 1) + ")";
  const output = i === 17 ? cards : [{ type: "input_text", text: "Completed render step " + (i + 1) }];
  return [{ type: "custom_tool_call", name: "exec", namespace: "functions", input, call_id },
    { type: "custom_tool_call_output", output, call_id }];
}).flat();
const question = textOnly
  ? "Complete this JavaScript render loop: let frame=0; while(frame<30){frame=EXPR;} Replace EXPR to increment frame by one. Answer only the replacement expression using + with no spaces or formatting."
  : "On the card with a notch on the LEFT of the blue rectangle, what is the exact color sequence of the eight squares at the bottom? Verify visually. Answer only with the sequence from left to right, R for red and G for green.";

async function trial(arm: string) {
  const dir = mkdtempSync(join(parent, arm + "-"));
  console.log("Trial", dir.split(/[\\/]/).at(-1));
  const home = join(dir, "home"), sessions = join(home, "sessions"), data = join(dir, "data");
  const selections = join(data, "selection"), work = join(dir, "work");
  mkdirSync(sessions, { recursive: true });
  mkdirSync(work);
  const env = { CODEX_HOME: home, CAM_DATA_DIR: data, CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CAM_LANG: "en" };
  process.env.CAM_LANG = "en";
  const rows: Json[] = [];
  let threadId = "", turnId = "", previousItems = 0, stages = 0;
  let app: AppServer;
  const relay = createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
    if (req.method === "GET" && req.url?.startsWith("/backend-api/codex/models")) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ models: catalogue.models }));
      return;
    }
    if (req.method !== "POST" || req.url !== path || routeOf(path, req.headers)?.host !== host) {
      res.writeHead(404).end(); return;
    }
    try {
      const ident = requestIdentity(req.headers);
      assert(threadId && threadId === ident.threadId && ident.turnId && (!turnId || turnId === ident.turnId));
      turnId = ident.turnId;
      assert(rows.length < 9, "unexpected loop");
      const enc = req.headers["content-encoding"];
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const json = parseBody(Buffer.concat(chunks), enc).parsed?.json;
      assert(json?.model === model && json.reasoning?.effort === "low" && !json.previous_response_id);
      const input: Json[] = json.input;
      const start = input.findIndex(i => i.type === "message" && i.role === "user" && JSON.stringify(i.content).includes("Trial render"));
      assert(start >= 0, "fixture prompt missing");
      input.splice(start + 1, 0, ...prefix);
      const file = join(sessions, "rollout-2026-12-14T00-00-00-" + threadId + ".jsonl");
      const record = (type: string, payload: Json) => JSON.stringify({ type, payload }) + "\n";
      if (!previousItems) writeFileSync(file, record("session_meta", { id: threadId, source: "cli", thread_source: "user" }) +
        record("event_msg", { type: "task_started", turn_id: turnId }) +
        record("turn_context", { turn_id: turnId, disabled_plugin_ids: [] }));
      appendFileSync(file, input.slice(previousItems).map(i => record("response_item", i)).join(""));
      previousItems = input.length;
      // Only the experiment owns this app-server. Check all pages on every call.
      const started = performance.now();
      let cursor: string | null = null, available = false;
      do {
        const status: Json = await app.request("mcpServerStatus/list", { threadId, cursor }, 10000);
        available ||= status.data.some((s: Json) => s.name === "codex_attachment_manager" && s.tools?.cam_view_image);
        cursor = status.nextCursor;
      } while (cursor);
      if (!rows.length) console.log({ available, entry: canFetch(json), additional: input.filter(i => i.type === "additional_tools")
        .flatMap(i => i.tools?.map((t: Json) => [t.type, t.name, t.tools?.map((x: Json) => x.name)])) });
      assert(available && canFetch(json), "tool not available");
      const t = performance.now();
      const { report } = rewriteCodexInput({ json, text: JSON.stringify(input) }, threadId, sessions, selections, turnId, null,
        arm === "keep" ? undefined : { threadId, turnId, available, checkingCompaction: false, interval: 32,
          anchor: arm === "before" ? "before" : "after" });
      assert(!report.skipped && !report.historyUnavailable);
      const wire = await encodeBodyAsync(Buffer.from(JSON.stringify(json)), enc);
      const row: Json = { stages, images: findImages(json.input).length, omitted: report.replaced?.length,
        bytes: wire.length, statusMs: Math.round(t - started), localMs: Math.round(performance.now() - t) };
      rows.push(row);
      const headers = forwardHeaders(req.headers, host);
      headers["content-length"] = String(wire.length);
      const answer = await sendUpstream(target, { method: "POST", path, headers, body: wire }, AbortSignal.timeout(90000));
      row.status = answer.status;
      row.ttfb = Math.round(performance.now() - t);
      res.writeHead(answer.status, answer.headers);
      res.on("close", () => { if (!res.writableFinished) answer.cancel(); });
      answer.body.on("error", () => res.destroy()).pipe(res);
    } catch (e) {
      console.error(String(e).slice(0, 200));
      if (!res.headersSent) res.writeHead(400);
      res.end("fixture error");
    }
  });
  relay.on("upgrade", (_, socket) => socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"));
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const addr = relay.address();
  assert(addr && typeof addr === "object");
  const overrides = [
    'openai_base_url="http://localhost:' + addr.port + '/backend-api/codex"', "features.respect_system_proxy=true",
    "notify=[]", 'web_search="disabled"', 'model_reasoning_effort="low"', "features.shell_tool=false",
    "features.multi_agent=false", "features.image_generation=false",
    ...["node_repl", "blender", "codegraph", "drawio"].map(k => "mcp_servers." + k + ".enabled=false"),
    ...["computer-use@openai-bundled", "unified-computer-use@openai-bundled", "chrome@openai-bundled",
      "browser@openai-bundled", "libtv@libtv", "codex-app-tools@openai-bundled", "codex-attachment-manager@codex-attachment-manager"]
      .map(k => "plugins." + k + ".enabled=false"),
    "mcp_servers.codex_attachment_manager.command=" + JSON.stringify(process.execPath),
    "mcp_servers.codex_attachment_manager.args=" + JSON.stringify([resolve(import.meta.dirname, "../../plugin/src/plugin-server.ts")]),
    "mcp_servers.codex_attachment_manager.env={ " + Object.entries(env).map(([k, v]) => k + "=" + JSON.stringify(v)).join(", ") + " }",
    'mcp_servers.codex_attachment_manager.default_tools_approval_mode="approve"',
  ];
  app = new AppServer(cli!, overrides.flatMap(o => ["-c", o]), { CAM_DATA_DIR: data, CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0",
    NO_PROXY: undefined, no_proxy: undefined, CODEX_THREAD_ID: undefined, CODEX_SESSION_ID: undefined, CODEX_APP_TOOLS_PIPE_PATH: undefined },
    join(dir, "app.log"), (method, p) => {
      if (method !== "item/tool/call" || p.tool !== "read_stage") return;
      return { success: true, contentItems: [{ type: "inputText", text: ++stages < 3 ? "Progress. Call read_stage again." : "DONE. " + question }] };
    });
  try {
    await app.initialize({ experimentalApi: true });
    const thread = await app.request("thread/start", { model, cwd: work, sandbox: "read-only", ephemeral: true,
      approvalPolicy: "never", environments: [], baseInstructions: "Local synthetic test " + randomUUID() +
        ". Use local tools as needed. Do not access external services or use shell commands. Follow the requested answer format.",
      dynamicTools: [{ type: "function", name: "read_stage", description: "Read next test instruction, once per action.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false } }] });
    assert.equal(thread.model, model);
    threadId = thread.thread.id;
    writeSelection({ threadId, auto: true, autoSince: new Date().toISOString(), unchecked: {} }, selections);
    const result = await runTurn(app, threadId, [text("Trial render. The first 47 render steps are precomputed, including two cards. After those, call read_stage exactly once per separate tool round trip until DONE, then answer its question. No loops, no parallel calls. Do not describe the cards before DONE.")], 150000);
    const usage = app.notifications.filter(n => n.method === "thread/tokenUsage/updated" && n.params.turnId === result.turnId)
      .map(n => n.params.tokenUsage.last);
    const log = join(data, "plugin-server.jsonl");
    const fetched = readdirSync(data).includes("plugin-server.jsonl") ? readFileSync(log, "utf8").trim().split("\n")
      .map(l => JSON.parse(l)).filter(e => e.event === "fetch" && e.threadId === threadId).map(e => e.found) : [];
    // A disconnected stream can cost an extra upload without a usage notification.
    // Keep every transport attempt. Never assign subsequent usage to a failed one.
    const meters = usage.map(u => ({ input: u?.inputTokens, cached: u?.cachedInputTokens }));
    if (rows.length === usage.length) rows.forEach((r, i) => Object.assign(r, meters[i]));
    const last = result.reply.trim().split(/\s+/).at(-1) ?? "";
    const summary = { arm, seed, textOnly, model, status: result.status, stages, ms: result.ms, rows, fetched, meters,
      answer: /^(?:[RG]{1,16}|frame\+1)$/.test(last) ? last : null, correct: last === expected };
    writeFileSync(join(dir, "result.json"), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary));
    assert.equal(result.status, "completed");
    assert.equal(stages, 3);
    assert(rows[0].images === 2 && rows[0].omitted === 0);
    assert(rows.some(r => r.stages === 1 && r.omitted === (arm === "keep" ? 0 : 2)));
  } finally {
    relay.close();
    relay.closeAllConnections();
    closeConnections();
    await app.stop();
  }
}
for (const arm of arms) await trial(arm);
