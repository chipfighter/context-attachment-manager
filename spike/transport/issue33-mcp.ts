// #33 stage 0. A disposable Codex app-server drives the installed plugin through a loopback
// Responses fixture. The scripted code-mode call discovers and uses the real MCP tool.
// No account or visual model. The private launcher can stop only its own MCP process.
// Run: node spike/transport/issue33-mcp.ts [--probe]
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { zstdDecompressSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { AppServer } from "../src/appserver.ts";
import { findCodexCli, runCodex } from "../../plugin/src/adapters/codex/codexcli.ts";
import { PLUGIN_ID, SERVER_NAME } from "../../plugin/src/adapters/codex/install.ts";
import { text, png } from "../src/testkit.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";

type Json = Record<string, any>;
const cli = process.platform === "win32" ? "codex.exe" : findCodexCli();
if (!cli) throw Error("Codex CLI unavailable");
const root = resolve(import.meta.dirname, "../..");
const base = join(root, "local", "issue33-mcp");
mkdirSync(base, { recursive: true });
const scratch = mkdtempSync(join(base, "run-"));
const [home, data, work, fixture, profile] = ["codex", "cam", "work", "market", "profile"].map(n => join(scratch, n));
for (const dir of [home, data, work, fixture, profile]) mkdirSync(dir);

const proxy = "http://127.0.0.1:1";
const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env)
  .filter(k => /^(OPENAI|CODEX|CAM_|AZURE|CHATGPT|ANTHROPIC|GEMINI|NODE_|XDG_|GIT_)/i.test(k)).map(k => [k, undefined]));
Object.assign(env, {
  CODEX_HOME: home, CODEX_SQLITE_HOME: home, CAM_DATA_DIR: data, CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1",
  CODEX_MCP_NODE_PATH: process.execPath, USERPROFILE: profile, HOME: profile, LOCALAPPDATA: profile, APPDATA: profile,
  HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: "localhost,127.0.0.1",
  http_proxy: proxy, https_proxy: proxy, all_proxy: proxy, no_proxy: "localhost,127.0.0.1",
});
const system = { ...process.env, ...env };
cpSync(join(root, ".agents", "plugins"), join(fixture, ".agents", "plugins"), { recursive: true });
cpSync(join(root, "plugin"), join(fixture, "plugin"), { recursive: true });
const manifest = join(fixture, "plugin", ".mcp.json");
const config = JSON.parse(readFileSync(manifest, "utf8"));
const stopFile = join(scratch, "stop-mcp");
const witness = join(scratch, "stopped");
const mcp = config.mcpServers[SERVER_NAME];
mcp.env = { CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CAM_DATA_DIR: data, CODEX_HOME: home };
const preload = join(scratch, "lifecycle.mjs");
const evidence = join(scratch, "lifecycle.jsonl");
const inspect = process.argv.includes("--probe");
writeFileSync(preload, [
  'import {appendFileSync, existsSync, writeFileSync} from "node:fs";',
  ...(inspect ? [
  'import {createInterface} from "node:readline";',
  'const record = fields => appendFileSync(' + JSON.stringify(evidence) + ', JSON.stringify({pid:process.pid, ...fields})+"\\n");',
  'record({source: "env", keys:Object.keys(process.env).filter(k=>/CODEX|THREAD|SESSION|TURN|CLIENT/.test(k)), thread:process.env.CODEX_THREAD_ID});',
  'const reader = createInterface({input:process.stdin, crlfDelay:Infinity});',
  'reader.on("line", line => { const {method,params} = JSON.parse(line);',
  '  const m = params?._meta ?? {};',
  '  record({method, keys:Object.keys(params ?? {}), meta:Object.keys(m), thread:m.threadId??m.thread_id??m["x-codex-turn-metadata"]?.thread_id});',
  '});',
  'process.stdin.pause();',
  // Probe which discovery fields are sent in a code-mode request. Local fixture only.
  'const output = process.stdout.write.bind(process.stdout);',
  'process.stdout.write = (s, ...args) => {',
  '  const msg=JSON.parse(s);',
  '  if (msg.result?.serverInfo) msg.result.instructions="test-server-"+process.pid;',
  '  if (msg.result?.tools) for(const t of msg.result.tools) t.description += " test-tool-"+process.pid;',
  '  return output(JSON.stringify(msg)+"\\n", ...args);',
  '};',
  ] : []),
  'setInterval(() => { if (existsSync(' + JSON.stringify(stopFile) + ')) {',
  '  writeFileSync(' + JSON.stringify(witness) + ', "yes"); process.exit(0);',
  '} }, 50).unref();',
].join("\n"));
mcp.command = process.execPath;
mcp.args = ["--import", pathToFileURL(preload).href, "./src/plugin-server.ts"];
writeFileSync(manifest, JSON.stringify(config));
const model = "gpt-6.2-sol";
const summary: Json = { version: runCodex(cli, ["--version"], system).output.split("\n")[0], cases: [] };
console.log(summary.version);
const hash = (obj: unknown) => createHash("sha256").update(JSON.stringify(obj)).digest("hex").slice(0, 16);
const sample = png(32, 32, () => [40, 50, 130]);
const src = join(work, "fixture.png");
writeFileSync(src, sample);
const probe = [
  'const t = ALL_TOOLS.find(t => t.name.endsWith("cam_view_image"));',
  'text(t ? "CAM_FOUND" : "CAM_ABSENT");',
  'if (t) {',
  '  const r = await tools[t.name]({ids:["IMG-001"]});',
  '  for (const p of r.content) if (p.type === "image") image(p);',
  '}',
].join("\n");

