// Desktop CLI + real stdio MCP + HTTP relay. Default peer is local and scripted.
// --preflight checks the signed-in client only. --online and --workspace use quota.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, mkdtempDisposableSync, readFileSync, writeFileSync, appendFileSync, openSync, closeSync, unlinkSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { decodeBody, encodeBody, outboundProxy } from "../../plugin/src/core/engine/transport.ts";
import { sendUpstream, closeConnections } from "../../plugin/src/core/engine/upstream.ts";
import { forwardHeaders, routeOf } from "../../plugin/src/proxy.ts";
import { AppServer } from "../src/appserver.ts";
import { archiveThreads, text } from "../src/testkit.ts";
import { root, settings } from "./v20-pilot-tools.ts";
import { loopbackRequest, systemEnv } from "./v20-replay-host.ts";
import { type Arm, excerpt, guidance, project, receipts, sample } from "./astra-clips.ts";

type Json = Record<string, any>;
const model = "gpt-6.3-astra", effort = "low";
const base = join(root, "local", "astra-audio");
const ask = "帮我听一下项目里的 take.wav，有几声短音？最后一声比第一声高还是低？只说结论，听不到就说听不到。";
const english = "Can you listen to take.wav in the project? How many beeps do you hear, and is the last higher or lower than the first? Just the answer. If you cannot hear it, say so.";
const endpoint = "/backend-api/codex/responses";
const modes: Arm[] = ["native", "discover", "guided", "carrier", "missing", "resume"];
const report = (obj: Json) => console.log(JSON.stringify(obj));

// Shared budget per batch across CLI invocations. Reserve before forwarding.
// A lost reply leaves the batch closed to further paid requests.
export function budget(batch: string, limits = { input: 200000, output: 5000, requests: 20, sessions: 6 }) {
  assert(/^[a-z0-9-]{1,42}$/.test(batch));
  const ledger = join(base, batch + ".jsonl");
  const rows = () => existsSync(ledger) ? readFileSync(ledger, "utf8").trim().split(/\r?\n/).map(l => JSON.parse(l)) : [];
  const record = (e: Json) => appendFileSync(ledger, JSON.stringify(e) + "\n");
  const total = () => rows().reduce((n, e) => ({
    sessions: n.sessions + Number(!!e.session), requests: n.requests + Number(!!e.request),
    metered: n.metered + Number(!!e.usage), input: n.input + (e.usage?.input_tokens ?? 0),
    cached: n.cached + (e.usage?.input_tokens_details?.cached_tokens ?? 0),
    output: n.output + (e.usage?.output_tokens ?? 0),
  }), { sessions: 0, requests: 0, metered: 0, input: 0, cached: 0, output: 0 });
  function check() {
    const n = total();
    assert(n.requests === n.metered && n.input < limits.input && n.output < limits.output &&
      n.requests < limits.requests, "usage limit or unmetered request");
  }
  return {
    total, start(arm: string) {
      check();
      assert(total().sessions < limits.sessions);
      record({ session: arm });
    },
    reserve() { check(); record({ request: true }); },
    finish(body: string) {
      const event = body.split(/\r?\n/).find(l => l.startsWith("data:") && l.includes('"response.completed"'));
      const usage = event && JSON.parse(event.slice(5)).response.usage;
      assert(usage && Number.isSafeInteger(usage.input_tokens) && Number.isSafeInteger(usage.output_tokens));
      record({ usage });
      report({ usage: total() });
      return { input: usage.input_tokens, cached: usage.input_tokens_details?.cached_tokens ?? null, output: usage.output_tokens };
    },
  };
}

