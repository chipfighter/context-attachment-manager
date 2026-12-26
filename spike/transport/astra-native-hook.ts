// node spike/transport/astra-native-hook.ts
// PowerShell with several CLI installations: $env:CODEX_CLI_PATH = (Get-Command codex.exe).Source
// Real Codex Code Mode, isolated hooks and MCP, scripted HTTP Responses on localhost only.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join, resolve } from "node:path";
import { findCodexCli, runCodex } from "../../plugin/src/adapters/codex/codexcli.ts";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { AppServer } from "../src/appserver.ts";
import { loopbackRequest, systemEnv } from "./v20-replay-host.ts";

type Json = Record<string, any>;
const model = "gpt-6.3-astra", dummy = "sk-offline-fixture";
const rate = 24000, size = 4800;
const wav = Buffer.alloc(size + 44);
wav.write("RIFF");
wav.writeUInt32LE(size + 36, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24);
wav.writeUInt32LE(2 * rate, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(size, 40);
for (let i = 0; i < size / 2; i++) wav.writeInt16LE(Math.round(12000 * Math.sin(i * 2 * Math.PI * 440 / rate)), 44 + i * 2);
const url = "data:audio/wav;base64," + wav.toString("base64");
const calls = [
  'text(ALL_TOOLS.filter(t=>t.name.includes("ping")));',
  'text(await tools.mcp__fixture__ping({mode:"control"}));',
  'audio(' + JSON.stringify(url) + ');',
  'text("before"); audio(' + JSON.stringify(url) + '); text("after");',
  'text(await tools.mcp__fixture__ping({mode:"replace"}));',
];

const mcp = `
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (id == null) return;
  const result = method === "initialize"
    ? { protocolVersion: params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:"fixture", version:"1"} }
    : method === "tools/list"
    ? { tools:[{ name:"ping", description:"Positive control", inputSchema:{type:"object", properties:{mode:{type:"string"}}} }] }
    : method === "tools/call" && params.name === "ping"
    ? { content:[{type:"text", text:"ORIGINAL"}] } : {};
  console.log(JSON.stringify({ jsonrpc:"2.0", id, result }));
});`;
const hook = `
const fs = require("node:fs");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(__dirname + "/events.jsonl", JSON.stringify(input) + "\\n");
if (input.hook_event_name === "PostToolUse" && input.tool_input.mode === "replace") {
  console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PostToolUse",
    updatedMCPToolOutput:{content:[{type:"text",text:"REPLACED"}]}}}));
}`;

function readLines(file: string): Json[] {
  return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s));
}

// Match tool outputs by call ID. Counting base64 occurrences would include the scripted JS itself.
function checkOutputs(items: Json[], count: number) {
  const outputs = items.filter(item => item.type === "custom_tool_call_output");
  assert.deepEqual(outputs.map(i => i.call_id), calls.slice(0, count).map((_, i) => "call_" + i));
  let audioCount = 0;
  for (const [n, {output}] of outputs.entries()) {
    assert.match(output[0].text, /^Script completed/);
    const parts = output.slice(1);
    if (n === 0) assert.match(parts[0].text, /mcp__fixture__ping/);
    if (n === 1 || n === 4) assert.deepEqual(JSON.parse(parts[0].text), {content:[{type:"text", text:"ORIGINAL"}]});
    if (n === 2 || n === 3) {
      assert.deepEqual(parts.map((p: Json) => p.type), n === 2
        ? ["input_audio"] : ["input_text", "input_audio", "input_text"]);
      if (n === 3) assert.deepEqual([parts[0].text, parts[2].text], ["before", "after"]);
      assert(parts[n - 2].audio_url === url, "WAV data URI changed");
      audioCount++;
    }
  }
  return audioCount;
}

