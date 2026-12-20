// Offline #33 fixture. An isolated app-server uses only a loopback Responses service.
// Run: node spike/transport/issue33-ws-host.ts [--builtin | --managed [--steps=52] [--guard | --uniform | --groups | --production] [--fallback] [--rebase]] [--deflate] [--large]
// --builtin selects Codex's OpenAI provider with a dummy key and both URLs pinned to loopback.
// --rebase checks a managed reconnect at the first image-producing tool of the long turn.
// --production --effort-change starts at high and requests low for the first turn.
// --screenshots [--deflate] exercises production with 30 distinct capture_screen calls in one turn.
// For paired real CLI replays use node spike/transport/v20-replay-host.ts.
// For the text-only replay use node spike/transport/v20-log-host.ts.
// For the Code Mode declaration comparison use node spike/transport/v20-declarations-host.ts.
// For short, consecutive usage reports use node spike/transport/v20-feedback-host.ts.
// Reports describe the client protocol only. No real model or cache is involved.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { constants, deflateRawSync, gunzipSync, inflateRawSync, zstdDecompressSync } from "node:zlib";
import { findCodexCli, runCodex } from "../../plugin/src/adapters/codex/codexcli.ts";
import { AppServer } from "../src/appserver.ts";
import { text, png } from "../src/testkit.ts";
import { fixtureTool, layout, loopbackRequest, replayLimit, systemEnv, textStep, toolCount } from "./v20-replay-host.ts";

type Json = Record<string, any>;
const replay = process.argv.includes("--replay-native") || process.argv.includes("--replay-managed");
const enforce = replay && process.env.CAM_FIXTURE_ENFORCE === "1";
const unknownLimit = enforce && process.env.CAM_FIXTURE_UNKNOWN === "1";
let denials = 0;
let abortRetries: (error: Error) => void;
const stopRetries = new Promise<never>((_, reject) => { abortRetries = reject; });
if (replay && (process.argv.length !== 3 || process.env.CAM_FIXTURE_ROOT !== process.cwd()))
  throw Error("Use node spike/transport/v20-replay-host.ts");
const cli = replay ? process.env.CAM_FIXTURE_CLI : process.platform === "win32" ? "codex.exe" : findCodexCli();
if (!cli) throw Error("Codex CLI unavailable");
const base = replay ? process.cwd() : resolve(import.meta.dirname, "../../local/issue33-ws-host");
mkdirSync(base, { recursive: true });
const scratch = mkdtempSync(join(base, "run-"));
const [home, data, work, profile] = ["codex", "cam", "work", "profile"].map(n => join(scratch, n));
for (const dir of [home, data, work, profile]) mkdirSync(dir);
if (replay) process.chdir(work);
const proxy = "http://127.0.0.1:1";
const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env)
  .filter(k => replay || /^(OPENAI|CODEX|CAM_|AZURE|CHATGPT|ANTHROPIC|GEMINI|NODE_|XDG_|GIT_)/i.test(k)).map(k => [k, undefined]));
if (replay) Object.assign(env, systemEnv());
Object.assign(env, {
  CODEX_HOME: home, CODEX_SQLITE_HOME: home, CAM_DATA_DIR: data, CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1",
  TEMP: profile, TMP: profile, TMPDIR: profile, USERPROFILE: profile, HOME: profile, LOCALAPPDATA: profile, APPDATA: profile,
  HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: "localhost,127.0.0.1",
  http_proxy: proxy, https_proxy: proxy, all_proxy: proxy, no_proxy: "localhost,127.0.0.1",
});
const model = "gpt-6.2-sol";
const fixtureKey = "sk-test-only-not-a-real-key";
let dummyAuth = 0, noAuth = 0;
function authorized(headers: IncomingHttpHeaders) {
  if (!enforce) return true;
  if (headers.authorization === undefined) { noAuth++; return true; }
  if (headers.authorization !== "Bearer " + fixtureKey) return false;
  dummyAuth++;
  return true;
}
const rebase = process.argv.includes("--rebase");
const screenshots = process.argv.includes("--screenshots");
if (screenshots && process.argv.slice(2).some(a => !["--screenshots", "--production", "--deflate"].includes(a)))
  throw Error("--screenshots uses 30 production calls and supports only --deflate");