function scripted(res: ServerResponse, n: number, arm: Arm, heard: boolean, compact = false) {
  const raw = arm === "native" || arm === "carrier";
  const tool = raw ? "read_audio" : "cam_listen";
  const args = arm === "resume" && n > 3 ? { file: "take.wav", segment: "v1@500-1500ms" } : { file: "take.wav" };
  const code = 'const r=await tools.mcp__studio__' + tool + '(' + JSON.stringify(args) + ');' +
    (raw ? "audio(r.content[0]);" : "text(r.content[0].text);");
  const phase = arm === "resume" && n > 3 ? n - 3 : n;
  const cmd = phase === 1 ? 'text(ALL_TOOLS.filter(t=>t.name.includes("studio")));' : code;
  const item = compact ? { type: "compaction", id: "comp_offline", encrypted_content: Buffer.from("offline").toString("base64") }
    : phase < 3 ? { type: "custom_tool_call", name: "exec", namespace: "functions", status: "completed",
    id: "ctc_" + n, call_id: "call_" + n, input: cmd } : { type: "message", role: "assistant", status: "completed",
      id: "msg_" + n, content: [{ type: "output_text", text: heard ? "attached" : "absent", annotations: [] }] };
  const response = { id: "resp_" + n, model, status: "in_progress", output: [] };
  res.writeHead(200, { "content-type": "text/event-stream" });
  const emit = (e: Json) => res.write("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n");
  emit({ type: "response.created", response });
  emit({ type: "response.output_item.added", output_index: 0, item: compact ? item : { ...item, status: "in_progress", content: [] } });
  emit({ type: "response.output_item.done", output_index: 0, item });
  emit({ type: "response.completed", response: { ...response, output: [item], status: "completed",
    usage: { input_tokens: 1000, output_tokens: 10, total_tokens: 1010, input_tokens_details: { cached_tokens: 0 } } } });
  res.end();
}

