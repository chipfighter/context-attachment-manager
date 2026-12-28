// Real marketplace plugin, stdio MCP and Code Mode. The default driver uses
// a disposable CLI profile, blocked proxies and a scripted loopback provider.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { findCodexCli, runCodex } from "../../plugin/src/adapters/codex/codexcli.ts";
import { PLUGIN_ID, SERVER_NAME } from "../../plugin/src/adapters/codex/install.ts";
import { GoogleSession } from "../../plugin/src/adapters/antigravity/handoff-profile.ts";
import { ProjectIdentities } from "../../plugin/src/project-identity.ts";
import { systemEnv } from "../transport/v20-replay-host.ts";
import { AppServer } from "./appserver.ts";
import { archiveThreads, text } from "./testkit.ts";

export type Json = Record<string, any>;
export const model = "gpt-6.3-astra";
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const observer = new URL("./project-codex-observer.ts", import.meta.url).href;
export const instructions = "Use only CAM project tools via Code Mode. No file, shell, web or other tools. Forward text using text(p.text), images using image(p), and audio using audio(p).";
export const naturalInstructions = "You are a helpful assistant. Answer the user's question in their language. Be concise and flag any uncertainty.";
// Keep built-ins out of ALL_TOOLS. The natural request also drops their
// direct declarations, leaving the native Code Mode surface for CAM.
export const projectOnly = 'features.code_mode={enabled=true,direct_only_tool_namespaces=["functions","goals","message_user","clock","collaboration","imagegen","web","tool_search","multi_agent","shell","task","update_plan"]}';
export const actions = ["list", "read", "decide", "publish"].map(n => "cam_project_" + n);
export const base = [
  'model="' + model + '"', 'model_reasoning_effort="low"', 'service_tier="default"', 'model_provider="openai"',
  'project_doc_max_bytes=0', 'check_for_update_on_startup=false', 'analytics.enabled=false', 'notify=[]', 'web_search="disabled"',
  ...["hooks", "shell_tool", "apps", "multi_agent", "image_generation", "memories"].map(n => "features." + n + "=false"),
  "features.code_mode=true", "features.code_mode_only=true", "features.plugins=true", "plugins." + PLUGIN_ID + ".enabled=true",
];
export const cli = process.platform === "win32" ? "codex.exe" : findCodexCli();
export const witnesses = (dir: string): Json[] => {
  const file = join(dir, "witness.jsonl");
  return !existsSync(file) ? [] : readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
};

export async function session(dir: string, app: AppServer, preflight: (() => Promise<void>) | null,
  run: (thread: string) => Promise<void>, natural = false) {
  const ids: string[] = [];
  try {
    await app.initialize({ experimentalApi: true });
    await preflight?.();
    const guidance = natural ? naturalInstructions : instructions;
    const start = await app.request("thread/start", { model, modelProvider: "openai", cwd: join(dir, "project"),
      approvalPolicy: "never", sandbox: "read-only", ephemeral: false, baseInstructions: guidance,
      developerInstructions: guidance, allowProviderModelFallback: false, serviceTier: "default", environments: [] });
    const thread = start.thread.id;
    ids.push(thread);
    assert(start.model === model && start.reasoningEffort === "low");
    if (!preflight) writeFileSync(join(dir, "rollout"), start.thread.path);
    await app.request("thread/name/set", { threadId: thread, name: "[CAM test] synthetic project collaboration" });
    const ready = await app.waitFor(n => n.method === "mcpServer/startupStatus/updated" &&
      n.params.name === SERVER_NAME && n.params.status !== "starting", 25_000);
    assert.equal(ready.params.status, "ready", ready.params.error);
    const list = await app.request("mcpServerStatus/list", { threadId: thread });
    if (preflight) {
      const others = list.data.filter((s: Json) => s.name !== SERVER_NAME);
      const { config } = await app.request("config/read", { includeLayers: false });
      const exposed = others.flatMap((s: Json) => [...Object.keys(s.tools ?? {}), ...(s.resources ?? []), ...(s.resourceTemplates ?? [])]);
      console.log(JSON.stringify({ otherRegistrations: others.length, otherToolsOrResources: exposed.length }));
      assert.equal(exposed.length, 0, "Unexpected tools or resources outside the isolated CAM plugin");
      assert(others.every((s: Json) => config.mcp_servers?.[s.name]?.enabled === false ||
        (s.pluginId && config.plugins?.[s.pluginId]?.enabled === false)), "Unverified external server");
    }
    const cam = list.data.find((s: Json) => s.name === SERVER_NAME);
    assert.equal(cam?.pluginId, PLUGIN_ID);
    for (const name of actions) assert(cam.tools[name], "Missing " + name);
    if (natural) assert.deepEqual(Object.keys(cam.tools).sort(), [...actions].sort());
    await run(thread);
  } finally {
    const failed = await archiveThreads(app, ids);
    await app.stop(3000);
    assert(!failed.length, "Could not archive synthetic thread");
  }
}

