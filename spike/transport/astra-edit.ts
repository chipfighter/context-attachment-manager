// Opt-in benchmark. Only synthetic fixtures in separate temporary projects.
// A loopback HTTP endpoint limits the run and counts both decoded and encoded bytes.
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { decodeBody, outboundProxy } from "../../plugin/src/core/engine/transport.ts";
import { sendUpstream, closeConnections } from "../../plugin/src/core/engine/upstream.ts";
import { forwardHeaders, routeOf } from "../../plugin/src/proxy.ts";
import { AppServer } from "../src/appserver.ts";
import { archiveThreads, text } from "../src/testkit.ts";
import { root, settings } from "./v20-pilot-tools.ts";
import { systemEnv } from "./v20-replay-host.ts";
import { guidance } from "./astra-clips.ts";
import { budget } from "./astra-route.ts";
import { makeScene } from "./astra-scene.ts";
import { plan, scenes, targets } from "./astra-edit-plan.ts";
import { StudioAudit, files, hash } from "./astra-edit-audit.ts";
import { Cycle, cyclePrompt, cycleTool, cycleInstructions, policies, firstGroup, type Policy } from "./astra-cycle.ts";

type Json = Record<string, any>;
const base = join(root, "local", "astra-audio");
const model = "gpt-6.3-astra", effort = "low", endpoint = "/backend-api/codex/responses";
const editCaps = { sessions: 6, requests: 90, input: 1200000, output: 30000 };
const loopCaps = { sessions: 5, requests: 150, input: 2000000, output: 40000 };
const emit = (v: Json) => console.log(JSON.stringify(v));
const demo = [
  'text(await tools.exec_command({cmd:"ffmpeg -v error -y -i line.wav -af volume=0.5 v1.wav"}));',
  'text(ALL_TOOLS.filter(t=>t.name.includes("cam_listen")));',
  'const a=await tools.mcp__studio__cam_listen({file:"v1.wav"});text(a.content[0].text);',
];
function mock(res: ServerResponse, n: number) {
  const cmd = demo[n - 1];
  const item = cmd ? { type: "custom_tool_call", name: "exec", namespace: "functions",
    status: "completed", id: "ctc_" + n, call_id: "call_" + n, input: cmd } :
    { type: "message", role: "assistant", status: "completed", id: "msg_" + n,
      content: [{ type: "output_text", text: "OK", annotations: [] }] };
  const response = { id: "resp_" + n, model, status: "in_progress", output: [] };
  res.writeHead(200, { "content-type": "text/event-stream" });
  const event = (e: Json) => res.write("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n");
  event({ type: "response.created", response });
  event({ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } });
  event({ type: "response.output_item.done", output_index: 0, item });
  event({ type: "response.completed", response: { ...response, output: [item], status: "completed",
    usage: { input_tokens: 1000, output_tokens: 10, total_tokens: 1010 } } });
  res.end();
}

const studioPrompt = "我想给古装悬疑剧的雨夜做一轮精混试验。用当前目录的 line.wav、rain.wav、knock.wav 和本机 FFmpeg，做 24 次连续的生成、试听、修改。这次只做每版 4 秒的关键片段，保留‘公子，别开门’。文件依次存 m01.wav 到 m24.wav，24 kHz 单声道 16 位 PCM。每次都亲自听过新版本再决定下一版怎么改，别一次批量生成，也别只看数字。前八版调人声、雨声和敲门的前后关系，中间八版自己合成钟声或闷雷、调层次，最后八版精修对白和尾韵。做第 8、16、24 版时，分别把第 1、3、5 版和这一版放一起重新听，再决定取舍。24 版都留着。最后告诉我三个对比的判断和最推荐哪版。不联网，只使用当前目录，过程不用长篇汇报。";