async function run(arm: Arm, mode: string, lang: string, batch?: string) {
  const offline = mode === "--offline", live = mode === "--online" || mode === "--workspace";
  const meter = live ? budget(batch!) : undefined;
  if (arm === "resume") assert(offline, "recovery probe only runs offline");
  let clip = sample();
  using temp = offline ? mkdtempDisposableSync(join(base, "offline-")) : undefined;
  const dir = temp?.path ?? mkdtempSync(join(base, arm + "-"));
  const workspace = mode === "--workspace";
  const home = offline ? join(dir, "home") : codexHome();
  const profile = join(dir, "profile"), journal = join(dir, "receipts.jsonl");
  if (offline) for (const d of [home, profile]) mkdirSync(d);
  const file = join(dir, workspace ? "project" : ".", "take.wav");
  if (workspace) mkdirSync(join(dir, "project"));
  writeFileSync(file, Buffer.from(clip.data, "base64"));
  const target = { host: "chatgpt.com", port: 443, secure: true,
    via: offline ? null : outboundProxy(process.env, undefined, "chatgpt.com") };
  const dummy = "sk-fake-fixture";
  const rows: Json[] = [];
  let thread = "", failure: unknown, active = false, turns = 0;
  let compacted = false, retried = false;
  let dropped: string | undefined;
  const expected = Buffer.from(clip.data, "base64").subarray(24044, 72044);
  const peer = createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
    const local = loopbackRequest(req) || (!offline && req.socket.remoteAddress === "127.0.0.1" &&
      req.headers.host === "localhost:" + req.socket.localPort && !req.headers.origin && req.url === endpoint);
    if (!active || failure || req.method !== "POST" || !local) { res.writeHead(404).end(); return; }
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c);
      const enc = req.headers["content-encoding"];
      const original = decodeBody(Buffer.concat(chunks), enc)!;
      const q = JSON.parse(original.toString());
      const meta = JSON.parse(String(req.headers["x-codex-turn-metadata"] ?? "{}"));
      if (offline && arm === "resume" && q.input?.some((i: Json) => i.type === "compaction_trigger")) {
        assert(!compacted);
        compacted = true;
        scripted(res, 100, arm, false, true);
        return;
      }
      assert(thread && meta.thread_id === thread && meta.turn_id && !meta.parent_thread_id && !meta.forked_from_thread_id, "unknown thread");
      assert(q.model === model && q.reasoning?.effort === effort && !q.previous_response_id && q.generate !== false && q.stream === true);
      const issued = receipts(journal);
      const replay = arm === "resume" && turns === 2;
      const data = replay ? excerpt(readFileSync(journal + ".v1.wav")) : clip.data;
      const out = project(q.input, issued, thread, meta.turn_id, data, arm === "missing");
      if (replay) {
        assert(q.input.some((v: Json) => v.type === "compaction"));
        if (out.injected) {
          const urls = out.input.flatMap(i => Array.isArray(i.output) ? i.output : [])
            .filter(p => p.type === "input_audio").map(p => p.audio_url);
          assert.equal(urls.length, 1);
          const wav = Buffer.from(urls[0].split(",")[1], "base64");
          assert(wav.subarray(44).equals(expected) && !wav.equals(Buffer.from(excerpt(readFileSync(file)), "base64")));
          if (!dropped) {
            dropped = urls[0];
            res.writeHead(503).end("offline retry");
            return;
          }
          assert.equal(dropped, urls[0]);
          retried = true;
        }
      }
      if (arm === "carrier") {
        // This probe only supports pass-through. Do not forward transformed pilots.
        const audio = JSON.stringify(out.input).split('"type":"input_audio"').length - 1;
        assert.equal(audio, out.carrier, "unexpected audio in carrier trial");
        assert.equal(out.carrier, issued.filter(r => r.turn === meta.turn_id).length, "pilot missing");
      }
      const raw = JSON.stringify(q.input);
      const audit = { step: rows.length + 1, turn: turns, issued: issued.filter(r => r.turn === meta.turn_id).map(r => r.tool),
        raw: raw.includes(clip.data), hostAudio: raw.split('"type":"input_audio"').length - 1,
        audioCall: q.input.some((x: Json) => x.type === "custom_tool_call" && /\baudio\s*\(/.test(x.input)),
        carrier: out.carrier, native: out.native, injected: out.injected, absent: out.absent };
      rows.push(audit); report(audit);
      q.input = out.input;
      if (arm === "guided" || arm === "missing") q.input.unshift({ type: "message", role: "developer",
        content: [{ type: "input_text", text: guidance }] });
      if (offline) {
        assert(!req.headers.authorization || req.headers.authorization === "Bearer " + dummy);
        if (audit.step === 3 && !(out.injected || out.native || out.absent)) {
          const x = q.input.at(-1);
          report({ last: x.type, outputType: typeof x.output, preview: JSON.stringify(x.output)?.slice(0, 260) });
        }
        scripted(res, audit.step, arm, !!(out.native + out.injected));
        return;
      }
      assert(meter && req.url === endpoint && routeOf(endpoint, req.headers)?.host === target.host);
      assert(req.headers["chatgpt-account-id"] && /^Bearer /.test(req.headers.authorization ?? ""));
      assert(rows.length <= (workspace ? 8 : 6), "session step limit");
      const body = encodeBody(Buffer.from(JSON.stringify(q)), enc);
      const headers = forwardHeaders(req.headers, target.host);
      headers["content-length"] = String(body.length);
      meter.reserve();
      const ans = await sendUpstream(target, { method: "POST", path: endpoint, headers, body }, AbortSignal.timeout(90000));
      const buffer: Buffer[] = [];
      for await (const c of ans.body) buffer.push(c);
      const reply = Buffer.concat(buffer);
      assert.equal(ans.status, 200, "unexpected status " + ans.status);
      meter.finish(decodeBody(reply, ans.headers["content-encoding"] as string | undefined)!.toString());
      res.writeHead(ans.status, ans.headers).end(reply);
    } catch (e) {
      failure ??= e;
      res.writeHead(400).end("audio experiment stopped");
    }
  });
  peer.on("upgrade", (_req, socket) => { socket.on("error", () => {}); socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  const addr = peer.address(); assert(addr && typeof addr === "object");
  const url = (offline ? "http://127.0.0.1:" : "http://localhost:") + addr.port + "/backend-api/codex";
  const cfg = settings(dir, home, url, false);
  const args = cfg.options.filter(s => !/^(model=|model_reasoning_effort=|features\.code_mode|mcp_servers\.studio\.)/.test(s))
    .filter(s => !(workspace && s.startsWith("features.shell_tool=")) && !(offline && s.startsWith("features.respect_system_proxy=")))
    .concat('model="' + model + '"', 'model_reasoning_effort="low"', "features.code_mode=true", "features.code_mode_only=true",
      "mcp_servers.studio.command=" + JSON.stringify(process.execPath),
      "mcp_servers.studio.args=" + JSON.stringify([join(import.meta.dirname, "astra-clips.ts"), "--mcp", arm, file, journal]),
      "mcp_servers.studio.cwd=" + JSON.stringify(cfg.work), 'mcp_servers.studio.default_tools_approval_mode="approve"');
  if (!offline && existsSync(join(home, "config.toml")) &&
    /^\[mcp_servers\.codex_attachment_manager\]/m.test(readFileSync(join(home, "config.toml"), "utf8")))
    args.push("mcp_servers.codex_attachment_manager.enabled=false");
  if (workspace) args.push("features.shell_tool=true");
  const blocked = "http://127.0.0.1:1";
  const env = offline ? { ...Object.fromEntries(Object.keys(process.env).map(k => [k, undefined])),
    ...systemEnv(), ...cfg.env, CODEX_SQLITE_HOME: home, OPENAI_API_KEY: dummy, HOME: profile, USERPROFILE: profile,
    APPDATA: profile, LOCALAPPDATA: profile, TMP: profile, TEMP: profile, TMPDIR: profile, HTTP_PROXY: blocked,
    HTTPS_PROXY: blocked, ALL_PROXY: blocked, NO_PROXY: "localhost,127.0.0.1" } :
    { ...cfg.env, OPENAI_API_KEY: undefined, OPENAI_BASE_URL: undefined, CODEX_THREAD_ID: undefined,
      CODEX_SESSION_ID: undefined, CODEX_APP_TOOLS_PIPE_PATH: undefined, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" };
  if (offline) args.push("chatgpt_base_url=" + JSON.stringify(url.split("/backend-api")[0]), "features.respect_system_proxy=false");
  const cli = findCodexCli();
  assert(cli, "Codex CLI required");
  const startApp = () => new AppServer(cli, args.flatMap(v => ["-c", v]), env, join(dir, "client.log"));
  let app = startApp();
  try {
    await app.initialize({ experimentalApi: true });
    const { config } = await app.request("config/read", { includeLayers: false });
    assert.equal(config.openai_base_url, url);
    assert.equal(config.model_provider, "openai");
    assert.equal(config.service_tier, "default");
    assert(config.mcp_servers?.studio?.command);
    assert(!Object.entries(config.mcp_servers).some(([k, v]) => k !== "studio" && (v as Json).enabled !== false));
    if (!offline) assert.equal((await app.request("account/read", { refreshToken: false })).account?.type, "chatgpt");
    report({ mode, arm, lang, ready: true });
    if (!offline && !meter) return;
    meter?.start(arm);
    const started = await app.request("thread/start", { ...cfg.start, model, baseInstructions: workspace ? undefined :
      "Answer the user's question briefly. The studio tools have access to the project recordings. Do not read other files. Do not guess. If no real sound arrives say you cannot hear it." });
    thread = started.thread.id;
    const ready = await app.waitFor(e => e.method === "mcpServer/startupStatus/updated" &&
      e.params.name === "studio" && e.params.status !== "starting", 15000);
    assert.equal(ready.params.status, "ready", ready.params.error ?? "MCP did not start");
    assert(started.model === model && started.reasoningEffort === effort && started.modelProvider === "openai");
    assert(!started.serviceTier || started.serviceTier === "default");
    await app.request("thread/name/set", { threadId: thread, name: "[CAM test] Synthetic audio route" });
    async function send(prompt: string) {
      turns++;
      active = true;
      const { turn } = await app.request("turn/start", { threadId: thread, input: [text(prompt)], effort, model, serviceTier: "default" });
      const done = await app.waitFor(e => e.method === "turn/completed" && e.params.turn.id === turn.id, offline ? 30000 : 135000);
      active = false;
      if (failure) throw failure;
      assert.equal(done.params.turn.status, "completed", done.params.turn.error?.message);
      const msg = app.notifications.filter(e => e.method === "item/completed" && e.params.item.type === "agentMessage" &&
        e.params.turnId === turn.id).map(e => e.params.item.text).join(" ");
      return msg;
    }
    const answer = await send(lang === "en" ? english : ask);
    const summary: Json = { arm, lang, answer, expected: [clip.count, clip.rising ? "higher" : "lower"], rows };
    report({ arm, answer, expected: summary.expected });
    if (workspace && lang === "zh" && rows.length <= 4 && rows.at(-1)?.injected === 1 && meter!.total().requests <= 16) {
      const previous = clip;
      do { clip = sample(); } while (clip.count === previous.count || clip.rising === previous.rising);
      writeFileSync(file, Buffer.from(clip.data, "base64"));
      const revised = await send("我把同名文件重新导出了一版。再听一下，现在几声，最后一声比第一声高还是低？只说结论。");
      summary.revision = { revised, expected: [clip.count, clip.rising ? "higher" : "lower"] };
      report(summary.revision);
    }
    if (offline) {
      assert.equal(rows.length, 3);
      assert.equal(rows[2].raw, arm === "native");
      assert.equal(rows[2].native, Number(arm === "native"));
      assert.equal(rows[2].injected, Number(!["native", "missing"].includes(arm)));
      assert.equal(rows[2].carrier, Number(arm === "carrier"));
      assert.equal(rows[2].absent, Number(arm === "missing"));
      assert.equal(answer, arm === "missing" ? "absent" : "attached");
      if (arm === "guided") {
        assert.equal(await send("只回复收到。"), "absent");
        assert.equal(rows[3].injected, 0);
      }
      if (arm === "resume") {
        active = true;
        const before = app.notifications.length;
        await app.request("thread/compact/start", { threadId: thread });
        const done = await app.waitFor(e => e.method === "turn/completed" && app.notifications.indexOf(e) >= before, 20000);
        assert.equal(done.params.turn.status, "completed", done.params.turn.error?.message);
        assert(compacted);
        active = false;
        await app.stop();
        const old = clip;
        do { clip = sample(); } while (clip.rising === old.rising);
        writeFileSync(file, Buffer.from(clip.data, "base64"));
        app = startApp();
        await app.initialize({ experimentalApi: true });
        await app.request("thread/resume", { threadId: thread, cwd: cfg.work, approvalPolicy: "never", sandbox: "read-only" });
        assert.equal(await send("回听第一版 0.5 到 1.5 秒。"), "attached");
        assert(retried && Number(rows.length) === 6 && receipts(journal).length === 2);
        report({ compacted, restarted: true, overwritten: true, retried, pcmBytes: expected.length });
      }
    }
    const history = readFileSync(started.thread.path, "utf8").split(/\r?\n/).filter(Boolean)
      .map(line => JSON.parse(line)).filter(e => e.type === "response_item" && e.payload.type === "custom_tool_call_output");
    const clips = history.flatMap(e => Array.isArray(e.payload.output) ? e.payload.output : [])
      .filter(p => p.type === "input_audio").map(p => Buffer.from(p.audio_url.split(",")[1], "base64").length);
    if (offline) assert.deepEqual(clips, arm === "native" ? [192044] : arm === "carrier" ? [2444] : []);
    report({ historyClipBytes: clips });
    writeFileSync(join(dir, "summary.json"), JSON.stringify({ ...summary, historyClipBytes: clips }, null, 2));
  } finally {
    active = false;
    try {
      if (thread) {
        const errors = await archiveThreads(app, [thread]);
        report({ archived: errors.length === 0 });
        assert.equal(errors.length, 0);
      }
    } finally {
      await app.stop();
      peer.closeAllConnections(); peer.close(); closeConnections();
    }
  }
}
if (import.meta.main) {
  const [mode = "--offline", arm, lang = "zh", batch] = process.argv.slice(2);
  assert(["--offline", "--preflight", "--online", "--workspace"].includes(mode));
  assert(!arm || modes.includes(arm as Arm));
  assert(["zh", "en"].includes(lang));
  mkdirSync(base, { recursive: true });
  if (mode === "--online" || mode === "--workspace") {
    assert(arm && batch && /^[a-z0-9-]{1,42}$/.test(batch));
    const lock = join(base, batch + ".lock");
    closeSync(openSync(lock, "wx"));
    try { await run(arm as Arm, mode, lang, batch); } finally { unlinkSync(lock); }
  } else for (const name of (arm ? [arm as Arm] : mode === "--offline" ? modes : ["guided" as Arm])) await run(name, mode, lang);
}
