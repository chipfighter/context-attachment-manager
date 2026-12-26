// Offline Codex 0.179 HTTP replay. No account, external endpoint or model.
// Run with node spike/transport/astra-load.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { isAbsolute, join } from "node:path";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { AppServer } from "../src/appserver.ts";
import { archiveThreads, text } from "../src/testkit.ts";
import { loopbackRequest, systemEnv } from "./v20-replay-host.ts";

type Json = Record<string, any>;
const model = "gpt-6.3-astra";
const mib = 1024 ** 2, seconds = 120, count = 13;
const budget = 32 * mib;
const clipBytes = 44 + seconds * 48000;
const capacity = Math.floor(64 * mib / (seconds * 48000));
const prefix = "data:audio/wav;base64,";
const marker = (i: number) => "LOAD-WAV-" + i;
const outputs = (q: Json): Json[] => q.input.filter((v: Json) => v.type === "custom_tool_call_output");

// Run the same generator in the CLI's Code Mode isolate and the fixture.
// 24 kHz mono PCM white noise, distinct reproducible seed per clip.
function wave(n: number, duration: number) {
  const size = duration * 48000;
  const bytes = new Uint8Array(size + 44);
  const header = new DataView(bytes.buffer);
  bytes.set([82,73,70,70,0,0,0,0,87,65,86,69,102,109,116,32,16,0,0,0,1,0,1,0,
    192,93,0,0,128,187,0,0,2,0,16,0,100,97,116,97]);
  header.setUint32(4, size + 36, true);
  header.setUint32(40, size, true);
  let seed = n;
  for (let i = 44; i < bytes.length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    bytes[i] = seed;
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const pairs = Array.from({length: 4096}, (_, i) => alphabet[i >> 6] + alphabet[i & 63]);
  const parts = [];
  for (let i = 0; i < bytes.length;) {
    let block = "";
    for (const end = Math.min(bytes.length, i + 3072); i < end; i += 3) {
      const v = bytes[i] << 16 | bytes[i+1] << 8 | bytes[i+2];
      block += pairs[v >> 12] + pairs[v & 4095];
    }
    parts.push(block);
  }
  return "data:audio/wav;base64," + parts.join("").slice(0, -1) + "=";
}

// The isolated fixture issues exactly one receipt per tool call. Preserve
// the receipt even after the audio ages out of the decoded JSON budget.
function project(raw: Buffer, cache: Map<number, string>) {
  const q = JSON.parse(raw.toString());
  const items = outputs(q);
  const extra = Buffer.byteLength(JSON.stringify({ type: "input_audio", audio_url: prefix })) +
    4 * Math.ceil(clipBytes / 3) + 1;
  let remaining = budget - Buffer.byteLength(JSON.stringify(q));
  for (let i = items.length; i > 0; i--) {
    const item = items[i - 1];
    assert.equal(item.call_id, "call_" + i);
    assert(Array.isArray(item.output) && item.output.every((p: Json) => p.type === "input_text"));
    assert.equal(item.output.filter((p: Json) => p.text === marker(i)).length, 1);
    if (remaining < extra) {
      cache.delete(i);
      continue;
    }
    if (!cache.has(i)) cache.set(i, wave(i, seconds));
    item.output.push({ type: "input_audio", audio_url: cache.get(i) });
    remaining -= extra;
  }
  const body = Buffer.from(JSON.stringify(q));
  assert.equal(body.length, budget - remaining);
  assert(body.length <= budget);
  return body;
}

async function receive(req: IncomingMessage, dummy: string) {
  assert(req.method === "POST" && loopbackRequest(req));
  assert(!req.headers.authorization || req.headers.authorization === "Bearer " + dummy);
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const c of req) {
    assert((length += c.length) <= 128 * mib);
    chunks.push(c);
  }
  const raw = decodeBody(Buffer.concat(chunks), req.headers["content-encoding"], 128 * mib);
  assert(raw);
  return raw;
}