function records(threadId: string): Json[] {
  const dir = join(home, "sessions");
  if (!existsSync(dir)) return [];
  const file = readdirSync(dir, { recursive: true }).map(String).find(f => f.endsWith(threadId + ".jsonl"));
  if (!file) return [];
  return readFileSync(join(dir, file), "utf8").split(/\r?\n/).slice(0, -1).map(l => JSON.parse(l));
}

// One turn in flight. Capture the first request before the fixture issues the discovery probe.
let current: Json = {}, counter = 0;
const server = createServer(async (req, res) => {
  try {
    if (req.method !== "POST" || !req.url?.endsWith("/responses")) { res.writeHead(404); res.end(); return; }
    let body = Buffer.concat(await Array.fromAsync(req));
    if (req.headers["content-encoding"] === "zstd") body = zstdDecompressSync(body);
    if (req.headers["content-encoding"] === "gzip") body = gunzipSync(body);
    const json = JSON.parse(body.toString());
    const id = ++counter, rid = "resp_" + id;
    const meta = JSON.parse(String(req.headers["x-codex-turn-metadata"] ?? "{}"));
    if (!current.id || meta.thread_id !== current.id) { res.writeHead(400); res.end(); return; }
    const first = !current.wire;
    if (first) {
      const add = json.input.filter((i: Json) => i.type === "additional_tools").map((i: Json) => i.tools);
      const notes = json.input.filter((i: Json) => i.role === "developer" && i.type === "message").map((i: Json) => JSON.stringify(i.content));
      const ctx = records(current.id).find(i => i.type === "turn_context" && i.payload.turn_id === meta.turn_id);
      current.wire = {
        ...(inspect ? { markers: body.toString().match(/test-(?:server|tool)-\d+/g) ?? [] } : {}),
        tools: hash(json.tools ?? null), topCount: json.tools?.length ?? null, additional: hash(add),
        exec: JSON.stringify(add).includes('"name":"exec"'), toolName: JSON.stringify([json.tools, add]).includes("cam_view_image"),
        namespaceMentions: notes.filter((v: string) => v.includes("mcp__codex_attachment_manager")).length,
        disabledField: /disabledPluginIds|disabled_plugin_ids/.test(JSON.stringify([req.headers, json])),
        rolloutDisabled: ctx?.payload.disabled_plugin_ids ?? null,
      };
    } else {
      const output = json.input.at(-1)?.output;
      const marker = JSON.stringify(output ?? "");
      const image = Array.isArray(output) ? output.find((p: Json) => p.type === "input_image") : null;
      current.exec = {
        found: marker.includes("CAM_FOUND"), absent: marker.includes("CAM_ABSENT"),
        exact: image?.image_url?.split(",")[1] === sample.toString("base64"),
      };
    }
    const item = first && current.wire.exec
      ? { type: "custom_tool_call", namespace: "functions", name: "exec", call_id: "call_" + id, id: "ctc_" + id, input: probe, status: "completed" }
      : { type: "message", role: "assistant", content: [{ type: "output_text", text: "ACK", annotations: [] }], id: "msg_" + id, status: "completed" };
    const emit = (type: string, response: Json) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...response }) + "\n\n");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    emit("response.created", { response: { id: rid, model, status: "in_progress", output: [] } });
    emit("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } });
    emit("response.output_item.done", { output_index: 0, item });
    emit("response.completed", { response: { id: rid, model, status: "completed", output: [item] } });
    res.end();
  } catch (e) { console.error(e); res.writeHead(500); res.end(); }
});
await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
const addr = server.address();
if (!addr || typeof addr === "string") throw Error("No loopback port");
const args = [
  'model_provider="fixture"', 'model="' + model + '"', 'model_providers.fixture.name="fixture"',
  'model_providers.fixture.wire_api="responses"', 'model_providers.fixture.base_url="http://127.0.0.1:' + addr.port + '/v1"',
  'model_providers.fixture.requires_openai_auth=false', 'check_for_update_on_startup=false', 'analytics.enabled=false',
  'notify=[]', 'features.apps=false', 'features.code_mode=true', 'features.code_mode_only=true',
].flatMap(k => ["-c", k]);
const apps = new Set<AppServer>();
const pending = new Map<string, AppServer>();
async function start(label: string) {
  const app = new AppServer(cli!, args, env, join(scratch, label + ".log"));
  apps.add(app);
  await app.initialize({ experimentalApi: true });
  return app;
}
async function thread(app: AppServer, prior?: string): Promise<string> {
  const t = await app.request(prior ? "thread/resume" : "thread/start", {
    model, modelProvider: "fixture", cwd: work, approvalPolicy: "never", sandbox: "read-only",
    ...(prior ? { threadId: prior } : { ephemeral: false }),
  }, 15000);
  if (t.modelProvider !== "fixture") throw Error("Unexpected provider");
  const threadId = t.thread.id;
  pending.set(threadId, app);
  if (!prior) {
    const at = new Date().toISOString();
    writeSelection({ threadId, unchecked: {}, auto: true, autoAt: at, autoSince: at }, selectionDirOf(data));
  }
  return threadId;
}
async function run(app: AppServer, threadId: string, label: string, disabled?: boolean) {
  current = { label, id: threadId, disabled };
  const lifecycle = () => !inspect || !existsSync(evidence) ? [] :
    readFileSync(evidence, "utf8").trim().split("\n").filter(Boolean).map(s => JSON.parse(s) as Json);
  const initial = lifecycle().length;
  const { turn } = await app.request("turn/start", {
    threadId, ...(disabled === undefined ? {} : { disabledPluginIds: disabled ? [PLUGIN_ID] : [] }),
    input: [text("Read the image"), { type: "localImage", path: src }], effort: "low",
  }, 15000);
  const done = await app.waitFor(n => n.method === "turn/completed" && n.params.turn?.id === turn.id, 25000);
  current.status = done.params.turn.status;
  if (current.status !== "completed") throw Error("Fixture turn failed: " + label);
  let cursor: string | null = null;
  let found: Json | undefined;
  do {
    const list: Json = await app.request("mcpServerStatus/list", { threadId, cursor }, 10000);
    found ??= list.data.find((s: Json) => s.name.endsWith(SERVER_NAME));
    cursor = list.nextCursor;
  } while (cursor);
  current.listed = !!found?.tools?.cam_view_image;
  current.pluginId = found?.pluginId;
  const context = records(threadId).find(r => r.type === "turn_context" && r.payload.turn_id === turn.id);
  current.savedAfterTurn = context?.payload.disabled_plugin_ids ?? null;
  current.rpcExact = false;
  try {
    const reply = await app.request("mcpServer/tool/call", {
      threadId, server: found?.name ?? SERVER_NAME, tool: "cam_view_image", arguments: { ids: ["IMG-001"] },
    }, 12000);
    current.rpcExact = !!reply.content?.some((p: Json) => p.type === "image" && p.data === sample.toString("base64"));
  } catch (e) {
    current.rpcError = String(e).includes("unknown MCP server") ? "unknown server" : "call failed";
  }
  if (inspect) {
    const calls = lifecycle().slice(initial).filter(e => e.thread === threadId && e.method === "tools/call");
    current.lastAdvertisedMatchesCall = calls.length
      ? current.wire.markers.at(-1) === "test-server-" + calls[0].pid : null;
    current.threadKnownBeforeCall = lifecycle().some(e => e.thread === threadId && e.method !== "tools/call");
  }
  delete current.id;
  summary.cases.push(current);
  console.log(JSON.stringify(current));
}
try {
  for (const cmd of [["plugin", "marketplace", "add", fixture], ["plugin", "add", PLUGIN_ID]]) {
    const step = runCodex(cli, cmd, system);
    if (!step.ok) throw new Error(step.output);
  }
  const primary = await start("primary");
  const a = await thread(primary), b = await thread(primary);
  await run(primary, a, "A enabled", false);
  await run(primary, b, "B disabled", true);
  await run(primary, a, "A disabled", true);
  await run(primary, b, "B enabled", false);
  writeFileSync(stopFile, "stop");
  for (let i = 0; i < 40 && !existsSync(witness); i++) await sleep(50);
  summary.stopWitness = existsSync(witness);
  await sleep(350);
  await run(primary, b, "B offline");
  renameSync(stopFile, stopFile + ".done");
  await primary.request("thread/archive", { threadId: a });
  pending.delete(a);
  await primary.stop(3000);
  apps.delete(primary);
  const resumed = await start("resumed");
  await run(resumed, await thread(resumed, b), "B resumed");
  const cfg = join(home, "config.toml");
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace("enabled = true", "enabled = false"));
  const secondary = await start("secondary");
  await run(secondary, await thread(secondary), "C process disabled", false);
  if (!summary.stopWitness || !summary.cases[0].rpcExact || !summary.cases[0].exec?.exact) throw Error("Invalid positive control");
} finally {
  await Promise.all([...pending].filter(([, app]) => apps.has(app)).map(([id, app]) =>
    app.request("thread/archive", { threadId: id }, 5000).catch(() => { summary.archiveFailed = true; })));
  await Promise.all([...apps].map(s => s.stop(3000)));
  server.closeAllConnections();
  server.close();
  writeFileSync(join(scratch, "summary.json"), JSON.stringify(summary, null, 2));
}