async function probe(root: string) {
  const cli = findCodexCli();
  assert(cli && isAbsolute(cli) && !/\.cmd$/i.test(cli), "An installed Codex binary is required");
  const [work, home, profile] = ["work", "home", "profile"].map(n => join(root, n));
  for (const d of [work, home, profile]) mkdirSync(d);
  const blocked = "http://127.0.0.1:1";
  const env = { ...Object.fromEntries(Object.keys(process.env).map(k => [k, undefined])), ...systemEnv(),
    CODEX_HOME: home, CODEX_SQLITE_HOME: home, OPENAI_API_KEY: dummy, HOME: profile, USERPROFILE: profile,
    APPDATA: profile, LOCALAPPDATA: profile, TMP: profile, TEMP: profile, TMPDIR: profile,
    HTTP_PROXY: blocked, HTTPS_PROXY: blocked, ALL_PROXY: blocked, NO_PROXY: "localhost,127.0.0.1",
    http_proxy: blocked, https_proxy: blocked, all_proxy: blocked, no_proxy: "localhost,127.0.0.1" };
  const version = runCodex(cli, ["--version"], env).output.split("\n")[0];
  console.log(version);
  writeFileSync(join(work, "control.cjs"), mcp);
  writeFileSync(join(work, "hook.cjs"), hook);
  const all = [{ hooks: [{ type: "command", command: "node hook.cjs" }] }];
  writeFileSync(join(home, "hooks.json"), JSON.stringify({ hooks: { PreToolUse: all, PostToolUse: all } }));
  const requests: Json[][] = [];
  let failure: unknown;
  const peer = createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || !loopbackRequest(req) || (req.headers.authorization && req.headers.authorization !== "Bearer " + dummy)) {
        res.writeHead(404).end(); return;
      }
      const body = decodeBody(Buffer.concat(await Array.fromAsync(req)), req.headers["content-encoding"]);
      assert(body);
      const q = JSON.parse(body.toString());
      assert.equal(q.model, model);
      const n = requests.length;
      requests.push(q.input);
      const item = n < calls.length
        ? { type:"custom_tool_call", namespace:"functions", name:"exec", call_id:"call_"+n, id:"ctc_"+n, input:calls[n], status:"completed" }
        : { type:"message", role:"assistant", content:[{ type:"output_text", text:"ACK", annotations:[] }], id:"msg_"+n, status:"completed" };
      const id = "resp_" + n;
      const emit = (type: string, data: Json) => res.write("event: " + type + "\ndata: " + JSON.stringify({type, ...data}) + "\n\n");
      res.writeHead(200, {"Content-Type":"text/event-stream"});
      emit("response.created", {response:{id, model, status:"in_progress", output:[]}});
      emit("response.output_item.added", {output_index:0, item:{...item, status:"in_progress", content:[]}});
      emit("response.output_item.done", {output_index:0, item});
      emit("response.completed", {response:{id, model, status:"completed", output:[item]}});
      res.end();
    } catch (e) { failure ??= e; res.writeHead(400).end(); }
  });
  peer.on("upgrade", (_req, socket) => {
    socket.on("error", () => {});
    socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  const addr = peer.address();
  assert(addr && typeof addr === "object");
  const base = "http://127.0.0.1:" + addr.port;
  const args = [
    'openai_base_url="' + base + '/backend-api/codex"', 'chatgpt_base_url="' + base + '"',
    'model_provider="openai"', 'model="' + model + '"', 'project_doc_max_bytes=0', 'web_search="disabled"',
    'check_for_update_on_startup=false', 'analytics.enabled=false', 'features.hooks=true',
    'features.code_mode=true', 'features.code_mode_only=true',
    ...["plugins","apps","image_generation","memories","multi_agent","shell_tool"].map(k => "features." + k + "=false"),
    "mcp_servers.fixture.command=" + JSON.stringify(process.execPath), "mcp_servers.fixture.cwd=" + JSON.stringify(work),
    'mcp_servers.fixture.args=["control.cjs"]', 'mcp_servers.fixture.default_tools_approval_mode="approve"',
  ].flatMap(v => ["-c", v]);
  const log = join(root, "host.log");
  let app = new AppServer(cli, args, env, log);
  try {
    await app.initialize({experimentalApi:true});
    const list = async (params: Json): Promise<Json[]> => (await app.request("hooks/list", params)).data[0].hooks;
    const hooks = await list({cwds:[work]});
    assert.equal(hooks.length, 2);
    for (const h of hooks) assert.equal(h.sourcePath, join(home, "hooks.json"));
    await app.stop();
    writeFileSync(join(home, "config.toml"), hooks.map(h =>
      "[hooks.state." + JSON.stringify(h.key) + "]\ntrusted_hash=" + JSON.stringify(h.currentHash)).join("\n"));
    app = new AppServer(cli, args, env, log);
    await app.initialize({experimentalApi:true});
    const models = await app.request("model/list", {includeHidden:true});
    assert(models.data.find((m: Json) => m.id === model)?.inputModalities.includes("audio"),
      "This CLI needs a built-in audio-capable " + model + ". Check CODEX_CLI_PATH.");
    const {thread} = await app.request("thread/start", {cwd:work, model, modelProvider:"openai", sandbox:"read-only",
      approvalPolicy:"never", ephemeral:false, baseInstructions:"Offline Code Mode probe."});
    const threadId = thread.id;
    const active = await list({threadId});
    assert.equal(active.length, 2);
    for (const h of active) assert(h.enabled && h.trustStatus === "trusted" && !h.matcher);
    const ready = await app.waitFor(n => n.method === "mcpServer/startupStatus/updated" &&
      n.params.name === "fixture" && n.params.status !== "starting", 15000);
    assert.equal(ready.params.status, "ready", ready.params.error ?? "MCP control failed to start");
    for (const prompt of ["Start.", "Next turn."]) {
      const {turn} = await app.request("turn/start", {threadId, input:[{type:"text", text:prompt}], effort:"low"});
      const result = await app.waitFor(n => n.method === "turn/completed" && n.params.turn.id === turn.id, 18000);
      if (failure) throw failure;
      assert.equal(result.params.turn.status, "completed", result.params.turn.error?.message);
    }
    assert.equal(requests.length, calls.length + 2);
    const requestAudio = requests.map((items, n) => checkOutputs(items, Math.min(n, calls.length)));
    const history = readLines(thread.path).filter(e => e.type === "response_item").map(e => e.payload);
    const rolloutAudio = checkOutputs(history, calls.length);
    const events = readLines(join(work, "events.jsonl"));
    assert.deepEqual(events.map(e => [e.hook_event_name, e.tool_name, e.tool_input.mode]),
      ["control", "replace"].flatMap(mode => ["PreToolUse", "PostToolUse"].map(name => [name, "mcp__fixture__ping", mode])));
    for (const i of [1, 3]) {
      assert.equal(events[i].tool_use_id, events[i - 1].tool_use_id);
      assert.deepEqual(events[i].tool_response, {content:[{type:"text", text:"ORIGINAL"}]});
    }
    // A clean control precedes native audio. Only the last MCP call attempts replacement.
    const runs = app.notifications.filter(n => n.method === "hook/completed").map(n => n.params.run);
    assert.deepEqual(runs.map(r => r.status), ["completed", "completed", "completed", "failed"]);
    const replacement = runs[3].entries[0].text;
    assert.match(replacement, /unsupported updatedMCPToolOutput/);
    console.log(JSON.stringify({model, requestAudio, rolloutAudio, hookTools:events.map(e => e.tool_name),
      replacement, ok:true}));
  } catch (e) {
    console.error(readFileSync(log, "utf8").slice(-1200));
    throw e;
  } finally {
    await app.stop();
    peer.closeAllConnections();
    peer.close();
  }
}

if (import.meta.main) {
  assert.equal(process.argv.length, 2);
  const parent = resolve(import.meta.dirname, "../../local");
  mkdirSync(parent, {recursive:true});
  using root = mkdtempDisposableSync(join(parent, "astra-native-"));
  await probe(root.path);
}
