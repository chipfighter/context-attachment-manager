// Exercise the real HTTP/2 client and its session memory limit. Replace only TLS with loopback.
import assert from "node:assert/strict";
import { once } from "node:events";
import http2 from "node:http2";
import net from "node:net";
import { text } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import tls from "node:tls";
import { closeConnections, sendUpstream } from "../../plugin/src/core/engine/upstream.ts";

async function loopback(t: TestContext, receive: (stream: http2.ServerHttp2Stream, path: string) => void) {
  const server = http2.createServer();
  const sessions = new Set<http2.ServerHttp2Session>();
  server.on("session", session => {
    sessions.add(session);
    session.on("error", () => {});
    session.on("stream", (stream, headers) => {
      stream.on("error", () => {});
      receive(stream, String(headers[":path"]));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as net.AddressInfo;
  t.mock.method(tls, "connect", (_options: unknown, ready: () => void) =>
    Object.assign(net.connect(port, "127.0.0.1", ready), { alpnProtocol: "h2" }));
  t.after(async () => {
    closeConnections();
    for (const session of sessions) session.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const target = { host: "example.test", port: 443, secure: true, via: null };
  const send = async (body: Buffer | null, signal = AbortSignal.timeout(8000)) => {
    const path = body ? "/backend-api/codex/responses" : "/backend-api/codex/models";
    const headers: Record<string, string> = { host: target.host };
    if (body) headers["content-length"] = String(body.length);
    const reply = await sendUpstream(target, { method: body ? "POST" : "GET", path, headers, body }, signal);
    return { status: reply.status, text: await text(reply.body), retries: reply.retries };
  };
  return { sessions, send };
}

const ok = { status: 200, text: "ok", retries: 0 };

test("two stalled uploads exceeding the shared HTTP/2 budget leave room for models and a small POST", async t => {
  const uploads: http2.ServerHttp2Stream[] = [];
  const payload = Buffer.alloc((34 << 20) + 17, 0x61);
  payload[0] = 1;
  payload[payload.length - 1] = 2;
  const { send, sessions } = await loopback(t, (stream, path) => {
    if (path.endsWith("/responses") && uploads.length < 2) {
      uploads.push(stream);
      stream.pause();
    } else {
      stream.resume();
      stream.end("ok");
    }
  });
  // Both requests must be on the wire before the probe, with neither upload allowed to finish.
  const pending = [];
  for (let i = 1; i <= 2; i++) {
    pending.push(send(payload));
    await t.waitFor(() => assert.equal(uploads.length, i), { timeout: 3000 });
  }
  const results = Promise.allSettled(pending);
  const probes = await Promise.allSettled([send(null), send(Buffer.from("{}"))]);
  const lengths = [0, 0];
  for (const [i, stream] of uploads.entries()) {
    stream.on("data", (data: Buffer) => {
      assert.ok(data.equals(payload.subarray(lengths[i], lengths[i] + data.length)));
      lengths[i] += data.length;
    });
    stream.on("end", () => stream.end("ok"));
    stream.resume();
  }
  const completed = await results;
  assert.deepEqual(probes, [ok, ok].map(value => ({ status: "fulfilled", value })));
  assert.deepEqual(completed, [ok, ok].map(value => ({ status: "fulfilled", value })));
  assert.deepEqual(lengths, [payload.length, payload.length]);
  assert.equal(sessions.size, 1);
});

test("an early HTTP/2 rejection completes even when the peer never reads the request body", async t => {
  let posts = 0;
  const { send, sessions } = await loopback(t, (stream, path) => {
    if (path.endsWith("/models")) return stream.end("ok");
    posts++;
    stream.pause();
    stream.respond({ ":status": 413 });
    stream.end("too large");
  });
  assert.deepEqual(await send(Buffer.alloc(2 << 20), AbortSignal.timeout(2500)), { status: 413, text: "too large", retries: 0 });
  assert.deepEqual(await send(null), ok);
  assert.equal(posts, 1);
  assert.equal(sessions.size, 1);
});

test("cancelling a blocked HTTP/2 upload releases it and leaves sibling requests usable", async t => {
  let resets = 0;
  let started = false;
  const { send, sessions } = await loopback(t, (stream, path) => {
    if (path.endsWith("/models")) return stream.end("ok");
    stream.once("aborted", () => { resets++; });
    stream.pause();
    started = true;
  });
  const abort = new AbortController();
  const stopped = assert.rejects(send(Buffer.alloc(2 << 20), abort.signal));
  await t.waitFor(() => assert.ok(started), { timeout: 3000 });
  abort.abort();
  await stopped;
  await t.waitFor(() => assert.equal(resets, 1), { timeout: 3000 });
  assert.deepEqual(await send(null), ok);
  assert.equal(sessions.size, 1);
});
