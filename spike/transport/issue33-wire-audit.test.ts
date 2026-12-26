// Synthetic loopback peers. The observer sees both directions but must only
// retain numeric measurements, booleans and the allowed protocol categories.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import test, { type TestContext } from "node:test";
import { brotliCompressSync, constants, gzipSync, zstdCompressSync } from "node:zlib";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { audit } from "./issue33-wire-audit.ts";
import { blue } from "../src/testfixtures.ts";

const secret = "AUDIT_SECRET_NEVER_PERSIST";
const model = "gpt-6.2-sol";
const picture = "data:image/png;base64," + blue.toString("base64");
const input = [
  { type: "message", role: "user", id: secret, content: [{ type: "input_text", text: secret }] },
  { type: "custom_tool_call", name: "exec", input: secret, call_id: secret },
  { type: "custom_tool_call_output", call_id: secret, output: [
    { type: "input_image", detail: "original", image_url: picture },
    { type: "input_image", detail: secret, file_id: secret },
  ] },
];
const usage = { input_tokens: 400, input_tokens_details: { cached_tokens: 350, image_tokens: 100 },
  output_tokens: 20, output_tokens_details: { reasoning_tokens: 7 }, total_tokens: 420 };
const output = { type: "function_call", name: "read_stage", arguments: secret, id: secret };
const events = [
  { type: "response.created", response: { id: secret, image: { context_compression: "enabled" } } },
  { type: "response.output_item.done", item: output },
  { type: "response.completed", response: { id: secret, output: [output], image: { context_compression: "disabled" },
    usage: { ...usage, [secret]: 1, raw: secret } } },
];
const buf = (v: unknown) => Buffer.from(JSON.stringify(v));
const create = { model, input, type: "response.create", image: { context_compression: "auto" } };

async function fixture(t: TestContext) {
  const service = createServer();
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const address = service.address();
  assert(address && typeof address !== "string");
  const meter = await audit(address.port);
  t.after(() => { meter.close(); service.closeAllConnections(); service.close(); });
  return { service, ...meter };
}

function check(row: Record<string, any>) {
  assert.equal(row.completed, true);
  assert.deepEqual(row.contextCompression, { request: "auto", created: "enabled", completed: "disabled" });
  assert.equal(row.images, 2);
  const [img, remote] = row.imageDetails;
  assert.equal(img.detail, "original");
  assert.equal(img.width, 8);
  assert.equal(img.height, 8);
  assert.match(img.hash, /^[0-9a-f]{12}$/);
  assert.equal(remote.hash, null);
  assert.equal(row.base64, blue.toString("base64").length);
  assert.equal(row.model, model);
  assert.equal(row.roles.user, buf(input[0]).length);
  assert.equal(row.types.custom_tool_call_output, buf(input[2]).length);
  assert.equal(row.textBytes, Buffer.byteLength(secret));
  assert.deepEqual(row.calls, [{ type: "custom_tool_call", name: "exec", callBytes: Buffer.byteLength(secret) }]);
  assert.deepEqual(row.output, [{ type: "function_call", bytes: buf(output).length, name: "read_stage", callBytes: secret.length }]);
  assert.deepEqual(row.usage, usage);
  assert(!JSON.stringify(row).includes(secret));
  assert(!JSON.stringify(row).includes(picture));
}

test("HTTP zstd prefill and a text control share keep-alive; chunked SSE bytes arrive untouched", async t => {
  const { service, port, rows } = await fixture(t);
  const first = zstdCompressSync(buf(create));
  const second = buf({ model, input: [input[0]], image: { context_compression: secret } });
  const bodies: Buffer[] = [];
  const reply = events.map(e => "event: " + e.type + "\r\ndata: " + JSON.stringify(e) + "\r\n\r\n").join("") + "data: [DONE]\r\n\r\n";
  service.on("request", async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(part);
    bodies.push(Buffer.concat(chunks));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(reply.slice(0, 25)); res.write(reply.slice(25, 100)); res.end(reply.slice(100));
  });
  for (const body of [first, second]) {
    const req = request({ hostname: "127.0.0.1", port, path: "/backend-api/codex/responses?secret=" + secret,
      method: "POST", headers: { authorization: "Bearer " + secret, "X-OpenAI-Internal-Codex-Responses-Lite": body === first ? "true" : "0",
        ...(body === first ? { "content-encoding": "zstd", "content-length": body.length } : {}) } });
    req.write(body.subarray(0, 7)); req.end(body.subarray(7));
    const [res] = await once(req, "response");
    let received = "";
    for await (const chunk of res) received += chunk.toString("utf8");
    assert.equal(received, reply);
  }
  assert.deepEqual(bodies, [first, second]);
  assert.equal(rows.length, 2);
  check(rows[0]);
  assert.equal(rows[0].lite, true);
  assert.equal(rows[0].previous, false);
  assert.equal(rows[0].transport, "http");
  assert.equal(rows[0].bytes, first.length);
  assert.equal(rows[0].decodedBytes, buf(create).length);
  assert.equal(rows[1].contextCompression.request, null);
  assert.equal(rows[1].lite, false);
  assert.equal(rows[1].images, 0);
  assert(!JSON.stringify(rows).includes(secret));
});

