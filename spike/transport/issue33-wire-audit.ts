// Loopback-only passive observer for synthetic #33 experiments. Forward the
// actual bytes unchanged. Keep only allowlisted metrics, never request data,
// response text, keys, session ids, response ids, paths or raw headers.
import { once } from "node:events";
import { connect, createServer, type Socket } from "node:net";
import { brotliDecompressSync, constants, gunzipSync, zstdDecompressSync } from "node:zlib";
import { WsDecoder } from "../../plugin/src/core/engine/ws-frames.ts";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";

type Json = Record<string, any>;
const LIMIT = 256 * 1024 ** 2;
const bytes = (v: unknown) => Buffer.byteLength(typeof v === "string" ? v : JSON.stringify(v ?? null));
const known = (v: unknown, names: string[]) => typeof v === "string" && names.includes(v) ? v : "other";
const compression = (v: Json) => {
  const value = v?.image?.context_compression;
  return ["auto", "enabled", "disabled"].includes(value) ? value : null;
};
function lite(obj: Json | undefined): boolean | null {
  const key = Object.keys(obj ?? {}).find(k => /^(ws_request_header_)?x_openai_internal_codex_responses_lite$/i.test(k.replaceAll("-", "_")));
  const v = key && obj?.[key];
  if (typeof v === "boolean") return v;
  if (typeof v === "string" && /^(true|false|\??[01])$/i.test(v)) return /^(true|\??1)$/i.test(v);
  return null;
}
const type = (item: Json) => known(item?.type, ["message", "reasoning", "function_call", "custom_tool_call",
  "function_call_output", "custom_tool_call_output", "additional_tools", "image_generation_call", "compaction",
  "web_search_call", "computer_call", "computer_call_output", "file_search_call", "item_reference"]);
function tool(item: Json) {
  const name = known(item?.name, ["exec", "view_image", "imagegen", "image_gen__imagegen", "read_stage",
    "cam_view_image", "mcp__codex_attachment_manager__cam_view_image", "mcp__cards__imagegen_fixture",
    "shell_command", "exec_command", "apply_patch", "wait", "write_stdin", "list_agent_models"]);
  return { name, callBytes: bytes(item?.input ?? item?.arguments ?? "") };
}
function output(item: Json) {
  const kind = type(item);
  return { type: kind, bytes: bytes(item), ...(["function_call", "custom_tool_call"].includes(kind) ? tool(item) : {}) };
}

// Keep the provider's original numeric breakdown. Arbitrary object keys and
// strings are not metrics, even if a response places them inside usage.
function usage(value: unknown, depth = 0): Json | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 3) return null;
  const metrics: Json = {};
  for (const [key, n] of Object.entries(value)) {
    if (!/^(?:(?:input|output|total|cached|reasoning|cache|read|write|creation|prompt|completion|image|text|audio|video|tool|accepted|rejected|prediction|uncached|billable|visible|hidden|thinking|search|processed|resized|compacted|compressed|uncompressed)_)+tokens(?:_details)?$/.test(key)) continue;
    const number = Number.isSafeInteger(n) ? n : usage(n, depth + 1);
    if (number !== null) metrics[key] = number;
  }
  return metrics;
}