export function scripted(res: ServerResponse, n: number, code?: string) {
  const item = code ? { type: "custom_tool_call", name: "exec", namespace: "functions", status: "completed",
    id: "ctc_" + n, call_id: "call_" + n, input: code }
    : { type: "message", role: "assistant", status: "completed", id: "msg_" + n,
      content: [{ type: "output_text", text: "offline", annotations: [] }] };
  const response = { id: "resp_" + n, model, status: "in_progress", output: [] };
  res.writeHead(200, { "content-type": "text/event-stream" });
  const emit = (v: Json) => res.write("event: " + v.type + "\ndata: " + JSON.stringify(v) + "\n\n");
  emit({ type: "response.created", response });
  emit({ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } });
  emit({ type: "response.output_item.done", output_index: 0, item });
  emit({ type: "response.completed", response: { ...response, status: "completed", output: [item],
    usage: { input_tokens: 1000, output_tokens: 10, total_tokens: 1010, input_tokens_details: { cached_tokens: 0 } } } });
  res.end();
}

async function install(dir: string, env: NodeJS.ProcessEnv) {
  const market = join(dir, "market"), source = join(import.meta.dirname, "../..");
  for (const part of [".agents/plugins", "plugin"]) cpSync(join(source, part), join(market, part), { recursive: true });
  const file = join(market, "plugin", ".mcp.json");
  const cfg = JSON.parse(readFileSync(file, "utf8")), mcp = cfg.mcpServers[SERVER_NAME];
  mcp.env_vars = mcp.env_vars.filter((k: string) => k !== "CODEX_HOME");
  mcp.env = { CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CAM_DATA_DIR: env.CAM_DATA_DIR,
    CAM_PROJECT_FIXTURE: dir, CODEX_HOME: join(dir, "mirror"), CAM_ENGINE_PORT: env.CAM_ENGINE_PORT,
    CAM_PROJECT_NATURAL: env.CAM_PROJECT_NATURAL };
  mcp.command = process.execPath;
  mcp.args = ["--import", observer, "./src/plugin-server.ts"];
  writeFileSync(file, JSON.stringify(cfg));
  for (const args of [["plugin", "marketplace", "add", market], ["plugin", "add", PLUGIN_ID]]) {
    let result = runCodex(cli!, args, env);
    for (let n = 1; n <= 2 && !result.ok && /failed to activate plugin cache entry: .*os error 5/.test(result.output); n++) {
      await sleep(n * 500);
      result = runCodex(cli!, args, env);
    }
    assert(result.ok, result.output.slice(-350));
  }
}

export type Call = (action: "list" | "read" | "decide" | "publish", args: Json,
  expectedError?: "identity" | "access" | "conflict", observation?: "missing" | "other" | "disputed") => Promise<Json>;