test("complete SSE events survive client reset before HTTP end; incomplete events never count", async t => {
  const { service, port, rows } = await fixture(t);
  const prefix = "data: ping\n\n:keepalive\n\ndata: " + JSON.stringify(events[0]) + "\n\n";
  const done = "data: " + JSON.stringify(events[2]);
  const endings = [done + "\r\n\r\ndata: {", done + "\n", done.slice(0, -1) + "\n\n"];
  let at = 0;
  service.on("request", (req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    res.write(prefix);
    const body = endings[at++];
    res.write(body.slice(0, done.length + 1));
    res.write(body.slice(done.length + 1));
    // Intentionally leave the HTTP chunk stream open, as in the CLI trace.
  });
  for (const [i, tail] of endings.entries()) {
    const req = request({ hostname: "127.0.0.1", port, path: "/responses", agent: false, method: "POST" });
    req.end(buf(create));
    const [res] = await once(req, "response");
    const target = prefix + tail;
    let received = "";
    for await (const chunk of res) {
      received += chunk.toString("utf8");
      if (received.length >= target.length) break;
    }
    req.destroy();
    assert.equal(received, target);
    assert.equal(rows[i].contextCompression.created, "enabled");
    assert.equal(rows[i].completed, i === 0);
    assert.deepEqual(rows[i].usage, i === 0 ? usage : null);
    assert.equal(rows[i].contextCompression.completed, i === 0 ? "disabled" : null);
  }
});