function request(j: Json, wire: number, decoded: number, fromHeader: boolean | null) {
  const input: Json[] = Array.isArray(j.input) ? j.input : [];
  const roles: Json = {}, types: Json = {}, calls = [];
  let textBytes = typeof j.input === "string" ? bytes(j.input) : 0;
  for (const item of input) {
    const kind = type(item), size = bytes(item);
    types[kind] = (types[kind] ?? 0) + size;
    if (item?.role) {
      const role = known(item.role, ["assistant", "user", "developer", "system", "tool"]);
      roles[role] = (roles[role] ?? 0) + size;
    }
    if (kind === "function_call" || kind === "custom_tool_call") calls.push({ type: kind, ...tool(item) });
    const parts = item?.content ?? item?.output;
    if (typeof parts === "string") textBytes += bytes(parts);
    if (Array.isArray(parts)) for (const p of parts) if (typeof p?.text === "string") textBytes += bytes(p.text);
  }
  const refs = new Map(findImages(input).map(ref => {
    const item = input[ref.item];
    const part = ref.part === null ? item : (item.content ?? item.output)[ref.part];
    return [part, ref] as const;
  }));
  const imageDetails = input.flatMap(item => {
    if (item?.type === "image_generation_call" && item.result) return [item];
    const parts = item?.content ?? item?.output;
    return Array.isArray(parts) ? parts.filter(p => p?.type === "input_image" || p?.type === "output_image") : [];
  }).map(part => {
    const ref = refs.get(part);
    return { type: known(part.type, ["input_image", "output_image", "image_generation_call"]), kind: ref?.kind ?? "other",
      detail: part.detail == null ? null : known(part.detail, ["auto", "low", "high", "original"]),
      width: ref?.width ?? null, height: ref?.height ?? null,
      hash: ref && /^[a-f0-9]{64}$/.test(ref.contentId) ? ref.contentId.slice(0, 12) : null,
      base64: ref?.base64Chars ?? 0 };
  });
  return { bytes: wire, decodedBytes: decoded, generate: j.generate !== false, previous: !!j.previous_response_id,
    model: typeof j.model === "string" && /^gpt-\d{1,2}(?:\.\d{1,2})?(?:-(?:sol|luna|astra|mini|nano|codex|pro))?$/.test(j.model) ? j.model : null,
    lite: lite(j.client_metadata) ?? lite(j) ?? fromHeader, contextCompression: { request: compression(j), created: null, completed: null },
    length: input.length, images: imageDetails.length, imageDetails, base64: imageDetails.reduce((sum, i) => sum + i.base64, 0),
    roles, types, calls, textBytes, output: [], usage: null, completed: false };
}

function observe(row: Json, event: Json) {
  const r = event?.response;
  if (event?.type === "response.created") row.contextCompression.created = compression(r);
  if (event?.type === "response.output_item.done" && event.item) row.output.push(output(event.item));
  if (event?.type === "response.completed" && r && typeof r === "object" && !Array.isArray(r) &&
      (!r.status || r.status === "completed")) {
    row.contextCompression.completed = compression(r);
    row.completed = true;
    row.usage = usage(r.usage);
    if (!row.output.length && Array.isArray(r.output)) row.output = r.output.map(output);
  }
}

// The CLI may disconnect as soon as it sees response.completed, before
// the HTTP zero chunk. Only a blank SSE line commits an event, never EOF.
function sse(row: Json) {
  let fragments: Buffer[] = [], lines: string[] = [];
  return { write(chunk: Buffer) {
    while (chunk.length) {
      const end = chunk.indexOf(10);
      if (end < 0) { fragments.push(chunk); return; }
      const last = chunk.subarray(0, end);
      const line = (fragments.length ? Buffer.concat([...fragments, last]) : last).toString("utf8").replace(/\r$/, "");
      fragments = [];
      chunk = chunk.subarray(end + 1);
      if (line.startsWith("data:")) lines.push(line.slice(5).trimStart());
      if (line || !lines.length) continue;
      const data = lines.join("\n");
      lines = [];
      if (!data || data === "[DONE]") continue;
      let event;
      try { event = JSON.parse(data); } catch { continue; } // non-JSON keepalive
      observe(row, event);
    }
  } };
}

function response(row: Json, body: Buffer) {
  const text = body.toString("utf8");
  if (text.trimStart().startsWith("{")) {
    const j = JSON.parse(text);
    if (typeof j.type === "string" && j.type.startsWith("response.")) observe(row, j);
    else if (j.status === "completed" || (!j.status && j.usage && Array.isArray(j.output))) {
      observe(row, { type: "response.completed", response: j });
    }
    return;
  }
  sse(row).write(body);
}

// A streaming client can already read the flushed events when a gzip or
// Brotli footer is still pending. Allow that prefix only for SSE inspection.
function flushed(body: Buffer, encoding?: string) {
  const maxOutputLength = LIMIT;
  if (encoding === "gzip") return gunzipSync(body, { maxOutputLength, finishFlush: constants.Z_SYNC_FLUSH });
  if (encoding === "br") return brotliDecompressSync(body, { maxOutputLength, finishFlush: constants.BROTLI_OPERATION_FLUSH });
  if (encoding === "zstd") return zstdDecompressSync(body, { maxOutputLength, finishFlush: constants.ZSTD_e_flush });
}