async function listen(server: Server) {
  server.on("upgrade", (_req, socket) => {
    socket.on("error", () => {});
    socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return "http://127.0.0.1:" + address.port;
}

async function run(cli: string, managed: boolean, hashes: Map<number, string>) {
  const dir = join(import.meta.dirname, "../../local");
  mkdirSync(dir, { recursive: true });
  using temp = mkdtempDisposableSync(join(dir, "astra-load-"));
  const [profile, home, work] = ["profile", "home", "work"].map(v => join(temp.path, v));
  for (const d of [profile, home, work]) mkdirSync(d);
  const blocked = "http://127.0.0.1:1", dummy = "sk-offline-no-real-credentials";
  const env = { ...Object.fromEntries(Object.keys(process.env).map(k => [k, undefined])), ...systemEnv(),
    CODEX_HOME: home, CODEX_SQLITE_HOME: home, OPENAI_API_KEY: dummy,
    HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
    TMP: profile, TEMP: profile, TMPDIR: profile, HTTP_PROXY: blocked, HTTPS_PROXY: blocked,
    ALL_PROXY: blocked, NO_PROXY: "localhost,127.0.0.1", http_proxy: blocked,
    https_proxy: blocked, all_proxy: blocked, no_proxy: "localhost,127.0.0.1" };
  const version = execFileSync(cli, ["--version"], { env, windowsHide: true, encoding: "utf8" }).trim();
  console.log({version, managed, seconds, count, budget});
  let thread = "", issued = 0, failure: unknown;
  const cache = new Map<number, string>();
  const rows: { issued: number; hostBytes: number; upstreamBytes: number; clips: number[] }[] = [];
  let hostBytes = 0;
  const start = Date.now();
  const peer = createServer(async (req, res) => {
    try {
      const raw = await receive(req, dummy);
      const q = JSON.parse(raw.toString());
      assert.equal(q.model, model);
      assert(!q.input.some((v: Json) => v.type === "compaction_trigger"), "unexpected model compaction");
      const items = outputs(q);
      assert.equal(items.length, issued);
      const clips: number[] = [];
      for (const [index, item] of items.entries()) {
        const n = index + 1;
        assert.equal(item.call_id, "call_" + n);
        for (const p of Array.isArray(item.output) ? item.output : []) {
          if (p.type !== "input_audio") continue;
          assert(p.audio_url.startsWith(prefix));
          const wav = Buffer.from(p.audio_url.slice(prefix.length), "base64");
          assert.equal(wav.length, clipBytes);
          const hash = createHash("sha256").update(wav).digest("hex");
          if (!managed && !hashes.has(n)) hashes.set(n, hash);
          assert.equal(hash, hashes.get(n), "clip content mismatch");
          clips.push(n);
        }
      }
      const keep = Math.min(issued, managed ? 4 : capacity);
      assert.deepEqual(clips, Array.from({ length: keep }, (_, i) => issued - keep + i + 1));
      if (managed) assert(raw.length <= budget);
      const step = rows.push({ issued, hostBytes: managed ? hostBytes : raw.length, upstreamBytes: raw.length, clips });
      assert.equal(step, issued + 1);
      const rid = "resp_" + step;
      let item: Json;
      if (issued < count) {
        issued++;
        const input = managed ? 'text("' + marker(issued) + '");' : "audio((" + wave.toString() + ")(" + issued + "," + seconds + "));";
        item = { type: "custom_tool_call", namespace: "functions", name: "exec", input,
          call_id: "call_" + issued, id: "ctc_" + step, status: "completed" };
      } else {
        item = { type: "message", id: "msg_" + step, status: "completed", role: "assistant",
          content: [{ type: "output_text", text: "ACK", annotations: [] }] };
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const emit = (e: Json) => res.write("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n");
      emit({type: "response.created", response: {id: rid, model, status: "in_progress", output: []}});
      emit({type: "response.output_item.added", output_index: 0,
        item: {...item, status: "in_progress", content: []}});
      emit({type: "response.output_item.done", output_index: 0, item});
      emit({type: "response.completed", response: {id: rid, model, status: "completed", output: [item],
        usage: {input_tokens: 1000, output_tokens: 10, total_tokens: 1010, input_tokens_details: {cached_tokens: 0}}}});
      res.end();
    } catch (e) { failure ??= e; res.writeHead(400).end(); }
  });
  const upstream = await listen(peer);
  const relay = createServer(async (req, res) => {
    try {
      const raw = await receive(req, dummy);
      hostBytes = raw.length;
      assert(hostBytes < mib && !raw.includes('"type":"input_audio"'));
      const body = project(raw, cache);
      const out = request(upstream + "/responses", { method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": body.length } }, incoming => {
        res.writeHead(incoming.statusCode!, { "Content-Type": "text/event-stream" });
        incoming.pipe(res);
      });
      out.on("error", e => { failure ??= e; res.writeHead(502).end(); });
      out.end(body);
    } catch (e) { failure ??= e; res.writeHead(400).end(); }
  });
  const url = managed ? await listen(relay) : upstream;
  const args = [
    'model_provider="openai"', 'model="' + model + '"', 'model_reasoning_effort="low"',
    'openai_base_url="' + url + '/backend-api/codex"', 'chatgpt_base_url="' + url + '"',
    'project_doc_max_bytes=0', 'check_for_update_on_startup=false', 'analytics.enabled=false',
    'notify=[]', 'web_search="disabled"',
    ...["hooks","shell_tool","apps","multi_agent","image_generation","plugins","memories"].map(n=>"features."+n+"=false"),
  ].flatMap(k => ["-c", k]);
  const log = join(temp.path, "host.log");
  const app = new AppServer(cli, args, env, log);
  try {
    await app.initialize({experimentalApi: true});
    const started = await app.request("thread/start", {model, modelProvider: "openai", cwd: work,
      approvalPolicy: "never", sandbox: "read-only", ephemeral: false, baseInstructions: "Run the offline audio fixture."});
    thread = started.thread.id;
    assert.equal(started.model, model);
    const result = await app.request("turn/start", {threadId: thread, input: [text("Load clips.")], effort: "low"});
    const r = await app.waitFor(n => n.method === "turn/completed" && n.params.turn.id === result.turn.id, 150000);
    if (failure) throw failure;
    assert.equal(r.params.turn.status, "completed", r.params.turn.error?.message);
    assert.equal(rows.length, count + 1);
    const compactions = app.notifications.filter(n => n.method === "item/completed" &&
      n.params.item.type === "contextCompaction").length;
    assert.equal(compactions, managed ? 0 : count - capacity);
    assert.equal(new Set(hashes.values()).size, count);
    const delivered = new Set(rows.flatMap(r => r.clips));
    assert.equal(delivered.size, count);
    console.log(JSON.stringify({ managed, compactions, delivered: delivered.size, clipBytes,
      uniqueWavBytes: count * clipBytes, elapsedMs: Date.now() - start,
      peakHost: Math.max(...rows.map(r => r.hostBytes)), peakUpstream: Math.max(...rows.map(r => r.upstreamBytes)),
      totalHost: rows.reduce((sum,r) => sum + r.hostBytes, 0), totalUpstream: rows.reduce((sum,r) => sum + r.upstreamBytes, 0),
      overBudget: rows.filter(r => r.upstreamBytes > budget).length, rows }));
  } catch (e) {
    console.error(readFileSync(log,"utf8").slice(-1200));
    throw e;
  } finally {
    if (thread) await archiveThreads(app, [thread]);
    await app.stop();
    if (managed) {
      relay.closeAllConnections();
      relay.close();
    }
    peer.closeAllConnections();
    peer.close();
  }
  const files = readdirSync(home, {recursive: true, encoding: "utf8"}).filter(f => f.endsWith(thread + ".jsonl"));
  assert.equal(files.length, 1);
  console.log({managed, rolloutBytes: statSync(join(home, files[0])).size});
}

if (import.meta.main) {
  assert.equal(process.argv.length, 2);
  const cli = findCodexCli();
  assert(cli && isAbsolute(cli) && !/\.cmd$/i.test(cli));
  const hashes = new Map<number, string>();
  for (const managed of [false, true]) await run(cli, managed, hashes);
}