const production = screenshots || process.argv.includes("--production") || process.argv.includes("--replay-managed");
const effortChange = process.argv.includes("--effort-change");
if (effortChange && !production) throw Error("--effort-change requires --production");
if (production && rebase) throw Error("production cannot force a rebase");
const grouped = production || process.argv.includes("--groups");
const uniform = process.argv.includes("--uniform");
if (grouped && (uniform || process.argv.includes("--guard"))) throw Error("use one visual trial at a time");
const guard = process.argv.includes("--guard");
if (uniform && (!rebase || !process.argv.includes("--large") || guard)) throw Error("--uniform requires --rebase --large without --guard");
if (guard && !rebase) throw Error("--guard requires --rebase");
const managed = grouped || rebase || process.argv.includes("--managed");
const fallback = process.argv.includes("--fallback");
const deflate = replay || process.argv.includes("--deflate");
const large = replay || process.argv.includes("--large");
let compressedFrames = 0;
if (guard && fallback) throw Error("use only one fallback probe at a time");
if (fallback && !managed) throw Error("--fallback requires --managed");
const steps = screenshots ? 30 : Number(process.argv.find(a => a.startsWith("--steps="))?.slice(8) ?? 52);
if (!Number.isInteger(steps) || steps < 3 || steps > 100) throw Error("Expected 3-100 steps");
const builtin = replay || managed || process.argv.includes("--builtin");
const provider = builtin ? "openai" : "fixture";
const tool = screenshots || replay ? "capture_screen" : rebase || grouped ? "imagegen" : managed ? "imagegen_stage" : "read_stage";
const sessionsDir = join(home, "sessions"), dir = join(data, "selection");
// Even module-level defaults such as language and data paths must use the fixture profile.
process.env.CAM_DATA_DIR = data;
process.env.CODEX_HOME = home;
const { groups } = await import("./issue33-groups.ts");
const { generatedPreview, previewPng } = await import("./issue33-generated-preview.ts");
const { manageSocket } = await import("../../plugin/src/adapters/codex/ws.ts");
const { WsRecovery } = await import("../../plugin/src/adapters/codex/ws-recovery.ts");
const reconnects = new WsRecovery();
const { readSelection, writeSelection } = await import("../../plugin/src/core/selection.ts");
const { loadVerifiedThreadIndex, verifiedImages } = await import("../../plugin/src/adapters/codex/thread-index.ts");
const { rewriteBody } = await import("../../plugin/src/adapters/codex/engine.ts");
const { ReplayPressure, replayTarget } = await import("../../plugin/src/adapters/codex/replay.ts");
// In the unknown-limit experiment only the mock provider knows its ceiling.
// The HTTP bridge receives one real rejection at a time, never a size hint.
const book = unknownLimit ? new ReplayPressure() : undefined;
const httpBudget = unknownLimit ? replayTarget() : replayLimit;
if (unknownLimit && httpBudget !== 32 * 1024 ** 2) throw Error("Expected the default replay target");
const { decodeBody } = await import("../../plugin/src/core/engine/transport.ts");
const logs = enforce && process.env.CAM_FIXTURE_LOGS === "1"
  ? await (await import("./v20-log-host.ts")).logTrial(managed, sessionsDir, dir) : null;
const declarations = enforce && process.env.CAM_FIXTURE_DECLARATIONS
  ? await (await import("./v20-declarations-host.ts")).trial(process.env.CAM_FIXTURE_DECLARATIONS, home, data) : null;
const feedback = enforce && managed && process.env.CAM_FIXTURE_FEEDBACK
  ? (await import("./v20-feedback-host.ts")).trial(process.env.CAM_FIXTURE_FEEDBACK) : null;
const replayTool = feedback?.tool ?? fixtureTool;
const replayText = feedback?.textStep ?? textStep;
const version = runCodex(cli, ["--version"], { ...process.env, ...env }).output.match(/[\d.]+/)?.[0];
const samples: string[] = [];
const executions: number[] = [];
const calls: string[] = [];
let turnStarted = 0;
const losses = new Set(feedback ? [] : logs ? [logs.logCount] : [4, 6, 8]);
let expectedPreview: string | null = null;
function fixtureImage(n: number) {
  if (screenshots || feedback) return png(640, 360, (x, y) => {
    if (y < 32) return [39, 45, 51];
    if (x < 130) return y >= 36 + n * 10 && y < 45 + n * 10 ? [25, 105, 226] : [233, 235, 240];
    if (x > 165 && x < 570 && y > 68 && y < 305 && y % 26 < 16)
      return x < 180 + n * 12 ? [120, 165, 233] : [230, 230, 235];
    return [249, 250, 253];
  });
  if (!large) return png(32, 32, () => [40 + n, 50, 130]);
  // Force the 64-bit payload length form, even under permessage-deflate.
  let seed = 31337 + n;
  const byte = () => (seed = Math.imul(seed, 1664525) + 1013904223) >>> 24;
  return png(256, 256, () => [byte(), byte(), byte()]);
}
const actions: Json[] = [];
let phase = "start", threadId = "", count = 0, pendingCalls = 0, decline = false, sockets = 0;
type Fault = "drop" | "afterTool" | "interrupt" | "malformed" | "switch" | "none";
let fault: Fault = "none";
let interrupt: (() => void) | undefined;
const live = new Set<Duplex>();
const track = (entry: Json) => {
  actions.push({ phase, ...entry });
  const { fields, client, headers, meta, notices, input, ...rest } = entry;
  console.log(JSON.stringify({ phase, ...rest, input: input?.length > 3 ? input.length : input,
    ...(meta && { turn: meta.turn, kind: meta.kind, window: meta.window }) }));
};
const labels = new Map<string, number>();
function label(id: unknown) {
  if (id == null) return null;
  const key = JSON.stringify(id);
  if (!labels.has(key)) labels.set(key, labels.size + 1);
  return labels.get(key);
}
function metadata(fields: Json) {
  const raw = fields["x-codex-turn-metadata"];
  const m = typeof raw === "string" ? JSON.parse(raw) : raw ?? {};
  return { thread: m.thread_id === threadId, turn: label(m.turn_id), window: label(m.window_id), kind: m.request_kind,
    root: label(m.root_turn_id), clientTurnMatches: fields.turn_id === m.turn_id, keys: Object.keys(m) };
}

