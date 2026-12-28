// Exercise the real HTTP/2 client and its session memory limit. Replace only TLS with loopback.
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import http2 from "node:http2";
import net from "node:net";
import { text } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
  const send = async (body: Buffer | null, signal = AbortSignal.timeout(8000), details?: Record<string, unknown>,
    h2Connection?: "fresh" | number) => {
    const path = body ? "/backend-api/codex/responses" : "/backend-api/codex/models";
    const headers: Record<string, string> = { host: target.host };
    if (body) headers["content-length"] = String(body.length);
    const reply = await sendUpstream({ ...target, h2Connection }, { method: body ? "POST" : "GET", path, headers, body }, signal, details);
    return { status: reply.status, text: await text(reply.body), retries: reply.retries };
  };
  return { sessions, send };
}

const ok = { status: 200, text: "ok", retries: 0 };

test("a fresh HTTP/2 probe remains private until complete while other requests proceed", async t => {
  let probe: http2.ServerHttp2Stream | undefined;
  const { send, sessions } = await loopback(t, stream => {
    stream.resume();
    if (probe) return stream.end("ok");
    probe = stream;
    stream.write("o");
  });
  const first: Record<string, unknown> = {};
  const pending = send(Buffer.from("{}"), undefined, first, "fresh");
  await t.waitFor(() => assert.ok(probe));
  const other: Record<string, unknown> = {};
  assert.deepEqual(await send(null, undefined, other), ok);
  assert.notEqual(other.connectionId, first.connectionId);
  assert.equal(sessions.size, 2);
  probe!.end("k");
  assert.deepEqual(await pending, ok);
  const next: Record<string, unknown> = {};
  assert.deepEqual(await send(null, undefined, next, Number(first.connectionId)), ok);
  assert.equal(next.connectionId, first.connectionId);
  assert.equal(next.reused, true);
});

test("a full pool retains only proven replacements and never evicts active streams", async t => {
  const busy: http2.ServerHttp2Stream[] = [];
  let fail = false;
  const { send, sessions } = await loopback(t, (stream, path) => {
    stream.resume();
    if (fail) return stream.close(http2.constants.NGHTTP2_PROTOCOL_ERROR);
    if (path.endsWith("responses")) busy.push(stream);
    else stream.end("ok");
  });
  for (let i = 0; i < 4; i++) assert.deepEqual(await send(null, undefined, {}, "fresh"), ok);
  const pending = Array.from({ length: 4 }, () => send(Buffer.from("{}")));
  await t.waitFor(() => assert.equal(busy.length, 4));
  assert.equal(sessions.size, 4);
  assert.equal(new Set(busy.map(stream => stream.session)).size, 4);
  const healthy: Record<string, unknown> = {};
  assert.deepEqual(await send(null, undefined, healthy, "fresh"), ok);
  assert.equal(sessions.size, 5);
  for (const stream of busy) stream.end("ok");
  assert.deepEqual(await Promise.all(pending), [ok, ok, ok, ok]);
  fail = true;
  await assert.rejects(send(null, undefined, {}, "fresh"), { code: "ERR_HTTP2_STREAM_ERROR" });
  fail = false;
  for (const session of [...sessions].slice(0, 4)) assert.equal(session.closed, false);
  const confirmed: Record<string, unknown> = {};
  assert.deepEqual(await send(null, undefined, confirmed, Number(healthy.connectionId)), ok);
  const next: Record<string, unknown> = {};
  assert.deepEqual(await send(null, undefined, next, Number(confirmed.connectionId)), ok);
  assert.equal(next.connectionId, confirmed.connectionId);
  assert.equal(next.reused, true);
});