export function verifyOutput(output: unknown, rows: Json[]) {
  assert(Array.isArray(output) && rows.length > 0, "Expected a relay of the MCP result through Code Mode");
  assert.match(output[0].text, /^Script completed/);
  assert.deepEqual(output.slice(1).map((p: Json) => {
    if (p.type === "input_text") return { text: p.text };
    assert(["input_audio", "input_image"].includes(p.type));
    const type = p.type.slice(6), url = p[type + "_url"];
    const [, mime, data] = /^data:([^;]+);base64,(.+)$/.exec(url)!;
    return { type, mime, hash: hash(data) };
  }), rows.flatMap(r => r.parts));
}

export async function withIdentity(dir: string, home: string, run: (port: string, identities: ProjectIdentities) => Promise<void>) {
  const identities = new ProjectIdentities({ codex: home, claude: join(dir, "absent") }, new GoogleSession(), join(dir, "engine"));
  const rpc = createServer(identities.handle);
  rpc.listen(0, "127.0.0.1");
  await once(rpc, "listening");
  try {
    const addr = rpc.address();
    assert(addr && typeof addr === "object");
    await run(String(addr.port), identities);
  } finally {
    rpc.closeAllConnections();
    rpc.close();
  }
}

export async function offline(dir: string, check: (call: Call) => Promise<void>) {
  await withIdentity(dir, join(dir, "mirror"), (port, identities) => runLocal(dir, check, port, identities));
}

export async function localProfile(dir: string, port: string, natural = false) {
  assert(cli);
  const home = join(dir, "home"), blocked = "http://127.0.0.1:1";
  for (const dirName of [home, join(dir, "mirror")]) mkdirSync(dirName);
  const env: NodeJS.ProcessEnv = { ...Object.fromEntries(Object.keys(process.env).map(k => [k, undefined])), ...systemEnv(),
    CODEX_HOME: home, CODEX_SQLITE_HOME: home, CAM_DATA_DIR: join(dir, "engine"), CAM_NO_ENGINE: "1",
    CAM_AUTO_UPDATE: "0", CAM_ENGINE_PORT: port, CODEX_MCP_NODE_PATH: process.execPath, OPENAI_API_KEY: "sk-project-offline",
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home, TMPDIR: home,
    HTTP_PROXY: blocked, HTTPS_PROXY: blocked, ALL_PROXY: blocked, NO_PROXY: "localhost,127.0.0.1" };
  if (natural) env.CAM_PROJECT_NATURAL = "1";
  await install(dir, env);
  console.log(JSON.stringify({ cli: runCodex(cli, ["--version"], env).output.split("\n")[0], creator: "synthetic" }));
  const catalog = join(dir, "catalog.json");
  writeFileSync(catalog, JSON.stringify({ models: [{
    slug: model, display_name: "Offline project", description: "Offline", default_reasoning_level: "low",
    supported_reasoning_levels: [{ effort: "low", description: "Low" }], shell_type: "unified_exec", visibility: "list",
    supported_in_api: true, priority: 0, base_instructions: natural ? naturalInstructions : instructions, default_reasoning_summary: "none",
    support_verbosity: false, truncation_policy: { mode: "tokens", limit: 10000 }, input_modalities: ["text", "image", "audio"],
    supports_parallel_tool_calls: false, tool_mode: "code_mode_only", experimental_supported_tools: [],
  }] }));
  return { env, catalog };
}

