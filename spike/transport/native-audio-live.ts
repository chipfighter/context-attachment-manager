// Windows desktop CLI, real stdio MCPs, source rewriteBody and loopback HTTP.
// --offline [--compact|--loop] uses a disposable home, dummy auth and scripted SSE.
// --preflight reads subscription status and the model catalog, with no thread.
// --online <1|2|3> [--compact] consumes one slot and included subscription quota.
// Verify auto-recharge is OFF before opting in. Snapshots cannot lock billing.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { buffer } from "node:stream/consumers";
import { AppServer } from "../src/appserver.ts";
import { excerpt, receipts, sample } from "./astra-clips.ts";
import { systemEnv } from "./v20-replay-host.ts";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";

type Json = Record<string, any>;
const model = "gpt-6.3-astra", effort = "low", tier = "default";
const endpoint = "/backend-api/codex/responses", host = "chatgpt.com";
const key = "codex_attachment_manager", replay = "mcp__" + key + "__cam_read_audio";
const marker = /AUD-\d+-\d+-[a-f0-9]{24}/g;
const instructions = "Only use the two audio tools in Code Mode. Follow the requested sequence. No shell, files, web, or other tools. Do not guess.";
const discover = 'text(ALL_TOOLS.filter(t=>t.name.includes("audio")));';
const listen = 'const r=await tools.mcp__studio__read_audio({file:"take.wav"});audio(r.content[0]);';
const loopPrompt = "离线重复回听测试。按类型转发每次结果，音频用 audio(c)，文字用 text(c.text)。";
const prompt = [
  "在同一轮按顺序做三个独立的 functions.exec 调用，每次等结果返回再做下一次。",
  "第一步只执行 " + listen, '第二步只执行 text("next")。',
  "第三步从历史音频占位找到实际 AUD 编号，用 const r=await tools." + replay +
    '({id:"实际编号"});audio(r.content[0]); 回听一次。不要重新调用 studio。',
  "按回听结果回答几声短音，最后一声比第一声高还是低。只输出数字和 HIGHER 或 LOWER。任一步失败只答 FAIL。",
].join("\n");
const again = "从压缩前音频清单选择最初的那条，只用一次 tools." + replay +
  "({id}) 并用 audio(r.content[0]) 回听，回答几声短音，最后一声比第一声高还是低。只输出数字和 HIGHER 或 LOWER。失败只答 FAIL。";
const log = (v: Json) => console.log(JSON.stringify(v));
let stage = "arguments";

// Never use a non-subscription credential or an account that may switch to
// purchased credits. Unknown permission and missing counters stop the test.
async function subscription(app: AppServer) {
  stage = "account/read";
  const { account } = await app.request("account/read", { refreshToken: false });
  assert(account?.type === "chatgpt" && ["plus", "pro", "prolite", "promax"].includes(account.planType));
  stage = "account/rateLimits/read";
  const limits = await app.request("account/rateLimits/read", {});
  const bucket = limits.rateLimits, c = bucket?.credits;
  const included = limits.ordinaryUsageAllowed === true;
  const noCredits = c?.hasCredits === false && c.unlimited === false && (c.balance == null || /^0(\.0+)?$/.test(c.balance));
  // Some plans have one quota window. Validate each reported window, plus
  // the model-specific bucket if one is present.
  const buckets = [bucket, ...Object.values(limits.rateLimitsByLimitId ?? {})
    .filter((v: any) => v?.normalModelSlug === model || v?.limitId === model)] as Json[];
  const room = buckets.every(b => b?.primary && [b.primary, b.secondary].filter(Boolean)
    .every(w => Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 90) &&
    !b.rateLimitReachedType && !b.spendControlReached);
  if (!included || !noCredits || !room) log({ included, noCredits, room, reached: !!bucket?.rateLimitReachedType,
    restricted: !!bucket?.spendControlReached, windows: [bucket?.primary, bucket?.secondary].map(w =>
      !w ? "none" : w.usedPercent >= 100 ? "exhausted" : w.usedPercent > 90 ? "limited" : "ok") });
  assert(included && noCredits && room);
  return limits.accountId;
}