// Stream plain SSE, reassemble other HTTP/1.1 bodies once. The TCP pipe
// never waits for an entire HTTP message to arrive before forwarding.
type Receiver = ((body: Buffer, truncated: boolean) => void) | ReturnType<typeof sse>;
function reader(up: boolean, head: (line: string, headers: Json) => Receiver, websocket: (chunk: Buffer) => void) {
  let mode = "head", remaining = 0, size = 0, partial = Buffer.alloc(0) as Buffer;
  let parts: Buffer[] = [], done: Receiver;
  const finish = (truncated = false) => {
    if (typeof done === "function") done(parts.length === 1 ? parts[0] : Buffer.concat(parts, size), truncated);
    done = () => {};
    parts = []; size = 0; mode = "head";
  };
  const read = (chunk: Buffer) => {
    if (partial.length) { chunk = Buffer.concat([partial, chunk]); partial = Buffer.alloc(0); }
    while (chunk.length) {
      if (mode === "ws") return websocket(chunk);
      if (mode === "body" || mode === "chunk" || mode === "eof") {
        const n = Math.min(chunk.length, remaining);
        size += n;
        if (size > LIMIT) throw Error("body limit");
        const part = chunk.subarray(0, n);
        if (typeof done === "function") parts.push(part);
        else done.write(part);
        chunk = chunk.subarray(n);
        remaining -= n;
        if (!remaining) {
          if (mode === "chunk") mode = "separator";
          else finish();
        }
        continue;
      }
      const delimiter = mode === "head" ? "\r\n\r\n" : "\r\n";
      const end = chunk.indexOf(delimiter);
      if (end < 0) {
        if (chunk.length > 65536) throw Error("header limit");
        partial = chunk;
        return;
      }
      const line = chunk.toString("latin1", 0, end);
      chunk = chunk.subarray(end + delimiter.length);
      if (mode === "separator") { mode = "size"; continue; }
      if (mode === "trailers") { if (!line) finish(); continue; }
      if (mode === "size") {
        remaining = parseInt(line.split(";")[0], 16);
        if (!Number.isSafeInteger(remaining) || remaining < 0 || remaining > LIMIT) throw Error("chunk limit");
        mode = remaining ? "chunk" : "trailers";
        continue;
      }
      const [first, ...fields] = line.split("\r\n");
      if (!up && /^HTTP\/1\.\d 1(?!01)\d\d /.test(first)) continue;
      const headers: Json = Object.create(null);
      for (const f of fields) {
        const pos = f.indexOf(":");
        if (pos > 0) headers[f.slice(0, pos).toLowerCase()] = f.slice(pos + 1).trim();
      }
      done = head(first, headers);
      if (up ? /^websocket$/i.test(headers.upgrade) : /^HTTP\/1\.\d 101\b/.test(first)) mode = "ws";
      else if (!up && /^HTTP\/1\.\d (204|304)\b/.test(first)) finish();
      else if (/chunked/i.test(headers["transfer-encoding"])) mode = "size";
      else if (!up && headers["content-length"] === undefined) { mode = "eof"; remaining = Infinity; }
      else {
        remaining = Number(headers["content-length"] ?? 0);
        if (!Number.isSafeInteger(remaining) || remaining < 0 || remaining > LIMIT) throw Error("body limit");
        if (remaining) mode = "body"; else finish();
      }
    }
  };
  return { read, end() {
    if (mode === "eof") finish();
    else if (!up && parts.length) finish(true);
  } };
}