async function run(idx: number, batch?: string, policy?: Policy | "studio") {
  const caps = policy ? loopCaps : editCaps;
  const studio = policy === "studio";
  const limit = studio ? 65 : policy ? 29 : 22;
  const [arm, scene] = plan[idx];
  const managed = studio || (!policy && arm !== "native");
  const family = policy ? "cycle-" : "edit-";
  const meter = batch ? budget(family + batch, caps) : null;
  const dir = mkdtempSync(join(base, family + (batch ?? "offline") + "-" + (policy ?? idx + 1) + "-"));
  const storage = join(dir, "clips"), home = meter ? codexHome() : join(dir, "home");
  mkdirSync(storage);
  if (!meter) mkdirSync(home);
  const target = { host: "chatgpt.com", port: 443, secure: true, via: meter ? outboundProxy(process.env, undefined, "chatgpt.com") : null };
  const rows: Json[] = [], turns: Json[] = [], audit = new StudioAudit(studio ? n => firstGroup(n,"batch") : undefined);
  let thread = "", current = 0, active = false, failure: unknown, archived = false;
  let history: Json = {}, cycle: Cycle | undefined;
  const save = () => writeFileSync(join(dir, "result.json"), JSON.stringify({
    idx: idx + 1, arm, scene, live: !!meter, turns, rows, history, archived, failed: !!failure,
    policy, reviews: cycle?.reviews, hashes: cycle?.bank.map(t => hash(t.data)),
  }, null, 2));
  const dummy = "sk-fake-offline";
  const peer = createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
    if (!active || failure || req.method !== "POST" || req.headers.origin || req.url !== endpoint ||
      req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== host) { res.writeHead(404).end(); return; }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      const enc = req.headers["content-encoding"];
      const original = decodeBody(raw, enc)!;
      const q = JSON.parse(original.toString());
      const meta = JSON.parse(String(req.headers["x-codex-turn-metadata"] ?? "{}"));
      assert(thread && meta.thread_id === thread && meta.turn_id && !meta.parent_thread_id && !meta.forked_from_thread_id);
      assert(q.model === model && q.reasoning?.effort === effort && !q.previous_response_id && q.stream && q.generate !== false);
      if (!cycle && arm === "guided") q.input.unshift({ type: "message", role: "developer",
        content: [{ type: "input_text", text: guidance }] });
      const { body, row }: {body: Buffer; row: Json} = cycle ? cycle.inspect(q, enc) : audit.inspect(q, storage, cfg.work, thread, meta.turn_id, enc);
      const last = q.input.findLast((v: Json) => v.type === "custom_tool_call");
      const code = String(last?.input ?? "");
      const step: Json = { step: rows.length + 1, turn: current, host: original.length, hostWire: raw.length,
        call: last?.call_id, ffmpeg: /\bffmpeg\b/i.test(code), nativeCall: /\baudio\s*\(/.test(code),
        camCall: /cam_listen\s*\(/.test(code), ...row, completed: false };
      rows.push(step); save();
      emit({ n: step.step, turn: current, ffmpeg: step.ffmpeg, cam: step.camCall, audio: step.nativeCall,
        heard: row.fresh.map((c: Json) => [c.path, c.file, c.bytes]), wire: row.wire, keep: row.keepWire });
      if (!meter) {
        assert(!req.headers.authorization || req.headers.authorization === "Bearer " + dummy);
        step.completed = true;
        if (cycle) cycle.mock(res, step.step);
        else mock(res, step.step);
        return;
      }
      assert(routeOf(endpoint, req.headers)?.host === target.host && req.headers["chatgpt-account-id"] &&
        /^Bearer /.test(req.headers.authorization ?? ""));
      assert(rows.length <= limit, "session request guard");
      const headers = forwardHeaders(req.headers, target.host);
      headers["content-length"] = String(body.length);
      meter.reserve();
      const answer = await sendUpstream(target, { method: "POST", path: endpoint, headers, body }, AbortSignal.timeout(100000));
      const buffer: Buffer[] = [];
      for await (const chunk of answer.body) buffer.push(chunk);
      const reply = Buffer.concat(buffer);
      assert.equal(answer.status, 200, "upstream HTTP " + answer.status);
      step.usage = meter.finish(decodeBody(reply, answer.headers["content-encoding"] as string | undefined)!.toString());
      step.completed = true; save();
      res.writeHead(answer.status, answer.headers).end(reply);
    } catch (e) {
      failure ??= e;
      res.writeHead(400).end("experiment stopped");
    }
  });
  peer.on("upgrade", (_req, socket) => { socket.on("error", () => {}); socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  const addr = peer.address(); assert(addr && typeof addr === "object");
  const host = (meter ? "localhost:" : "127.0.0.1:") + addr.port;
  const url = "http://" + host + "/backend-api/codex";
  const cfg = settings(dir, home, url, false);
  if (policy && policy !== "studio") cycle = new Cycle(cfg.work, policy);
  else makeScene(cfg.work);
  const args = cfg.options.filter(s => !/^(model=|model_reasoning_effort=|features\.(code_mode|shell_tool)|mcp_servers\.studio\.)/.test(s))
    .filter(s => !!meter || !s.startsWith("features.respect_system_proxy="))
    .concat('model="' + model + '"', 'model_reasoning_effort="low"');
  if (cycle) args.push('features.shell_tool=false','features.code_mode_only=false',
    'features.code_mode={enabled=false,direct_only_tool_namespaces=["functions","render_next"]}');
  else args.push("features.code_mode=true", "features.code_mode_only=true", "features.shell_tool=true");
  if (managed) args.push("mcp_servers.studio.command=" + JSON.stringify(process.execPath),
    "mcp_servers.studio.args=" + JSON.stringify([join(import.meta.dirname, "astra-studio.ts"), "--mcp", cfg.work, storage]),
    "mcp_servers.studio.cwd=" + JSON.stringify(cfg.work), 'mcp_servers.studio.default_tools_approval_mode="approve"');
  using bin = cycle ? undefined : mkdtempDisposableSync(join(dir, "bin-"));
  if (bin) {
    const ffmpeg = execFileSync("where.exe", ["ffmpeg.exe"], { encoding: "utf8", windowsHide: true }).split(/\r?\n/)[0];
    for (const exe of ["ffmpeg.exe", "ffprobe.exe"]) copyFileSync(join(dirname(ffmpeg), exe), join(bin.path, exe));
    args.push("shell_environment_policy.set.PATH=" + JSON.stringify(bin.path + ";" + process.env.PATH));
  }
  if (meter && existsSync(join(home, "config.toml")) &&
    /^\[mcp_servers\.codex_attachment_manager\]/m.test(readFileSync(join(home, "config.toml"), "utf8")))
    args.push("mcp_servers.codex_attachment_manager.enabled=false");
  const blocked = "http://127.0.0.1:1";
  // A standalone CLI has no desktop provisioning pipe. Do not inherit the parent
  // process's desktop runtime bindings. Keep the Windows workspace sandbox.
  const env = meter ? { ...cfg.env, OPENAI_API_KEY: undefined, OPENAI_BASE_URL: undefined, CODEX_THREAD_ID: undefined,
    CODEX_WINDOWS_REGISTERED_CORE: undefined, CODEX_APP_RUNTIME_CLI_PATH: undefined,
    CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY: undefined, CODEX_MCP_PARENT_BINDING: undefined, CODEX_MCP_PARENT_PID: undefined,
    CODEX_SESSION_ID: undefined, CODEX_APP_TOOLS_PIPE_PATH: undefined, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" }
    : { ...Object.fromEntries(Object.keys(process.env).map(k => [k, undefined])), ...systemEnv(), ...cfg.env,
      CODEX_SQLITE_HOME: home, OPENAI_API_KEY: dummy, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      TMP: home, TEMP: home, TMPDIR: home, HTTP_PROXY: blocked, HTTPS_PROXY: blocked, ALL_PROXY: blocked, NO_PROXY: "localhost,127.0.0.1" };
  if (!meter) {
    args.push("chatgpt_base_url=" + JSON.stringify("http://" + host), "features.respect_system_proxy=false");
    if (process.platform === "win32") args.push('windows.sandbox="elevated"');
  }
  const cli = findCodexCli(); assert(cli);
  const app = new AppServer(cli, args.flatMap(a => ["-c", a]), env, join(dir, "client.log"), cycle?.perform.bind(cycle));
  try {
    await app.initialize({ experimentalApi: true });
    const { config } = await app.request("config/read", { includeLayers: false });
    assert(config.openai_base_url === url && config.model_provider === "openai" && config.service_tier === "default");
    assert(!!config.mcp_servers?.studio?.command === managed);
    assert(!Object.entries(config.mcp_servers ?? {}).some(([k,v]) => k !== "studio" && (v as Json).enabled !== false));
    if (meter) assert.equal((await app.request("account/read", { refreshToken: false })).account?.type, "chatgpt");
    emit({ arm, scene, idx: idx + 1, policy, online: !!meter });
    meter?.start(policy ?? arm + "-" + scene);
    const started = await app.request("thread/start", { ...cfg.start, model, sandbox: cycle ? "read-only" : "workspace-write",
      baseInstructions: cycle ? cycleInstructions + " 本轮独立批号 " + dir.slice(-6) : undefined, dynamicTools: cycle ? [cycleTool] : undefined });
    thread = started.thread.id;
    assert(started.model === model && started.reasoningEffort === effort && started.modelProvider === "openai");
    assert(!started.serviceTier || started.serviceTier === "default");
    if (managed) {
      const ready = await app.waitFor(e => e.method === "mcpServer/startupStatus/updated" &&
        e.params.name === "studio" && e.params.status !== "starting", 15000);
      assert.equal(ready.params.status, "ready", ready.params.error ?? "MCP did not start");
    }
    await app.request("thread/name/set", { threadId: thread, name: "[CAM test] FFmpeg synthetic scene " + (idx + 1) });
    for (const prompt of cycle ? [cyclePrompt] : meter && studio ? [studioPrompt] : meter ? scenes[scene] : ["Test.", "Next."]) {
      const n = meter?.total();
      if (n && (n.requests >= caps.requests || n.input >= caps.input || n.output >= caps.output || rows.length >= limit)) break;
      current++;
      active = true;
      const { turn } = await app.request("turn/start", { threadId: thread, input: [text(prompt)], effort, model, serviceTier: "default" });
      const done = await app.waitFor(e => e.method === "turn/completed" && e.params.turn.id === turn.id, policy ? 900000 : 240000);
      active = false;
      if (failure) throw failure;
      assert.equal(done.params.turn.status, "completed", done.params.turn.error?.message);
      const items = app.notifications.filter(e => e.method === "item/completed" && e.params.turnId === turn.id).map(e => e.params.item);
      const msg = items.filter(i => i.type === "agentMessage").map(i => i.text).join(" ");
      const commands = items.filter(i => i.type === "commandExecution").map(i =>
        ({ ffmpeg: /\bffmpeg\b/i.test(i.command), code: i.exitCode, status: i.status }));
      const turnInfo = { turn: current, answer: msg, commands, files: files(cfg.work), targets: policy ? undefined : targets[scene][current - 1] };
      turns.push(turnInfo); save();
      emit({ turn: current, answer: msg.slice(-300), files: Object.keys(turnInfo.files), commands: commands.length });
      if (meter && current === 1 && !targets[scene][0].some(f => f !== "line.wav" && turnInfo.files[f])) break;
    }
    const rollout = readFileSync(started.thread.path, "utf8");
    const outputs = rollout.split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l))
      .filter(e => e.type === "response_item" && e.payload.type === "custom_tool_call_output");
    history = { bytes: Buffer.byteLength(rollout), audio: outputs.flatMap(e => Array.isArray(e.payload.output) ?
      e.payload.output.filter((p: Json) => p.type === "input_audio") : []).length,
      issues: readdirSync(storage).filter(s => s.endsWith(".json")).length, accepted: audit.accepted.size };
    emit({ history });
    if (cycle) {
      assert.equal(cycle.reviews.length, 24);
      assert(!rollout.includes("data:audio/wav"));
    } else if (!meter) {
      assert(rows[3].fresh.length === 1 && rows[3].fresh[0].sourceHash === turns[0].files["v1.wav"]);
      assert(rows[4].expanded === 0 && rows[4].carried === 1 && rows[4].wire < rows[4].keepWire);
    }
  } catch (e) {
    failure ??= e;
    throw e;
  } finally {
    active = false;
    try {
      if (thread) archived = (await archiveThreads(app, [thread])).length === 0;
      save(); emit({ archived });
    } finally {
      await app.stop(); peer.closeAllConnections(); peer.close(); closeConnections();
    }
    assert(!thread || archived, "archive failed");
  }
}

if (import.meta.main) {
  const [mode = "--offline", batch, id] = process.argv.slice(2);
  mkdirSync(base, { recursive: true });
  if (mode === "--cycle" || mode === "--cycle-offline") {
    assert(batch && /^[a-z0-9-]{1,30}$/.test(batch) && (id === "studio" || policies.includes(id as Policy)));
    const lock = join(base, "cycle-" + batch + ".lock");
    closeSync(openSync(lock, "wx"));
    try { await run(0, mode === "--cycle" ? batch : undefined, id as Policy); } finally { unlinkSync(lock); }
  } else if (mode === "--offline") await run(0);
  else {
    assert(mode === "--online" && batch && /^[a-z0-9-]{1,30}$/.test(batch) && /^[1-6]$/.test(id));
    const lock = join(base, "edit-" + batch + ".lock");
    closeSync(openSync(lock, "wx"));
    try { await run(Number(id) - 1, batch); } finally { unlinkSync(lock); }
  }
}