function scripted(res: ServerResponse, n: number, code?: string, compact = false) {
  const item = compact ? { type: "compaction", id: "comp_probe", encrypted_content: "b2ZmbGluZQ==" }
    : code ? { type: "custom_tool_call", name: "exec", namespace: "functions", status: "completed",
      id: "ctc_" + n, call_id: "call_" + n, input: code }
    : { type: "message", role: "assistant", status: "completed", id: "msg_" + n,
      content: [{ type: "output_text", text: "offline", annotations: [] }] };
  const response = { id: "resp_" + n, model, status: "in_progress", output: [] };
  res.writeHead(200, { "content-type": "text/event-stream" });
  const emit = (v: Json) => res.write("event: " + v.type + "\ndata: " + JSON.stringify(v) + "\n\n");
  emit({ type: "response.created", response });
  emit({ type: "response.output_item.added", output_index: 0, item: compact ? item : { ...item, status: "in_progress" } });
  emit({ type: "response.output_item.done", output_index: 0, item });
  emit({ type: "response.completed", response: { ...response, status: "completed", output: [item],
    usage: { input_tokens: 1000, output_tokens: 10, total_tokens: 1010, input_tokens_details: { cached_tokens: 0 } } } });
  res.end();
}

// Keep the desktop rollout intact. Exclude app, skill and project instructions
// at the outbound boundary. Only known prompts, tool notices and the CAM list
// are required from user/developer messages.
function isolated(q: Json, listenPrompt: string) {
  const input = q.input.filter((item: Json) => {
    if (item.type !== "message" || item.role === "assistant") return true;
    return item.content.every((p: Json) => {
      const t = String(p.text);
      return t === listenPrompt || t === again ||
        /^<tools>\nDeferred tool namespaces:\n(?:- mcp__(?:studio|codex_attachment_manager)\n)+<\/tools>$/.test(t) ||
        (/^(压缩前的音频|Earlier audio in original order)/.test(t) && /AUD-\d+-\d+-[a-f0-9]{24}/.test(t));
    });
  });
  const body = { ...q, input, instructions, client_metadata: undefined, metadata: undefined };
  const raw = JSON.stringify(body);
  assert(!/AGENTS\.md|<skills_instructions>|<environment_context>|\b[a-z]:\\\\|\b[a-z]:\/Users\//i.test(raw));
  return Buffer.from(raw);
}

// Five separate exec calls with exactly the same source and AUD, then a
// different range. Assert the result inside Code Mode before forwarding it.
function loopSequence(id: string) {
  const read = (args: Json) => 'const r=await tools.' + replay + '(' + JSON.stringify(args) + ');' +
    'if(r.isError!==false||r.content.length!==1)throw Error("Unexpected MCP result");' +
    'const c=r.content[0];c.type==="audio"?audio(c):text(c.text);';
  const full = read({ id });
  return [discover, listen, 'text("next");', full, full, full, full, full, read({ id, startMs: 500, endMs: 1500 })];
}

function checkLoop(input: Json[], sequence: string[], step: number, reads: number, audio: number) {
  assert.equal(reads, Math.max(0, step - 4));
  if (!reads) return;
  const at = input.findLastIndex(i => i.type === "custom_tool_call");
  const call = input[at], result = input[at + 1];
  assert(call?.name === "exec" && call.input === sequence[step - 2] && call.call_id &&
    result?.type === "custom_tool_call_output" && result.call_id === call.call_id);
  const outputs = typeof result.output === "string" ? [{ type: "input_text", text: result.output }] : result.output;
  const parts = outputs.filter((p: Json, i: number) => i || p.type !== "input_text" ||
    !/^Script completed(?:\r?\nWall time:? [\d.]+ seconds?\r?\nOutput:)?\s*$/.test(p.text));
  assert.equal(parts.length, 1);
  if (reads === 4 || reads === 5) {
    assert.equal(audio, 0);
    assert.equal(parts[0].type, "input_text");
    assert.equal(parts[0].text, "本轮已多次返回相同内容，本次未重复附加。");
  } else {
    assert.equal(audio, 1);
    assert.equal(parts[0].type, "input_audio");
  }
}

async function run(offline: boolean, slot: string | undefined, compact: boolean, loop: boolean) {
  assert(!loop || (offline && !slot && !compact));
  const listenPrompt = loop ? loopPrompt : prompt;
  stage = "desktop CLI";
  const packaged = execFileSync("where.exe", ["codex.exe"], { encoding: "utf8", windowsHide: true })
    .split(/\r?\n/).find(s => /\\WindowsApps\\OpenAI\.Codex_[^\\]+\\app\\resources\\codex\.exe$/i.test(s));
  const cli = packaged || (offline ? findCodexCli() : null);
  assert(process.platform === "win32" && cli && /codex\.exe$/i.test(cli));
  const root = resolve(import.meta.dirname, "../.."), base = join(root, "local", "native-audio-live");
  mkdirSync(base, { recursive: true });
  using tmp = mkdtempDisposableSync(join(base, "run-"));
  const dir = tmp.path, data = join(dir, "engine"), profile = join(dir, "profile");
  mkdirSync(profile);
  const home = offline ? profile : codexHome();
  Object.assign(process.env, { CODEX_HOME: home, CAM_DATA_DIR: data, CAM_LANG: "zh", CAM_AUTO_UPDATE: "0", CAM_UPSTREAM_H2: "0" });
  const { settings, server } = await import("./v20-pilot-tools.ts");
  const { text, archiveThreads } = await import("../src/testkit.ts");
  const { nativeRequest, requestIdentity, rewriteBody } = await import("../../plugin/src/adapters/codex/engine.ts");
  const { writeSelection } = await import("../../plugin/src/core/selection.ts");
  const { decodeBody, encodeBody, outboundProxy } = await import("../../plugin/src/core/engine/transport.ts");
  const { closeConnections, sendUpstream } = await import("../../plugin/src/core/engine/upstream.ts");
  const { forwardHeaders, routeOf } = await import("../../plugin/src/proxy.ts");
  const clip = sample(), file = join(dir, "take.wav"), journal = join(dir, "studio.jsonl");
  writeFileSync(file, Buffer.from(clip.data, "base64"));
  const expected = clip.count + (clip.rising ? " HIGHER" : " LOWER");
  const target = { host, port: 443, secure: true, via: offline ? null : outboundProxy(process.env, undefined, host) };
  const usage = { requests: 0, metered: 0, input: 0, cached: 0, output: 0 };
  const mcpLog = join(data, "plugin-server.jsonl");
  const calls = () => existsSync(mcpLog) ? readFileSync(mcpLog, "utf8").split(/\r?\n/).filter(Boolean)
    .map(line => JSON.parse(line)).filter(r => r.event === "tools/call" && r.name === "cam_read_audio").length : 0;
  const rows: Json[] = [];
  let thread = "", phase = "", failed = false, busy = false, originalId = "", accountId: string | null = null;
  let app: AppServer;
  const peer = createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
    if (!phase || failed || busy || req.method !== "POST" || req.url !== endpoint || req.headers.origin ||
        req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== "localhost:" + req.socket.localPort) {
      res.writeHead(404).end(); return;
    }
    busy = true;
    try {
      stage = "thread/route";
      const meta = JSON.parse(String(req.headers["x-codex-turn-metadata"] ?? "{}"));
      const enc = req.headers["content-encoding"], bytes = await buffer(req);
      const original = JSON.parse(decodeBody(bytes, enc)!.toString());
      const folding = phase === "compact";
      assert(thread && meta.thread_id === thread && meta.turn_id && !meta.parent_thread_id && !meta.forked_from_thread_id && !meta.subagent_kind);
      assert(original.model === model && original.reasoning?.effort === effort && original.stream === true &&
        !original.previous_response_id && (!original.service_tier || original.service_tier === tier));
      const selection = join(data, "selection");
      const pending: (() => void)[] = [];
      const { body, report } = rewriteBody(bytes, enc, thread, join(home, "sessions"), selection, meta.turn_id, null,
        undefined, { native: nativeRequest(req.headers, requestIdentity(req.headers)),
          replayBudget: { dir: selection, limit: 8 * 1024 ** 2, stage: f => pending.push(f) } });
      const q = JSON.parse(decodeBody(body, enc)!.toString());
      stage = "synthetic input";
      const raw = isolated(q, listenPrompt), input: Json[] = JSON.parse(raw.toString()).input;
      const reads = calls();
      const audio = input.flatMap(i => Array.isArray(i.output) ? i.output : []).filter(p => p.type === "input_audio");
      const expectedAudio = loop && reads === 6 ? excerpt(Buffer.from(clip.data, "base64")) : clip.data;
      assert(audio.every(p => p.audio_url === "data:audio/wav;base64," + expectedAudio));
      assert((raw.toString().match(/"type":"input_audio"/g) ?? []).length === audio.length && audio.length <= (folding ? 2 : 1));
      const audit = JSON.stringify(input), ids: string[] = audit.match(marker) ?? [];
      const omitted = report.nativeAudio?.omitted ?? 0, listed = report.nativeAudio?.listed ?? 0;
      if (phase === "listen" && omitted && !originalId) {
        assert(ids[0]);
        originalId = ids[0];
      }
      const replayed = !!originalId && !folding && (loop || reads === (phase === "listen" ? 1 : 2)) &&
        input.some((i, at) => i.type === "custom_tool_call" && i.input.includes("cam_read_audio") &&
          i.input.includes(originalId) && input[at + 1]?.call_id === i.call_id &&
          input[at + 1]?.output?.some?.((p: Json) => p.type === "input_audio"));
      const step = rows.filter(r => r.phase === phase).length + 1;
      const row = { phase, step, omitted, listed, audio: audio.length, ids: new Set(ids).size, reads, replayed };
      rows.push(row); log(row);
      stage = "sequence";
      if (folding) assert(omitted === 2 && !audio.length && ids.includes(originalId));
      const issued = receipts(journal);
      assert(issued.length <= 1 && (folding || audit.includes(phase === "listen" ? listenPrompt.split("\n")[0] : again)));
      if (loop && step >= 3) assert(issued[0]?.thread === thread && issued[0].turn === meta.turn_id);
      if (phase === "after") assert(listed && ids.includes(originalId));
      if (phase === "listen" && step > 1 && rows.at(-2)?.audio && !rows.at(-2)?.replayed) assert(omitted && originalId);
      if (offline) {
        const read = 'const r=await tools.' + replay + '({id:"' + originalId + '"});audio(r.content[0]);';
        const sequence = loop ? loopSequence(originalId) :
          phase === "listen" ? [discover, listen, 'text("next");', read] : folding ? [] : [discover, read];
        if (loop) checkLoop(input, sequence, step, reads, audio.length);
        pending.forEach(f => f());
        scripted(res, rows.length, sequence[step - 1], folding);
        return;
      }
      stage = "subscription route";
      assert(slot && routeOf(endpoint, req.headers)?.host === host && req.headers["chatgpt-account-id"] &&
        /^Bearer (?!sk-)\S+$/.test(req.headers.authorization ?? "") && !req.headers["x-api-key"]);
      const active = await subscription(app);
      assert(active === accountId && (!active || active === req.headers["chatgpt-account-id"]));
      stage = "limits";
      assert(phase && !failed && usage.requests === usage.metered && usage.requests < (compact ? 10 : 6) &&
        usage.input < 100000 && usage.output < 3000);
      const headers = forwardHeaders(req.headers, host);
      headers["x-codex-turn-metadata"] = JSON.stringify({ thread_id: thread, session_id: thread, turn_id: meta.turn_id });
      const sent = encodeBody(raw, enc);
      headers["content-length"] = String(sent.length);
      stage = "upstream";
      usage.requests++;
      const answer = await sendUpstream(target, { method: "POST", path: endpoint, headers, body: sent }, AbortSignal.timeout(60000));
      const reply = await buffer(answer.body);
      if (answer.status !== 200) { log({ status: answer.status }); throw Error(); }
      stage = "usage";
      const sse = decodeBody(reply, answer.headers["content-encoding"] as string | undefined)!.toString();
      const line = sse.split(/\r?\n/).find(s => s.startsWith("data:") && s.includes('"response.completed"'));
      const result = line && JSON.parse(line.slice(5)).response, u = result?.usage;
      assert(result?.model === model && Number.isSafeInteger(u?.input_tokens) && Number.isSafeInteger(u.output_tokens));
      usage.metered++; usage.input += u.input_tokens; usage.output += u.output_tokens;
      usage.cached += u.input_tokens_details?.cached_tokens ?? 0;
      log({ usage });
      pending.forEach(f => f());
      res.writeHead(answer.status, answer.headers).end(reply);
    } catch (err) {
      if (offline) console.error(err);
      failed = true;
      log({ stop: stage });
      res.writeHead(400).end("probe stopped");
    } finally { busy = false; }
  });
  peer.on("upgrade", (_, s) => { s.on("error", () => {}); s.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  try {
    const addr = peer.address(); assert(addr && typeof addr === "object");
    const url = "http://localhost:" + addr.port + "/backend-api/codex";
    const cfg = settings(dir, home, url, false);
    const env = { ...Object.fromEntries(Object.keys(process.env).map(k => [k, undefined])), ...systemEnv(), ...cfg.env,
      NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost",
      ...(offline ? { HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile, CODEX_SQLITE_HOME: profile,
        TMP: profile, TEMP: profile, TMPDIR: profile, OPENAI_API_KEY: "sk-offline-only", HTTP_PROXY: "http://127.0.0.1:1",
        HTTPS_PROXY: "http://127.0.0.1:1", ALL_PROXY: "http://127.0.0.1:1" } : {}) };
    const mcp = (name: string, args: string[], tool: string) => {
      const p = "mcp_servers." + name + ".";
      return [p + "command=" + JSON.stringify(process.execPath), p + "args=" + JSON.stringify(args),
        p + "cwd=" + JSON.stringify(cfg.work), p + 'default_tools_approval_mode="approve"',
        p + "enabled_tools=" + JSON.stringify([tool]),
        p + "env={" + Object.entries(cfg.env).map(([k, v]) => k + "=" + JSON.stringify(v)).join(",") + "}"];
    };
    const opts = cfg.options.filter(v => !/^(model=|model_reasoning_effort=|features\.code_mode|features\.respect_system_proxy)/.test(v));
    opts.push('model="' + model + '"', 'model_reasoning_effort="low"', "features.code_mode=true", "features.code_mode_only=true",
      "features.respect_system_proxy=" + !offline, "chatgpt_base_url=" + JSON.stringify(offline ? url.split("/backend-api")[0] : "https://chatgpt.com"),
      ...mcp(key, [server], "cam_read_audio"), ...mcp("studio", [join(import.meta.dirname, "astra-clips.ts"), "--mcp", "native", file, journal], "read_audio"));
    if (offline) {
      const catalog = join(dir, "catalog.json");
      writeFileSync(catalog, JSON.stringify({ models: [{
        slug: model, display_name: "Offline audio fixture", description: "Offline",
        default_reasoning_level: effort, supported_reasoning_levels: [{ effort, description: "Low" }],
        shell_type: "unified_exec", visibility: "list", supported_in_api: true, priority: 0,
        base_instructions: instructions, default_reasoning_summary: "none", support_verbosity: false,
        truncation_policy: { mode: "tokens", limit: 10000 }, input_modalities: ["text", "image", "audio"],
        supports_parallel_tool_calls: false, tool_mode: "code_mode_only", experimental_supported_tools: [],
      }] }));
      opts.push("model_catalog_json=" + JSON.stringify(catalog));
    }
    if (!offline) opts.push('forced_login_method="chatgpt"');
    const args = opts.flatMap(s => ["-c", s]);
    stage = "initialize";
    app = new AppServer(cli, args, env, join(dir, "client.log"));
    try {
      await app.initialize({ experimentalApi: true });
      stage = "config/read";
      const { config } = await app.request("config/read", { includeLayers: false });
      assert(config.model_provider === "openai" && config.openai_base_url === url && config.service_tier === tier &&
        config.model_reasoning_effort === effort && config.model === model && config.web_search === "disabled");
      assert(Object.entries(config.mcp_servers).every(([k, v]) => [key, "studio"].includes(k) || (v as Json).enabled === false));
      assert(!Object.values(config.plugins ?? {}).some((v: any) => v.enabled));
      if (!offline) {
        stage = "model/list";
        const { data } = await app.request("model/list", { modelProvider: "openai", includeHidden: false, limit: 100 });
        const available = data.some((m: Json) => m.model === model && !m.hidden && m.inputModalities.includes("audio") &&
          m.supportedReasoningEfforts.some((o: Json) => o.reasoningEffort === effort));
        log({ model, available, found: data.some((m: Json) => m.model === model),
          forced: config.forced_login_method === "chatgpt", packaged: !!packaged });
        accountId = await subscription(app);
        stage = "model/list";
        assert(available && config.forced_login_method === "chatgpt");
        log({ subscription: true, included: true, noCredits: true, model, audio: true, effort, tier });
        if (!slot) return;
        stage = "unused slot";
        writeFileSync(join(base, "slot-" + slot), "reserved\n", { flag: "wx" });
      }
      stage = "thread/start";
      const start = await app.request("thread/start", { ...cfg.start, model, serviceTier: tier, allowProviderModelFallback: false,
        baseInstructions: instructions, developerInstructions: instructions, environments: [] });
      thread = start.thread.id;
      assert(thread && start.model === model && start.modelProvider === "openai" && start.reasoningEffort === effort &&
        (!start.serviceTier || start.serviceTier === tier));
      const at = new Date().toISOString();
      writeSelection({ threadId: thread, unchecked: {}, auto: true, autoSince: at, autoAt: at, pinned: {} }, join(data, "selection"));
      await app.request("thread/name/set", { threadId: thread, name: "[CAM test] Native synthetic audio" });
      stage = "MCP";
      for (const name of [key, "studio"]) {
        const ready = await app.waitFor(n => n.method === "mcpServer/startupStatus/updated" && n.params.name === name && n.params.status !== "starting", 20000);
        assert(ready.params.status === "ready", offline ? JSON.stringify(ready.params) : name);
      }
      const list = await app.request("mcpServerStatus/list", { threadId: thread });
      const tools = list.data.flatMap((s: Json) => Object.keys(s.tools));
      assert(tools.length === 2 && tools.includes("cam_read_audio") && tools.includes("read_audio"));
      log({ offline, tools, model, effort });
      for (const name of compact ? ["listen", "compact", "after"] : ["listen"]) {
        phase = name; stage = phase;
        const from = app.notifications.length;
        if (phase === "compact") await app.request("thread/compact/start", { threadId: thread });
        else await app.request("turn/start", { threadId: thread, model, effort, serviceTier: tier,
          input: [text(phase === "listen" ? listenPrompt : again)] });
        const done = await app.waitFor(n => n.method === "turn/completed" && n.params.threadId === thread &&
          app.notifications.indexOf(n) >= from, offline ? 30000 : 150000);
        phase = "";
        assert(!failed && done.params.turn.status === "completed");
        stage = "verify " + name;
        const sent = rows.filter(r => r.phase === name);
        assert(sent.length && receipts(journal).length === 1);
        if (loop) assert.equal(sent.at(-1)?.reads, 6);
        if (name === "compact") continue;
        const reply = app.notifications.slice(from).filter(n => n.method === "item/completed" &&
          n.params.item.type === "agentMessage").at(-1)?.params.item.text?.trim();
        log({ phase: name, replayed: sent.at(-1)?.replayed, ...(!offline && {
          expected, heard: /^[3-6] (HIGHER|LOWER)$/.test(reply) ? reply : "unrecognized" }) });
        assert(sent.at(-1)?.replayed && (offline || reply === expected));
      }
    } finally {
      phase = "";
      try {
        if (thread) {
          const archived = !(await archiveThreads(app, [thread])).length;
          log({ archived, ...(!offline && { usage }) });
          assert(archived);
        }
      } finally { await app.stop(); }
    }
  } finally { peer.closeAllConnections(); peer.close(); closeConnections(); }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const loop = args.length === 2 && args[0] === "--offline" && args[1] === "--loop";
  if (loop) args.pop();
  const compact = args.at(-1) === "--compact";
  if (compact) args.pop();
  const [mode, slot] = args;
  assert((mode === "--offline" && args.length === 1) || (mode === "--preflight" && !compact && args.length === 1) ||
    (mode === "--online" && args.length === 2 && /^[123]$/.test(slot)));
  try { await run(mode === "--offline", slot, compact, loop); }
  catch (e) {
    log({ failed: stage });
    if (mode === "--offline") console.error(e);
    process.exitCode = 1;
  }
}