export async function audit(port: number) {
  const rows: Json[] = [], sockets = new Set<Socket>();
  const pending = new Set<() => void>();
  const server = createServer(client => {
    const engine = connect(port, "127.0.0.1");
    const queue: Array<Json | null> = [];
    let inbound: WsDecoder | undefined, outbound: WsDecoder | undefined;
    let enabled = true, watchingWs = false, liteHeader: boolean | null = null;
    // The synthetic client uses one ordered stream. Pair overlapping prewarm
    // and real requests without retaining the provider's response identifiers.
    const waiting: Json[] = [];
    let early: Buffer[] = [], earlySize = 0;
    const add = (transport: "http" | "ws") => {
      const row: Json = { n: rows.length + 1, transport };
      rows.push(row);
      return row;
    };
    const ws = (up: boolean, chunk: Buffer) => {
      if (!watchingWs) return;
      const decoder = up ? inbound : outbound;
      if (!decoder) {
        if ((earlySize += chunk.length) > LIMIT) throw Error("early frame limit");
        early.push(chunk);
        return;
      }
      for (const m of decoder.push(chunk)) {
        if (m.opcode !== 1 && m.opcode !== 2) continue;
        const data = m.data.length >= 4 && m.data.readUInt32LE() === 0xfd2fb528
          ? zstdDecompressSync(m.data, { maxOutputLength: LIMIT }) : m.data;
        const j = JSON.parse(data.toString("utf8"));
        if (up && j.type === "response.create") waiting.push(Object.assign(add("ws"), request(j, m.bytes, data.length, liteHeader)));
        if (!up && waiting.length) {
          observe(waiting[0], j);
          if (["response.completed", "response.failed", "response.incomplete", "response.cancelled", "error"].includes(j.type)) waiting.shift();
        }
      }
    };
    const upload = reader(true, (line, headers) => {
      const yes = /^(?:GET|POST) [^ ]*\/responses(?:\?[^ ]*)? HTTP\//.test(line);
      const open = /^websocket$/i.test(headers.upgrade);
      const row = yes && !open ? add("http") : null;
      queue.push(row);
      const flag = lite(headers), encoding = headers["content-encoding"];
      if (open) { watchingWs = yes; liteHeader = flag; }
      return body => {
        if (!row) return;
        const decoded = decodeBody(body, encoding, LIMIT);
        if (!decoded) throw Error("body unavailable");
        Object.assign(row, request(JSON.parse(decoded.toString("utf8")), body.length, decoded.length, flag));
      };
    }, data => ws(true, data));
    const download = reader(false, (line, headers) => {
      const row = queue.shift();
      if (/^HTTP\/1\.\d 101\b/.test(line)) {
        const ext = (headers["sec-websocket-extensions"] ?? "").toLowerCase();
        const direction = (side: string) => new WsDecoder({ masked: side === "client", maxBytes: LIMIT,
          deflate: ext.includes("permessage-deflate"), noContext: ext.includes(side + "_no_context_takeover"),
          windowBits: Number(ext.match(new RegExp(side + "_max_window_bits=(\\d+)"))?.[1] ?? 15) });
        inbound = direction("client");
        outbound = direction("server");
        for (const chunk of early) ws(true, chunk);
        early = [];
      }
      const encoding = headers["content-encoding"]?.toLowerCase();
      const stream = /^text\/event-stream\b/i.test(headers["content-type"] ?? "");
      if (row && stream && (!encoding || encoding === "identity")) return sse(row);
      return (body, truncated) => {
        if (!row || !body.length) return;
        const eventsOnly = stream || truncated;
        const decoded = decodeBody(body, encoding, LIMIT) ?? (eventsOnly ? flushed(body, encoding) : null);
        if (!decoded) return;
        if (eventsOnly) sse(row).write(decoded);
        else response(row, decoded);
      };
    }, data => ws(false, data));
    const stop = () => { client.destroy(); engine.destroy(); sockets.delete(client); sockets.delete(engine); };
    for (const [s, parser] of [[client, upload], [engine, download]] as const) {
      sockets.add(s);
      s.on("error", stop);
      s.on("close", () => { sockets.delete(s); });
      const inspect = (chunk?: Buffer) => {
        if (!enabled) return;
        try { if (chunk) parser.read(chunk); else parser.end(); }
        catch { enabled = false; } // diagnostics cannot interrupt the actual client
      };
      s.on("data", inspect);
      s.on("end", () => inspect());
      if (s === engine) {
        const flush = () => { if (pending.delete(flush)) inspect(); };
        pending.add(flush);
        s.on("close", flush);
      }
    }
    client.pipe(engine);
    engine.pipe(client);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("audit unavailable");
  return { port: address.port, rows, disconnect() { for (const s of sockets) s.destroy(); }, close() {
    server.close();
    // issue33-live snapshots rows immediately, before socket close callbacks.
    for (const flush of pending) flush();
    for (const s of sockets) s.destroy();
  } };
}