// Independent loopback peer. The optional RFC 7692 mode uses no shared compression history.
function frame(op: number, payload: Buffer): Buffer {
  const compress = deflate && op === 1;
  if (compress) payload = deflateRawSync(payload, { finishFlush: constants.Z_SYNC_FLUSH }).subarray(0, -4);
  if (payload.length >= 65536) throw Error("Large mock event");
  const header = payload.length < 126 ? Buffer.from([128 | op, payload.length]) :
    Buffer.from([128 | op, 126, payload.length >> 8, payload.length & 255]);
  if (compress) header[0] |= 64;
  return Buffer.concat([header, payload]);
}
const normalClose = frame(8, Buffer.from([0x03, 0xe8]));
function receiver(socket: Duplex, wire: string, message: (body: Buffer, encoded: number) => void) {
  let pending = Buffer.alloc(0);
  let encoded = 0;
  let compressed = false;
  const fragments: Buffer[] = [];
  return (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const op = pending[0] & 15, fin = pending[0] & 128, length = pending[1] & 127;
      const start = length === 127 ? 10 : length === 126 ? 4 : 2;
      if (pending.length < start + 4) return;
      const bytes = length === 127 ? Number(pending.readBigUInt64BE(2)) : length === 126 ? pending.readUInt16BE(2) : length;
      if (!(pending[1] & 128) || (pending[0] & (deflate ? 48 : 112)) || bytes > 8 * 1024 * 1024) { socket.destroy(); return; }
      if (pending.length < start + 4 + bytes) return;
      if (op === 1) compressed = !!(pending[0] & 64);
      const part = pending.subarray(start + 4, start + 4 + bytes);
      for (let i = 0; i < bytes; i++) part[i] ^= pending[start + (i & 3)];
      pending = pending.subarray(start + 4 + bytes);
      if (op === 8) {
        if (rebase || declarations) track({ wire, event: "peer-close", code: part.length >= 2 ? part.readUInt16BE(0) : null });
        socket.end(frame(op, part));
        return;
      }
      if (op === 9) { socket.write(frame(10, part)); continue; }
      if (op === 10) continue;
      encoded += start + 4 + bytes;
      fragments.push(part);
      if (fin) {
        if (compressed) fragments.push(Buffer.from([0, 0, 255, 255]));
        const raw = Buffer.concat(fragments.splice(0));
        try {
          if (compressed) compressedFrames++;
          message(compressed ? inflateRawSync(raw, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: 8 * 1024 * 1024 }) : raw, encoded);
          encoded = 0;
        } catch { socket.destroy(); }
      }
    }
  };
}

const compaction = () => ({ type: "compaction", id: "comp_" + count,
  encrypted_content: Buffer.from("compact " + count).toString("base64") });