test("an HTTP/1.1 answer to a scoped HTTP/2 offer does not downgrade another thread", async t => {
  const one = http.createServer((request, response) => { request.resume(); response.end("one"); });
  const two = http2.createServer();
  two.on("stream", stream => { stream.resume(); stream.end("two"); });
  for (const server of [one, two]) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  t.after(async () => {
    closeConnections();
    await Promise.all([one, two].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  });
  let offers = 0;
  t.mock.method(tls, "connect", (options: tls.ConnectionOptions, ready: () => void) => {
    assert.deepEqual(options.ALPNProtocols, ["h2", "http/1.1"]);
    const h2 = ++offers > 2;
    const port = ((h2 ? two : one).address() as net.AddressInfo).port;
    return Object.assign(net.connect(port, "127.0.0.1", ready), { alpnProtocol: h2 ? "h2" : "http/1.1" });
  });
  const target = { host: "example.test", port: 443, secure: true, via: null };
  const request = { method: "GET", path: "/", headers: { host: target.host }, body: null };
  const first = await sendUpstream({ ...target, h2Connection: "fresh" }, request, AbortSignal.timeout(3000));
  assert.equal(await text(first.body), "one");
  const second = await sendUpstream({ ...target, h2Connection: 100 }, request, AbortSignal.timeout(3000));
  assert.equal(await text(second.body), "one");
  const next = await sendUpstream(target, request, AbortSignal.timeout(3000));
  assert.equal(await text(next.body), "two");
  assert.equal(offers, 3);
});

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
  const details: Record<string, unknown> = {};
  for (let i = 1; i <= 2; i++) {
    pending.push(send(payload, undefined, i === 1 ? details : undefined));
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
  assert.equal(details.uploadTotalBytes, payload.length);
  assert.equal(details.uploadSubmittedBytes, payload.length);
  assert.equal(details.uploadWrittenBytes, payload.length);
  assert.ok(Number(details.uploadMaxWaitMs) > 0);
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
  const details: Record<string, unknown> = {};
  assert.deepEqual(await send(Buffer.alloc(2 << 20), AbortSignal.timeout(2500), details), { status: 413, text: "too large", retries: 0 });
  assert.equal(details.abortSource, "early-response");
  assert.ok(Number(details.uploadWrittenBytes) < 2 << 20);
  assert.equal(details.resetSource, undefined);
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
  const details: Record<string, unknown> = {};
  const stopped = assert.rejects(send(Buffer.alloc(2 << 20), abort.signal, details));
  await t.waitFor(() => assert.ok(started), { timeout: 3000 });
  await delay(40);
  assert.equal(details.proto, "h2");
  assert.equal(details.streamId, 1);
  assert.equal(Number(details.uploadSubmittedBytes) - Number(details.uploadWrittenBytes), 64 << 10);
  abort.abort(new Error("private cancellation reason"));
  // The proxy logs immediately in its client-close handler, before the promise rejects.
  assert.equal(details.abortSource, "signal");
  assert.equal(details.resetSource, "local");
  assert.equal(details.rstCode, http2.constants.NGHTTP2_CANCEL);
  assert.ok(Number(details.uploadMaxWaitMs) >= 20);
  assert.doesNotMatch(JSON.stringify(details), /private|example.test|codex/);
  await stopped;
  await t.waitFor(() => assert.equal(resets, 1), { timeout: 3000 });
  assert.deepEqual(await send(null), ok);
  assert.equal(sessions.size, 1);
});