async function runLocal(dir: string, check: (call: Call) => Promise<void>, port: string, identities: ProjectIdentities) {
  assert(cli);
  const { env, catalog } = await localProfile(dir, port);
  let count = 0, failure: unknown;
  let pending: Json | undefined;
  const peer = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/backend-api/codex/responses" || req.headers.origin ||
      req.headers.host !== "localhost:" + req.socket.localPort || !pending) return void res.writeHead(404).end();
    try {
      const enc = req.headers["content-encoding"], raw = await buffer(req);
      const body = JSON.parse((enc === "zstd" ? zstdDecompressSync(raw) : enc === "gzip" ? gunzipSync(raw) : raw).toString());
      const meta = JSON.parse(String(req.headers["x-codex-turn-metadata"]));
      assert(meta.thread_id === pending.thread && meta.turn_id && body.model === model && body.reasoning?.effort === "low");
      if (!pending.item) {
        for (const account of pending.accounts) {
          identities.observe({ host: "codex", session: meta.thread_id, turn: meta.turn_id, account }, body);
        }
        pending.item = "ctc_" + (count + 1);
        pending.call = "call_" + (count + 1);
        pending.turn = meta.turn_id;
        scripted(res, ++count, pending.code);
      } else {
        assert(meta.turn_id === pending.turn && !pending.output);
        const result = body.input.find((v: Json) => v.type === "custom_tool_call_output" && v.call_id === pending!.call);
        assert(result);
        pending.output = result.output;
        scripted(res, ++count);
      }
    } catch (e) {
      failure ??= e;
      res.writeHead(400).end();
    }
  });
  peer.on("upgrade", (_, s) => { s.on("error", () => {}); s.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  try {
    const addr = peer.address();
    assert(addr && typeof addr === "object");
    const url = "http://localhost:" + addr.port;
    const options = [...base, 'openai_base_url="' + url + '/backend-api/codex"', 'chatgpt_base_url="' + url + '"',
      "features.respect_system_proxy=false", 'cli_auth_credentials_store="file"', "model_catalog_json=" + JSON.stringify(catalog)];
    const app = new AppServer(cli, options.flatMap(s => ["-c", s]), env, join(dir, "app.log"));
    await session(dir, app, null, async thread => {
      await check(async (action, args, expectedError, observation) => {
        const name = "cam_project_" + action;
        const code = 'const r=await tools.mcp__' + SERVER_NAME + '__' + name + '(' + JSON.stringify(args) + ');' +
          'for(const p of r.content){if(p.type==="image")image(p);else if(p.type==="audio")audio(p);else text(p.text);}';
        // The CLI's native creator stays the same. A different active account must not inherit its grants.
        const original = "project-offline-account", other = "other-offline-account";
        const accounts = observation === "missing" ? [] : observation === "other" ? [other] :
          observation === "disputed" ? [original, other, original] : [original];
        pending = { thread, code, accounts };
        const prior = witnesses(dir).length;
        const { turn } = await app.request("turn/start", { threadId: thread, input: [text("Check the project.")], effort: "low" });
        const done = await app.waitFor(n => n.method === "turn/completed" && n.params.turn.id === turn.id, 40_000);
        if (failure) throw failure;
        assert.equal(done.params.turn.status, "completed", done.params.turn.error?.message);
        assert.equal(pending.turn, turn.id);
        const records = witnesses(dir).slice(prior);
        assert.equal(records.length, 1, typeof pending.output === "string" ? pending.output.slice(0, 250) : name);
        const [row] = records;
        assert(row.name === name && row.consistent && !row.fork && row.thread === hash(thread) &&
          row.turn === hash(turn.id) && row.item === pending.item && row.plugin === PLUGIN_ID);
        assert.deepEqual(row.args, args);
        assert.equal(row.error, !!expectedError, name + ": " + row.parts[0]?.text?.slice(0, 180));
        if (expectedError) {
          assert(row.parts.length === 1 && row.parts[0].text);
          assert.equal(JSON.parse(row.parts[0].text).code, expectedError);
        }
        verifyOutput(pending.output, records);
        console.log(JSON.stringify({ action, expectedError, observation, parts: row.parts.map((p: Json) => p.type ?? "text") }));
        pending = undefined;
        return row;
      });
    });
  } finally {
    peer.closeAllConnections();
    peer.close();
  }
}