function respond(wire: string, bytes: Buffer, headers: IncomingHttpHeaders, emit: (e: Json) => void, socket?: Duplex, encoded?: number) {
  const raw = bytes.toString(), req = JSON.parse(raw);
  const meta = wire === "http" ? headers : req.client_metadata ?? {};
  const step = ++count;
  const rid = "resp_" + step;
  const input = req.input?.map((i: Json) => i.type === "message" ? i.role : i.type);
  // Preserve wire order at screenshot rollovers. Unknown images show up as 0 and fail the check.
  const images = screenshots || replay
    ? req.input.flatMap((item: Json) => [item.content, item.output].flatMap(parts => Array.isArray(parts)
      ? parts.filter(p => p.type === "input_image").map(p => samples.indexOf(p.image_url) + 1) : []))
    : samples.flatMap((sample, i) => Array(raw.split(sample).length - 1).fill(i + 1));
  if (expectedPreview) images.push(...Array(raw.split(expectedPreview).length - 1).fill("2+"));
  const outputs: Json[] = replay ? req.input.filter((i: Json) =>
    i.type === "function_call_output" || (logs?.mcp && i.type === "custom_tool_call_output")) : [];
  // The MCP subprocess, unlike a dynamic tool, does not issue an app-server item/tool/call.
  const mcpResult = logs?.mcp && outputs.some(o => o.type === "custom_tool_call_output");
  const executed = executions.length + (mcpResult ? 1 : 0);
  const delta = replay && !!req.previous_response_id && outputs.length === 1;
  const denied = enforce && bytes.length > replayLimit ? (socket ? 1009 : 413) : undefined;
  const dropped = replay && !denied && !!socket && req.generate !== false && losses.delete(executed);
  const usage = feedback && req.generate !== false && !denied && !dropped ? feedback.usage(executed) : undefined;
  track({ wire, step, event: req.type, bytes: bytes.length, prev: req.previous_response_id, generate: req.generate,
    ...(feedback ? { usage, measuredAt: Date.now() } : {}),
    ...(declarations ? { declarations: declarations.inspect(req) } : {}),
    ...(replay ? { executed, encoded, delta, dropped, denied, outputs: outputs.length, atMs: Date.now() - turnStarted,
      orderValid: outputs.every((o, i) => o.call_id === calls[delta ? executed - 1 : i]),
      ...(logs ? { logs: logs.observe(req, outputs, !denied && !dropped) } : {
        logsValid: executions.every(n => !replayText(n) || (delta && n !== executed) || raw.includes(JSON.stringify(layout(n)))) }) } : {}),
    ...(screenshots ? { captured: samples.length } : {}),
    ...(effortChange ? { effortUpdate: req.input?.findLast((i: Json) => i.type === "configuration_update")?.reasoning?.effort } : {}),
    cache: label(req.prompt_cache_key), tools: label(req.tools), meta: metadata(meta), input, images,
    additional: req.input?.filter((i: Json) => i.type === "additional_tools").length,
    declared: req.input?.some((i: Json) => i.role === "developer" && JSON.stringify(i).includes(tool)),
    ...(managed ? { ids: [...new Set(raw.match(/IMG-\d+/g) ?? [])] } : {}),
    fields: Object.keys(req), client: Object.keys(req.client_metadata ?? {}) });
  if (req.type && req.type !== "response.create") return;
  if (denied) {
    if (socket) socket.end(frame(8, Buffer.from([0x03, 0xf1]))); // RFC 6455: message too big
    if (++denials >= 10) abortRetries(Error("Fixture refusal budget exhausted"));
    return;
  }
  if (dropped && socket) {
    track({ event: "injected", sequence: executed });
    if (executed === 8) decline = true;
    socket.destroy();
    return;
  }
  const target = fault === "afterTool" ? input?.includes("function_call_output") : fault !== "none";
  if (req.generate !== false && socket && target) {
    const injected = fault;
    fault = "none";
    track({ wire, event: injected });
    if (injected === "interrupt") {
      emit({ type: "response.created", response: { id: rid, model, status: "in_progress", output: [] } });
      interrupt?.();
      return;
    }
    if (injected === "malformed") {
      socket.write(frame(1, Buffer.from("{bad-json")));
      setTimeout(() => {
        if (!socket.destroyed) {
          track({ wire, event: "malformed-timeout" });
          socket.destroy();
        }
      }, 1200).unref();
      return;
    }
    if (injected === "switch") decline = true;
    socket.destroy();
    return;
  }
  const output: Json[] = [];
  emit({ type: "response.created", response: { id: rid, model, status: "in_progress", output: [] } });
  if (req.generate !== false) {
    let item: Json;
    if (input.includes("compaction_trigger")) item = compaction();
    else if (pendingCalls > 0) {
      pendingCalls--;
      const sequence = executed + 1;
      item = declarations ? declarations.probe(step) : logs ? logs.call(sequence, step) : { type: "function_call", name: replay ? replayTool(sequence) : tool, call_id: "call_" + step, id: "fc_" + step,
        arguments: replay ? JSON.stringify({ sequence }) : "{}", status: "completed" };
      if (replay) calls.push(item.call_id);
    } else {
      item = { type: "message", role: "assistant", content: [{ type: "output_text", text: feedback?.answer(phase) ?? "ACK", annotations: [] }], id: "msg_" + step, status: "completed" };
    }
    output.push(item);
    const added = item.type === "compaction" ? item : { ...item, status: "in_progress", content: [] };
    emit({ type: "response.output_item.added", output_index: 0, item: added });
    emit({ type: "response.output_item.done", output_index: 0, item });
  }
  emit({ type: "response.completed", response: { id: rid, model, status: "completed", output, usage } });
  // No sleep or app-server notification between the final answer and the wire close.
  if (!managed && socket && phase === "next" && output[0]?.role === "assistant") {
    socket.write(normalClose);
    track({ wire, event: "close1000" });
  }
}
const server = createServer(async (req, res) => {
  try {
    if (replay && (!loopbackRequest(req) || !authorized(req.headers))) { res.writeHead(403).end(); return; }
    const compact = req.url?.endsWith("/responses/compact");
    if (req.method !== "POST" || !(req.url?.endsWith("/responses") || compact)) { res.writeHead(404).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    let body: Buffer = Buffer.concat(chunks);
    const original = body;
    let encoded = body.length, confirm: (() => void) | undefined;
    if (!replay || !managed || compact) {
      if (req.headers["content-encoding"] === "zstd") body = zstdDecompressSync(body);
      if (req.headers["content-encoding"] === "gzip") body = gunzipSync(body);
    }
    if (compact) {
      const input = JSON.parse(body.toString()).input;
      track({ wire: "compact", meta: metadata(req.headers), input: input.map((i: Json) => i.role ?? i.type) });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ output: [compaction()] }));
      return;
    }
    const pressure = book?.open();
    if (managed) {
      const m = JSON.parse(String(req.headers["x-codex-turn-metadata"] ?? "{}"));
      if (m.thread_id !== threadId) throw Error("Unexpected thread");
      const encoding = req.headers["content-encoding"];
      const rewritten = replay ? rewriteBody(original, encoding, threadId, sessionsDir, dir, m.turn_id, null, undefined, {
        resumeGroups: reconnects.imageTurn(threadId) === m.turn_id,
        replayBudget: { dir, limit: httpBudget, pressure, stage(save) { confirm = save; } },
      }) : rewriteBody(body, undefined, threadId, sessionsDir, dir, m.turn_id);
      encoded = rewritten.body.length;
      body = replay ? decodeBody(rewritten.body, encoding)! : rewritten.body;
      report({ frame: "http", rewrite: rewritten.report });
    }
    if (enforce && body.length > replayLimit) {
      respond("http", body, req.headers, () => {}, undefined, encoded);
      const requestStep = count;
      res.writeHead(413, { "Content-Type": "application/json" });
      if (pressure) res.once("finish", () => {
        pressure.reject(body.length);
        track({ event: "pressure", requestStep, bytes: body.length });
      });
      const message = unknownLimit ? "Payload too large" : "Fixture request exceeds 1 MiB";
      res.end(JSON.stringify({ error: { message, type: "invalid_request_error" } }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    respond("http", body, req.headers, e => res.write("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n"), undefined, encoded);
    if (confirm) {
      const save = confirm, requestStep = count;
      res.once("finish", () => {
        save();
        if (pressure) track({ event: "confirmed", requestStep, bytes: body.length });
      });
    }
    res.end();
  } catch { res.destroy(); }
});
server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => {});
  // The managed bridge checks client auth and forwards no credentials.
  if (replay && (!loopbackRequest(req) || (!managed && !authorized(req.headers)))) { socket.destroy(); return; }
  const key = req.headers["sec-websocket-key"];
  if (!key || !req.url?.endsWith("/responses")) { socket.destroy(); return; }
  const wire = "ws" + ++sockets;
  track({ wire, event: "upgrade", status: decline ? 426 : 101, meta: metadata(req.headers), headers: Object.keys(req.headers) });
  if (decline) { socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); return; }
  live.add(socket);
  socket.once("close", () => live.delete(socket));
  const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  if (deflate && !req.headers["sec-websocket-extensions"]?.includes("permessage-deflate")) {
    track({ event: "missing-deflate-offer" });
    socket.destroy();
    return;
  }
  const extension = deflate ? "Sec-WebSocket-Extensions: permessage-deflate; client_no_context_takeover; server_no_context_takeover\r\n" : "";
  socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept + "\r\n" + extension + "\r\n");
  const read = receiver(socket, wire, (body, encoded) =>
    respond(wire, body, req.headers, e => socket.write(frame(1, Buffer.from(JSON.stringify(e)))), socket, encoded));
  socket.on("data", read);
  read(head);
});
function report(stats: Json) {
  const r = stats.rewrite;
  track({ event: "bridge", frame: stats.frame, reason: stats.reason, turn: label(stats.turnId), delta: stats.delta,
    waited: stats.waited, upBytes: stats.upBytes, requestBytes: stats.requestBytes, sources: r?.images, sent: stats.wireImages,
    labeled: r?.labeled, replaced: r?.replaced?.length, listed: r?.compacted?.listed, resent: r?.compacted?.resent });
}
async function listen(endpoint: typeof server) {
  await new Promise<void>(r => endpoint.listen(0, "127.0.0.1", r));
  const addr = endpoint.address();
  if (!addr || typeof addr === "string") throw Error("No loopback port");
  return addr.port;
}
const port = await listen(server);
const bridge = createServer();
bridge.on("request", (req, res) => server.emit("request", req, res));
bridge.on("upgrade", async (req, client, head) => {
  client.on("error", () => {});
  if (replay && (!loopbackRequest(req) || !authorized(req.headers))) { client.destroy(); return; }
  // Startup prewarm may precede the thread/start reply.
  for (let i = 0; !threadId && i < 100 && !client.destroyed; i++) await sleep(5);
  if (client.destroyed) return;
  const key = req.headers["sec-websocket-key"];
  if (!key || !threadId || req.headers["thread-id"] !== threadId) { client.destroy(); return; }
  const recovery = screenshots || replay ? reconnects.open(threadId) : undefined;
  if (decline || ((screenshots || replay) && !recovery)) {
    track({ event: "upgrade", status: 426 });
    client.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    return;
  }
  const socket = createConnection({ host: "127.0.0.1", port });
  const close = () => { socket.destroy(); client.destroy(); };
  for (const stream of [client, socket]) { stream.on("error", close); stream.on("close", close); }
  socket.on("connect", () => {
    const lines = ["GET /responses HTTP/1.1", "Host: 127.0.0.1:" + port, "Connection: Upgrade", "Upgrade: websocket",
      "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: " + key,
      "x-codex-turn-metadata: " + req.headers["x-codex-turn-metadata"]];
    if (req.headers["sec-websocket-extensions"]) lines.push("Sec-WebSocket-Extensions: " + req.headers["sec-websocket-extensions"]);
    socket.write(lines.join("\r\n") + "\r\n\r\n");
    manageSocket(client, socket, head, { threadId, sessionsDir, dir, key, offer: String(req.headers["sec-websocket-extensions"] ?? ""),
      ...(replay && !unknownLimit ? { fullLimit: replayLimit } : {}),
      ...(!production ? { transportTrial:true, guardToolImages: guard || uniform || grouped,
        preview: grouped ? groups : uniform ? generatedPreview : undefined,
        rebaseFirstImage: rebase && (phase === "start" || phase === "first") } : {}),
      log: report, ...(recovery ?? { fallback() { decline = true; } }) });
  });
});
const url = "http://127.0.0.1:" + (managed ? await listen(bridge) : port);
if (replay && !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw Error("Loopback only");
if (builtin) env.OPENAI_API_KEY = fixtureKey;
// Count any connections that honor the outbound proxy settings without
// accepting their contents, resolving any names or forwarding any bytes.
const denyProxy = createServer();
let blockedConnections = 0;
if (enforce) {
  denyProxy.on("connection", socket => { blockedConnections++; socket.destroy(); });
  const blocked = "http://127.0.0.1:" + await listen(denyProxy);
  for (const key of ["http_proxy", "https_proxy", "all_proxy"]) env[key] = env[key.toUpperCase()] = blocked;
}
const args = [
  'model_provider="' + provider + '"', 'model="' + model + '"',
  ...(effortChange ? ['model_reasoning_effort="high"'] : []),
  ...(screenshots || replay ? ['model_reasoning_effort="low"', 'features.plugins=false'] : []),
  ...(logs?.config ?? []),
  ...(declarations?.config ?? []),
  'openai_base_url="' + url + '/backend-api/codex"', 'chatgpt_base_url="' + url + '"',
  ...(builtin ? [] : [
    'model_providers.fixture.name="fixture"', 'model_providers.fixture.wire_api="responses"',
    'model_providers.fixture.base_url="' + url + '/v1"', 'model_providers.fixture.requires_openai_auth=false',
    'model_providers.fixture.supports_websockets=true',
  ]),
  'check_for_update_on_startup=false', 'analytics.enabled=false', 'notify=[]', 'features.apps=false',
  'features.code_mode=false', 'features.code_mode_only=false',
].flatMap(k => ["-c", k]);
const app = new AppServer(cli, args, env, join(scratch, "app.log"), (method, p) => {
  if (method !== "item/tool/call") return;
  if (logs) {
    const sequence = executions.length + 1;
    track({ event: "tool", sequence, name: p.tool });
    executions.push(sequence);
    // Let the isolated app-server discover a delayed MCP while its first
    // synthetic command is running. This fixture callback is synchronous.
    if(sequence===1 && logs.mcp && process.env.CAM_FIXTURE_SLOW==="1")
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2400);
    return logs.execute(p, sequence, calls.at(-1), threadId);
  }
  if (replay) {
    const sequence = p.arguments?.sequence;
    track({ event: "tool", sequence, matches: p.tool === replayTool(sequence) });
    if (sequence !== executions.length + 1 || p.tool !== replayTool(sequence)) return;
    executions.push(sequence);
    if (replayText(sequence)) return { success: true, contentItems: [{ type: "inputText", text: layout(sequence) }] };
  } else if (p.tool !== tool) return;
  if (managed && phase === "first" && samples.length >= 3)
    return { success: true, contentItems: [{ type: "inputText", text: "continue" }] };
  // A selection change cannot be retroactively applied to an upstream WS prefix.
  if (managed && phase === "pin") {
    const original = loadVerifiedThreadIndex(sessionsDir, threadId).images[0];
    const pinned = { [original.key]: { id: original.id, at: new Date().toISOString() } };
    writeSelection({ ...readSelection(threadId, dir), pinned }, dir);
  }
  const imageUrl = "data:image/png;base64," + fixtureImage(samples.length).toString("base64");
  samples.push(imageUrl);
  if (!replay) track({ event: "tool", turn: label(p.turnId), image: samples.length });
  return { success: true, contentItems: [{ type: "inputImage", imageUrl }] };
});
async function turn(name: string, calls: number, inject: Fault = "none", attachment?: string) {
  phase = name;
  fault = inject;
  pendingCalls = calls;
  const from = app.notifications.length;
  const started = Date.now();
  turnStarted = started;
  const ready = new Promise<void>(resolve => { interrupt = resolve; });
  const input = [text(feedback?.prompt(name) ?? name), ...(attachment ? [{ type: "localImage", path: attachment }] : [])];
  const { turn } = await app.request("turn/start", { threadId, input, effort: "low" }, 15000);
  if (inject === "interrupt") {
    await Promise.race([ready, sleep(2000)]);
    await app.request("turn/interrupt", { threadId, turnId: turn.id }, 5000);
  }
  const completion = app.waitFor(n => n.method === "turn/completed" && n.params.turn?.id === turn.id,
    enforce ? 30000 : 25000 + calls * 2000);
  const done = await (enforce ? Promise.race([completion, stopRetries]) : completion);
  const notices = app.notifications.slice(from);
  const errors = notices.filter(n => n.method === "error").length;
  const retries = notices.filter(n => n.params.willRetry).length;
  track({ event: "completed", turn: label(turn.id), status: done.params.turn.status, retries, errors, ms: Date.now() - started,
    ...(enforce ? { reported413: String(done.params.turn.error?.message).includes("413") } : {}),
    notices: [...new Set(notices.map(n => n.method))] });
  return done.params.turn.status;
}
// Inspect protocol changes after collecting all phases, so a failed check retains the other observations.
function verify() {
  const requests = actions.filter(e => e.step);
  const frames = (name: string) => requests.filter(r => r.phase === name && r.generate !== false);
  const [warm] = requests, first = frames("first"), next = frames("next");
  const [immediate, follow] = frames("immediate"), [idle] = frames("reconnect");
  const [initial, retry] = frames("drop"), [before, delta, replay] = frames("midTurn");
  const [bad, recovered] = frames("malformed"), [cancel] = frames("cancel"), [fresh] = frames("postCancel");
  const [compact] = frames("compact"), [post] = frames("postCompact");
  const [switching, http, full] = frames("decline"), [after] = frames("after426");
  const follows = (a: Json, b: Json) => b.wire === a.wire && b.prev === "resp_" + a.step;
  const restarted = (a: Json, b: Json) => b.wire !== a.wire && !b.prev && b.additional > 0;
  const seen = (r: Json, ...ids: number[]) => r.images.join() === ids.join();
  const checks: Record<string, boolean> = {
    statuses: actions.filter(e => e.event === "completed").every(e =>
      e.status === (e.phase === "cancel" ? "interrupted" : "completed") && !e.errors && !e.retries),
    metadata: requests.every(r => r.meta.thread && r.meta.turn && (r.wire === "http" || r.meta.clientTurnMatches)),
    stableCacheKey: warm.cache != null && requests.every(r => r.cache === warm.cache),
    prewarm: warm.generate === false && !warm.input.length && warm.meta.kind === "prewarm" && follows(warm, first[0])
      && warm.meta.turn !== first[0].meta.turn && first[0].additional > 0,
    incremental: first.length === 4 && first.slice(1).every((r, i) => follows(first[i], r) && seen(r, i + 1)
      && r.input.join() === "function_call_output" && r.meta.turn === first[0].meta.turn),
    crossTurn: follows(first[3], next[0]) && next[0].meta.turn !== first[0].meta.turn
      && next[0].input.join() === "user" && follows(next[0], next[1]) && seen(next[1], 4),
    close1000: restarted(next[1], immediate) && seen(immediate, 1, 2, 3, 4) && follows(immediate, follow) && seen(follow, 5),
    idleClose: restarted(follow, idle) && seen(idle, 1, 2, 3, 4, 5),
    dropped: restarted(initial, retry) && initial.meta.turn === retry.meta.turn && seen(retry, 1, 2, 3, 4, 5, 6),
    midTurn: follows(before, delta) && seen(delta, 8) && restarted(delta, replay) && delta.meta.turn === replay.meta.turn
      && seen(replay, 1, 2, 3, 4, 5, 6, 7, 8) && actions.filter(e => e.phase === "midTurn" && e.event === "tool").length === 1,
    malformed: restarted(bad, recovered) && bad.meta.turn === recovered.meta.turn,
    interrupted: restarted(cancel, fresh) && cancel.meta.turn !== fresh.meta.turn,
    compaction: compact.meta.kind === "compaction" && compact.prev && !post.prev && compact.meta.window !== post.meta.window
      && seen(post) && (!builtin || (compact.input.includes("compaction_trigger") && post.input.includes("compaction"))),
    fallback: actions.some(e => e.status === 426) && http.wire === "http" && http.meta.turn === switching.meta.turn
      && !http.prev && seen(http, 10) && seen(full, 10, 11) && after.wire === "http" && !after.prev && seen(after, 10, 11),
  };
  track({ event: "checks", checks, compressedFrames });
  if (Object.values(checks).some(ok => !ok)) process.exitCode = 1;
}
async function compact(name: string) {
  phase = name;
  const begin = app.notifications.length;
  await app.request("thread/compact/start", { threadId });
  const done = await app.waitFor(n => n.method === "turn/completed" && app.notifications.indexOf(n) >= begin, 20000);
  track({ event: "completed", status: done.params.turn.status });
}
function verifyOriginals() {
  const index = loadVerifiedThreadIndex(sessionsDir, threadId), originals = verifiedImages(index);
  const exact = index.images.map((image, i) => image.id === "IMG-" + String(i + 1).padStart(3, "0")
    && originals.data(image) === samples[i]?.split(",")[1]);
  return { index, exact };
}
async function screenshotTurn() {
  await turn("screenshots", steps);
  phase = "verify";
  const { index, exact } = verifyOriginals();
  const uploads = actions.filter(e => e.step && e.generate !== false);
  const frames = actions.filter(e => e.frame === "input");
  const rollovers = [15, 25];
  const done = actions.find(e => e.event === "completed");
  const checks = {
    completed: done?.status === "completed" && !done.errors && !done.retries,
    oneTurn: uploads.length === steps + 1 && uploads.every((e, n) =>
      e.captured === n && e.meta.thread && e.meta.turn === done?.turn && e.cache != null && e.cache === uploads[0].cache),
    originals: new Set(samples).size === steps && exact.length === steps && exact.every(Boolean)
      && index.images.every(image => image.kind === "tool"),
    websocket: !decline && !actions.some(e => e.wire === "http" || e.status === 426),
    // The host must replay the entire turn on a fresh socket. Only the latest five screenshots go upstream.
    rollover: rollovers.every(n => {
      const e = uploads[n];
      return e && !e.prev && e.wire !== uploads[n - 1].wire && e.additional > 0 &&
        e.input.filter((item: string) => item === "function_call_output").length === n &&
        e.images.join() === [n - 4, n - 3, n - 2, n - 1, n].join() &&
        frames[n]?.delta === false && frames[n].sources === n && frames[n].replaced === n - 5;
    }),
    incremental: uploads.every((e, n) => !n ? !e.images.length : rollovers.includes(n) ||
      (e.wire === uploads[n - 1].wire && e.prev === "resp_" + uploads[n - 1].step &&
        frames[n]?.delta === true && e.images.join() === String(n))),
  };
  track({ event: "checks", checks, steps, uploadedImages: uploads.flatMap(e => e.images).length,
    http: uploads.filter(e => e.wire === "http").length, compressedFrames });
  if (Object.values(checks).some(ok => !ok)) process.exitCode = 1;
}
async function managedTurns() {
  const at = new Date().toISOString();
  writeSelection({ threadId, unchecked: {}, auto: true, autoAt: at, autoSince: at }, dir);
  if (screenshots) return screenshotTurn();
  if (uniform) expectedPreview = await previewPng("data:image/png;base64," + fixtureImage(1).toString("base64"));
  await turn("first", steps);
  await turn("next", 1);
  await compact("compact1");
  await turn("postCompact1", 1);
  await compact("compact2");
  await turn("postCompact2", 0);
  phase = "verify";
  const { index, exact } = verifyOriginals();
  const uploads = actions.filter(e => e.phase === "first" && e.step);
  const checks: Record<string, boolean> = {
    completed: actions.filter(e => e.event === "completed").every(e => e.status === "completed" && !e.errors && !e.retries),
    websocket: guard ? decline && uploads.some(e => e.wire === "http") : !decline && !actions.some(e => e.wire === "http"),
    incremental: guard ? uploads.filter(e => e.generate !== false).length === steps + 1 : uploads.filter(e => e.generate !== false).length === steps + 1 && uploads.flatMap(e => e.images).join() === (uniform ? "1,2+,3" : "1,2,3")
      && actions.filter(e => e.phase === "first" && e.delta).length === steps - Number(rebase),
    nextTurn: actions.some(e => e.phase === "next" && e.replaced === 3 && (guard ? e.frame === "http" : e.sent === 0)),
    recovered: exact.length === 5 && exact.every(Boolean),
    lists: [1, 2].every(n => actions.some(e => e.phase === "postCompact" + n && e.listed === n + 3)
      && actions.some(e => e.phase === "postCompact" + n && !e.prev && e.ids?.join() === index.images.slice(0, n + 3).map(i => i.id).join())),
  };
  if (effortChange) {
    const [initial, ...deltas] = uploads.filter(e => e.generate !== false);
    checks.effortChange = initial?.effortUpdate === "low" && deltas.every(e => !e.effortUpdate);
  }
  if (rebase) {
    const [start, restart, ...deltas] = uploads.filter(e => e.generate !== false);
    const ended = actions.find(e => e.event === "peer-close" && e.wire === start.wire);
    checks.rebase = ended?.code === 1000 && restart.wire !== start.wire && restart.meta.turn === start.meta.turn
      && !restart.prev && restart.cache === start.cache && restart.additional > 0 && restart.input.includes("function_call")
      && restart.input.includes("function_call_output") && restart.images.join() === "1" && restart.ids.includes("IMG-001")
      && (guard ? deltas.every(e => e.wire === "http" && !e.prev) : deltas.every((e, i) => e.wire === restart.wire && e.prev === "resp_" + (i === 0 ? restart.step : deltas[i - 1].step)));
  }
  if (guard) {
    const sent = uploads.filter(e => e.generate !== false);
    checks.guard = actions.filter(e => e.frame === "fallback").length === 1 &&
      actions.some(e => e.reason === "same-size tool images require HTTP") &&
      actions.some(e => e.status === 426) && sent[2]?.images.join() === "1,2" &&
      sent.slice(3).every(e => e.images.join() === "1,2,3") &&
      actions.filter(e => e.event === "tool" && e.phase === "first").length === 3;
  }
  if (fallback) {
    await turn("pin", 1);
    const pin = actions.filter(e => e.phase === "pin");
    checks.fallback = pin.some(e => e.frame === "fallback" && e.reason === "selection changed")
      && pin.some(e => e.status === 426) && pin.filter(e => e.event === "tool").length === 1
      && pin.some(e => e.wire === "http" && !e.prev && e.images.join() === "1,6")
      && pin.some(e => e.event === "completed" && e.status === "completed" && !e.errors && !e.retries);
    phase = "verify";
  }
  track({ event: "checks", checks, steps, exact, uploadedImages: uploads.flatMap(e => e.images).length, compressedFrames });
  if (Object.values(checks).some(ok => !ok)) process.exitCode = 1;
}
async function nativeTurns() {
  await turn("first", 3);
  await turn("next", 1);
  await turn("immediate", 1);
  for (const socket of live) socket.write(normalClose);
  await sleep(150);
  await turn("reconnect", 1);
  await turn("drop", 1, "drop");
  await turn("midTurn", 1, "afterTool");
  await turn("malformed", 0, "malformed");
  await turn("cancel", 0, "interrupt");
  await turn("postCancel", 1);
  await compact("compact");
  await turn("postCompact", 1);
  await turn("decline", 1, "switch");
  decline = false;
  await turn("after426", 0);
  phase = "verify";
  verify();
}
try {
  track({ version, provider, production, managed, deflate, large, rebase, guard, uniform, grouped,
    ...(unknownLimit ? { httpBudget } : {}) });
  await app.initialize({ experimentalApi: true });
  const t = await app.request("thread/start", {
    model, modelProvider: provider, cwd: work, approvalPolicy: "never", sandbox: "read-only", ephemeral: false,
    baseInstructions: declarations || feedback ? "Offline fixture." : logs ? "Offline log fixture." : "Offline fixture. Use only " + tool + ".",
    dynamicTools: declarations ? declarations.tools : logs ? logs.tools : replay ? ["capture_screen", "inspect_layout"].map(name => ({ type: "function", name,
      description: "Inspect the fixture", inputSchema: { type: "object", properties: { sequence: { type: "integer" } },
        required: ["sequence"], additionalProperties: false } })) : [{ type: "function", name: tool, description: "Read synthetic image",
      inputSchema: { type: "object", properties: {}, additionalProperties: false } }],
  }, 15000);
  threadId = t.thread.id;
  if (t.modelProvider !== provider) throw Error("Unexpected provider");
  if (declarations) {
    const at = new Date().toISOString();
    if (managed) writeSelection({ threadId, unchecked: {}, auto: true, autoAt: at, autoSince: at }, dir);
    // Compare available tools. A still-starting MCP server can add a new notice between turns.
    track({ event: "listed", ...await declarations.list(app, threadId) });
    await turn("Reply OK.", 0);
    await turn("Repeat.", 0);
    if (declarations.transition === "image") {
      const file = join(work, "sample.png"), image = fixtureImage(0);
      writeFileSync(file, image);
      samples.push("data:image/png;base64," + image.toString("base64"));
      await turn("Image.", 0, "none", file);
    } else {
      if (!declarations.transition) {
        decline = true;
        for (const socket of live) socket.write(normalClose);
        await sleep(150);
        await turn("Again.", 0);
      }
      await turn("Probe.", 1);
    }
  } else if (feedback) {
    const at = new Date().toISOString();
    writeSelection({ threadId, unchecked: {}, auto: true, autoAt: at, autoSince: at }, dir);
    for (const name of feedback.phases) {
      if (name !== "work") await sleep(250);
      if (await turn(name, name === "work" ? feedback.total : 0) !== "completed") break;
    }
    track({ event: "originals", exact: verifyOriginals().exact });
  } else if (replay) {
    const at = new Date().toISOString();
    if (managed) writeSelection({ threadId, unchecked: {}, auto: true, autoAt: at, autoSince: at }, dir);
    const total = logs ? logs.logCount + Number(managed) : toolCount;
    const status = await turn("replay", total);
    if (enforce && status === "completed" && executions.length === total - (logs?.mcp ? 1 : 0)) {
      if (logs) {
        // Make the follow-up re-send all results over HTTP, even after a successful WS replay.
        decline = true;
        for (const socket of live) socket.write(normalClose);
        await sleep(150);
      }
      await turn("text-followup", 0);
    }
    if (logs) track({ event: "originals", ...logs.originals(threadId) });
  } else if (managed) await managedTurns();
  else await nativeTurns();
  if (deflate && !compressedFrames) process.exitCode = 1;
} catch {
  track({ event: "failed" });
  process.exitCode = 1;
} finally {
  if (threadId) await app.request("thread/archive", { threadId }, 5000).catch(() => {
    track({ event: "archive-failed" });
    process.exitCode = 1;
  });
  await app.stop(3000);
  if (denyProxy.listening) {
    denyProxy.close();
    track({ event: "proxy", blockedConnections, dummyAuth, noAuth });
  }
  for (const socket of live) socket.destroy();
  if (bridge.listening) { bridge.closeAllConnections(); bridge.close(); }
  server.closeAllConnections();
  server.close();
  writeFileSync(join(scratch, "summary.json"), JSON.stringify(actions, null, 2));
}