test("a complete zstd SSE payload is recoverable at EOF without the final HTTP chunk", async t => {
  const { service, port, rows } = await fixture(t);
  const body = zstdCompressSync(Buffer.from(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: {"));
  service.on("request", (req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream", "Content-Encoding": "zstd" });
    res.write(body, () => res.socket?.end());
  });
  const client = connect(port, "127.0.0.1");
  client.write("POST /responses HTTP/1.1\r\nHost: localhost\r\nContent-Length: " + buf(create).length + "\r\n\r\n");
  client.write(buf(create));
  client.resume();
  await once(client, "end");
  check(rows[0]);
});

test("flushed SSE events survive missing compression footers and unspecified MIME types", async t => {
  const { service, port, rows } = await fixture(t);
  const stream = events.map(e => "data: " + JSON.stringify(e) + "\r\n\r\n").join("");
  const bodies = [
    ["gzip", gzipSync(stream, { finishFlush: constants.Z_SYNC_FLUSH })],
    ["br", brotliCompressSync(stream, { finishFlush: constants.BROTLI_OPERATION_FLUSH })],
    ["zstd", zstdCompressSync(stream, { finishFlush: constants.ZSTD_e_flush })],
    ["identity", Buffer.from(stream)],
    ["gzip", gzipSync(stream.slice(0, -2), { finishFlush: constants.Z_SYNC_FLUSH })],
    ["identity", buf(events[2])],
  ] as const;
  let at = 0;
  service.on("request", (req, res) => {
    req.resume();
    const [encoding, body] = bodies[at++];
    res.setHeader("Content-Encoding", encoding);
    if (encoding !== "identity") res.setHeader("Content-Type", "text/event-stream");
    res.write(body, () => res.socket?.end());
  });
  for (const [i, [, body]] of bodies.entries()) {
    const client = connect(port, "127.0.0.1");
    client.write("POST /responses HTTP/1.1\r\nHost: localhost\r\nContent-Length: " + buf(create).length + "\r\n\r\n");
    client.write(buf(create));
    const data: Buffer[] = [];
    client.on("data", chunk => {
      assert(Buffer.isBuffer(chunk));
      data.push(chunk);
    });
    await once(client, "end");
    assert(Buffer.concat(data).includes(body));
    if (i < 4) check(rows[i]);
    else {
      assert.equal(rows[i].completed, false);
      assert.equal(rows[i].usage, null);
    }
  }
});

test("closing the observer commits buffered compressed events before the caller saves rows", async t => {
  const { service, port, rows, close } = await fixture(t);
  const stream = events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("");
  const body = gzipSync(stream, { finishFlush: constants.Z_SYNC_FLUSH });
  service.on("request", (req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream", "Content-Encoding": "gzip" });
    res.write(body);
  });
  const req = request({ hostname: "127.0.0.1", port, path: "/responses", agent: false, method: "POST" });
  req.end(buf(create));
  const [res] = await once(req, "response");
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size >= body.length) break;
  }
  req.destroy();
  close();
  check(rows[0]);
});

test("both PMD directions, an early request, client fragments and server usage stay paired", async t => {
  const { service, port, rows } = await fixture(t);
  const opts = { masked: true, deflate: true };
  const wire = buf({ ...create, previous_response_id: secret,
    client_metadata: { WS_REQUEST_HEADER_X_OPENAI_INTERNAL_CODEX_RESPONSES_LITE: "false", thread_id: secret } });
  const encoded = wsFrame(1, wire, opts);
  const header = (encoded[1] & 127) === 126 ? 8 : 6;
  const unmasked = Buffer.from(encoded.subarray(header));
  for (let i = 0; i < unmasked.length; i++) unmasked[i] ^= encoded[header - 4 + (i & 3)];
  const start = wsFrame(2, unmasked.subarray(0, 42), { masked: true }); start[0] = 0x41;
  const last = wsFrame(2, unmasked.subarray(42), { masked: true }); last[0] = 0x80;
  const ping = wsFrame(9, Buffer.from("a"), { masked: true });
  const answer = Buffer.concat(events.map(event => wsFrame(1, buf(event), { masked: false, deflate: true })));
  const switching = Buffer.from(["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket",
    "Sec-WebSocket-Extensions: permessage-deflate", "", ""].join("\r\n"));
  const captured: Buffer[] = [];
  service.on("upgrade", (_, socket, head) => {
    socket.write(switching);
    const decoder = new WsDecoder({ ...opts, maxBytes: 10000 });
    const accept = (chunk: Buffer) => {
      for (const msg of decoder.push(chunk)) {
        if (msg.opcode === 1) {
          captured.push(msg.data);
          socket.write(answer.subarray(0, 3));
          socket.end(answer.subarray(3));
        }
      }
    };
    socket.on("data", accept);
    accept(head);
  });
  const client = connect(port, "127.0.0.1");
  t.after(() => { client.destroy(); });
  const reply: Buffer[] = [];
  client.on("data", (chunk: Buffer) => reply.push(chunk));
  const upgrade = Buffer.from(["GET /backend-api/codex/responses HTTP/1.1", "Host: localhost", "Connection: Upgrade",
    "Upgrade: websocket", "Sec-WebSocket-Extensions: permessage-deflate", "Authorization: " + secret, "", ""].join("\r\n"));
  client.write(Buffer.concat([upgrade, start, ping, last]));
  await once(client, "end");
  assert.deepEqual(captured, [wire]);
  assert.deepEqual(Buffer.concat(reply), Buffer.concat([switching, answer]));
  assert.equal(rows.length, 1);
  check(rows[0]);
  assert.equal(rows[0].lite, false);
  assert.equal(rows[0].transport, "ws");
  assert.equal(rows[0].previous, true);
  assert.equal(rows[0].bytes, start.length + last.length);
});

test("a plain WS prewarm and a binary zstd request keep distinct usage without storing ids or unknown fields", async t => {
  const { service, port, rows } = await fixture(t);
  const initial = wsFrame(1, buf({ type: "response.create", input: [], generate: false }), { masked: true });
  const actual = wsFrame(2, zstdCompressSync(buf({ type: "response.create", model: secret,
    input: [{ type: "message", role: "user", content: [{ type: "input_image", image_url: "https://example.invalid/" + secret }] },
      { type: "function_call", name: secret, arguments: secret }] })), { masked: true });
  const replies = [0, 9].map(n => wsFrame(1, buf({ type: "response.completed", response: { id: secret,
    image: { context_compression: secret }, usage: { input_tokens: n }, output: [{ type: secret }] } }), { masked: false }));
  service.on("upgrade", (_, socket, head) => {
    let count = 0;
    const consume = (chunk: Buffer) => {
      count += chunk.length;
      if (count === initial.length + actual.length) socket.end(Buffer.concat([
        Buffer.from("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"),
        ...replies,
      ]));
    };
    socket.on("data", consume);
    consume(head);
  });
  const client = connect(port, "127.0.0.1");
  t.after(() => { client.destroy(); });
  client.resume();
  client.write(Buffer.concat([Buffer.from("GET /responses HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nX-OpenAI-Internal-Codex-Responses-Lite: ?1\r\n\r\n"),
    initial, actual]));
  await once(client, "end");
  assert.deepEqual(rows.map(r => [r.generate, r.images, r.usage.input_tokens, r.lite]), [[false, 0, 0, true], [true, 1, 9, true]]);
  assert.equal(rows[1].contextCompression.completed, null);
  assert.equal(rows[1].imageDetails[0].hash, null);
  assert(!JSON.stringify(rows).includes(secret));
});