test("a blocked stream reset before headers is logged without blaming the peer or resending the POST", async t => {
  let blocked: http2.ServerHttp2Stream | undefined;
  let posts = 0;
  const { send } = await loopback(t, (stream, path) => {
    if (path.endsWith("/models")) return stream.end("ok");
    posts++;
    blocked = stream;
    stream.pause();
  });
  const first: Record<string, unknown> = {};
  assert.deepEqual(await send(null, undefined, first), ok);
  const details: Record<string, unknown> = {};
  const failed = assert.rejects(send(Buffer.alloc(2 << 20), undefined, details), { code: "ERR_HTTP2_STREAM_ERROR" });
  await t.waitFor(() => assert.ok(blocked));
  await delay(40);
  blocked!.close(http2.constants.NGHTTP2_ENHANCE_YOUR_CALM);
  await failed;
  assert.equal(posts, 1);
  assert.equal(details.proto, "h2");
  assert.equal(details.reused, true);
  assert.equal(details.connectMs, 0);
  assert.equal(typeof first.connectionId, "number");
  assert.equal(details.connectionId, first.connectionId);
  assert.equal(details.streamId, 3);
  assert.equal(details.rstCode, http2.constants.NGHTTP2_ENHANCE_YOUR_CALM);
  assert.equal(details.resetSource, "unknown");
  assert.equal(details.abortSource, undefined);
  assert.ok(Number(details.uploadMaxWaitMs) >= 20);
  assert.ok(Number(details.uploadSubmittedBytes) < 2 << 20);
  assert.ok(Number(details.uploadWrittenBytes) < Number(details.uploadSubmittedBytes));
});

test("GOAWAY metadata excludes debug data and the next connection has a fresh id", async t => {
  let count = 0;
  const { send } = await loopback(t, stream => {
    if (!count++) stream.session!.goaway(0, stream.id, Buffer.from("private debug data"));
    stream.end("ok");
  });
  const first: Record<string, unknown> = {};
  const second: Record<string, unknown> = {};
  assert.deepEqual(await send(null, undefined, first), ok);
  assert.equal(first.goawayCode, 0);
  assert.equal(first.goawayLastStreamId, 1);
  assert.doesNotMatch(JSON.stringify(first), /private/);
  assert.deepEqual(await send(null, undefined, second), ok);
  assert.notEqual(first.connectionId, second.connectionId);
  assert.equal(second.reused, false);
  assert.equal(second.goawayCode, undefined);
});

test("a refused stream retries once with fresh upload counters and no stale reset", async t => {
  const payload = Buffer.alloc((2 << 20) + 17, "sensitive");
  let count = 0;
  const { send } = await loopback(t, stream => {
    stream.resume();
    stream.once("end", () => {
      if (!count++) stream.close(http2.constants.NGHTTP2_REFUSED_STREAM);
      else stream.end("ok");
    });
  });
  const details: Record<string, unknown> = {};
  assert.deepEqual(await send(payload, undefined, details), { ...ok, retries: 1 });
  assert.equal(count, 2);
  assert.equal(details.retries, 1);
  assert.equal(details.uploadSubmittedBytes, payload.length);
  assert.equal(details.uploadWrittenBytes, payload.length);
  assert.equal(details.streamId, 3);
  assert.equal(details.rstCode, undefined);
  assert.equal(details.resetSource, undefined);
  const first = details.firstAttempt as Record<string, unknown>;
  assert.equal(first.streamId, 1);
  assert.equal(first.rstCode, http2.constants.NGHTTP2_REFUSED_STREAM);
  assert.doesNotMatch(JSON.stringify(details), /sensitive|example.test|codex/);
});

test("a failed HTTP/1.1 recovery attempt reports the actual transport without retrying", async t => {
  let posts = 0;
  const server = http.createServer(request => {
    posts++;
    request.resume();
    request.on("end", () => request.socket.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const target = { host: "127.0.0.1", port: (server.address() as net.AddressInfo).port, secure: false, via: null };
  const body = Buffer.from("private body");
  const details: Record<string, unknown> = {};
  await assert.rejects(sendUpstream(target, { path: "/secret", method: "POST", headers: { authorization: "sensitive" }, body }, AbortSignal.timeout(3000), details));
  assert.equal(posts, 1);
  assert.equal(details.proto, "http/1.1");
  assert.equal(details.reused, false);
  assert.equal(typeof details.connectionId, "number");
  assert.equal(details.streamId, undefined);
  assert.equal(details.uploadSubmittedBytes, body.length);
  assert.equal(details.uploadWrittenBytes, body.length);
  assert.doesNotMatch(JSON.stringify(details), /secret|sensitive|private|127\.0\.0\.1/);
});
