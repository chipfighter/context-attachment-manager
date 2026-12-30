import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import test from "node:test";
import workers, { Worker } from "node:worker_threads";
import { zstdCompressSync } from "node:zlib";
import { HttpRewriters, WorkerStartFailed, WorkerUnavailable } from "../../plugin/src/adapters/codex/http-pool.ts";
import type { Start, Work } from "../../plugin/src/adapters/codex/http-work.ts";
import { BodyTooLarge } from "../../plugin/src/core/engine/request-body.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { red, startThread, THREAD, turn, upload } from "./testfixtures.ts";

function settings(base: string, history = ""): Work {
  const sessions = join(base, "sessions");
  startThread(sessions, THREAD, {}, 0, turn("t") + history);
  return { sessions, dir: join(base, "selection"), thread: THREAD, turn: "t", fork: null,
    path: "/backend-api/codex/responses", limit: 1024 ** 2, historyLimit: 0, replayLimit: 1024 ** 2,
    native: true, resumeGroups: false };
}

test("the worker returns only the buffered body bytes and preserves malformed input fallback", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-wire-"));
  const work = settings(tmp.path);
  const pool = new HttpRewriters();
  try {
    for (const raw of ['{"input":[]}', "null", "{bad json"]) {
      for (const encoding of ["identity", "zstd"]) {
        const body = encoding === "identity" ? Buffer.from(raw) : zstdCompressSync(raw);
        const packet = Buffer.concat([Buffer.from("X-Synthetic: header\r\n\r\n"), body, Buffer.from("next")]);
        const part = packet.subarray(packet.length - body.length - 4, -4);
        const { value, status } = await pool.prepare(Readable.from([part]), { ...work, encoding },
          AbortSignal.timeout(8000), () => {});
        status();
        assert.equal(value.edited, false);
        assert.equal(value.receipt, undefined);
        assert.deepEqual(Buffer.from(value.body.buffer), body);
        assert.ok(part.equals(body), "the client slab remains usable");
      }
    }
  } finally { pool.close(); }
});

test("only two failed launches before any exchange leave a live upload for local processing", async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-worker-start-"));
  const work = settings(tmp.path);
  const pool = new HttpRewriters();
  const original = workers.Worker;
  let launches = 0;
  const controller = new AbortController();
  try {
    workers.Worker = new Proxy(original, {
      construct() {
        launches++;
        if (launches === 4) controller.abort();
        if (launches === 6) pool.close();
        throw Error("worker launch failed");
      },
    });
    syncBuiltinESMExports();
    const request = new PassThrough();
    const resume = t.mock.method(request, "resume");
    const wire = zstdCompressSync('{"input":[]}');
    request.write(wire.subarray(0, 5));
    const send = (req: Readable, signal: AbortSignal) =>
      pool.prepare(req, { ...work, encoding: "zstd" }, signal, () => assert.fail("unexpected read"));
    await assert.rejects(send(request, AbortSignal.timeout(8000)), WorkerStartFailed);
    assert.equal(launches, 2);
    assert.equal(resume.mock.callCount(), 0);
    request.end(wire.subarray(5));
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), wire);
    for (const signal of [controller.signal, AbortSignal.timeout(8000)]) {
      await assert.rejects(send(Readable.from([wire]), signal),
        error => error instanceof WorkerUnavailable && !(error instanceof WorkerStartFailed));
    }
    assert.equal(launches, 6);
  } finally {
    workers.Worker = original;
    syncBuiltinESMExports();
    pool.close();
  }
});

test("a failed worker launch reuses a healthy slot but never the slot that just failed", async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-worker-launch-"));
  const image = upload("msg_1", "t", [["hide.png", red]]);
  const work = settings(tmp.path, image);
  writeSelection({ threadId: THREAD, auto: false,
    unchecked: { "msg_1#0": { id: "IMG-001", at: "2026-09-24T10:00:00Z" } } }, work.dir);
  const pool = new HttpRewriters();
  const starts = t.mock.method(Worker.prototype, "postMessage");
  const original = workers.Worker;
  let launches = 0;
  try {
    const sibling = "11111111-1111-1111-1111-111111111111";
    startThread(work.sessions, sibling, {}, 0, turn("t"));
    // An idle worker is reused across chats. Hold the sibling's upload open
    // so this request must try to grow the pool before falling back to it.
    const pending = new PassThrough();
    const first = pool.prepare(pending, { ...work, thread: sibling }, AbortSignal.timeout(8000), () => {});
    first.catch(() => {});
    workers.Worker = new Proxy(original, {
      construct() { launches++; throw Error("worker launch failed"); },
    });
    syncBuiltinESMExports();
    const wire = Buffer.from(JSON.stringify({ input: [JSON.parse(image).payload] }));
    const send = () => pool.prepare(Readable.from([wire]), work, AbortSignal.timeout(8000), () => {});
    const { value, status } = await send();
    status();
    assert.equal(launches, 1);
    assert.equal(starts.mock.callCount(), 2);
    assert.equal(starts.mock.calls[0].this, starts.mock.calls[1].this);
    pending.end('{"input":[]}');
    const siblingResult = await first;
    siblingResult.status();
    assert.equal(siblingResult.value.details.inputItems, 0);
    const body = Buffer.from(value.body);
    assert.ok(body.includes("IMG-001") && !body.includes("base64"));
    starts.mock.mockImplementationOnce(() => { throw Error("lost worker"); });
    await assert.rejects(send(), error => error instanceof WorkerUnavailable && !(error instanceof WorkerStartFailed));
    assert.equal(starts.mock.callCount(), 3);
  } finally {
    workers.Worker = original;
    syncBuiltinESMExports();
    pool.close();
  }
});

test("cancelled, invalid and oversized uploads are not retried and leave the worker usable", async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-cancel-"));
  const work = settings(tmp.path);
  const pool = new HttpRewriters();
  const starts = t.mock.method(Worker.prototype, "postMessage");
  try {
    const controller = new AbortController();
    const pending = new PassThrough();
    const stopped = pool.prepare(pending, work, controller.signal, () => {});
    pending.write(Buffer.from('{"input":['));
    controller.abort();
    await assert.rejects(stopped);
    pending.destroy();
    await assert.rejects(pool.prepare(Readable.from([zstdCompressSync(Buffer.alloc(work.limit + 1))]),
      { ...work, encoding: "zstd" }, AbortSignal.timeout(8000), () => {}), BodyTooLarge);
    await assert.rejects(pool.prepare(Readable.from([Buffer.from("{}")]), { ...work, encoding: "unsupported" },
      AbortSignal.timeout(8000), () => {}), error => error instanceof Error && !(error instanceof WorkerUnavailable));
    assert.equal(starts.mock.callCount(), 3);
    const { status, value } = await pool.prepare(Readable.from([Buffer.from('{"input":[]}')]),
      work, AbortSignal.timeout(8000), () => {});
    status();
    assert.equal(value.details.inputItems, 0);
  } finally { pool.close(); }
});

test("a worker lost at EOF reprocesses the compressed body once with manual exclusions intact", async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-worker-exit-"));
  const image = upload("msg_1", "t", [["hide.png", red]]);
  const work = settings(tmp.path, image);
  writeSelection({ threadId: THREAD, auto: false,
    unchecked: { "msg_1#0": { id: "IMG-001", at: "2026-09-24T10:00:00Z" } } }, work.dir);
  const wire = zstdCompressSync(JSON.stringify({ input: [JSON.parse(image).payload] }));
  const request = Readable.from([wire]);
  const starts = t.mock.method(Worker.prototype, "postMessage");
  request.once("end", () => { void (starts.mock.calls[0].this as Worker).terminate(); });
  const pool = new HttpRewriters();
  const counts: number[] = [];
  try {
    const { value, status } = await pool.prepare(request, { ...work, encoding: "zstd" },
      AbortSignal.timeout(8000), bytes => counts.push(bytes));
    status();
    assert.equal(starts.mock.callCount(), 2);
    assert.notEqual(starts.mock.calls[0].this, starts.mock.calls[1].this);
    assert.deepEqual(counts, [wire.length]);
    assert.equal(value.report.workerRetried, true);
    assert.ok(value.edited);
    const body = Buffer.from(value.body);
    assert.ok(body.includes("IMG-001") && !body.includes("base64"));
  } finally { pool.close(); }
});

test("a lost port replays several credit windows before consuming the rest of a streamed upload", async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-worker-prefix-"));
  const work = { ...settings(tmp.path), limit: 8 * 1024 ** 2 };
  const request = new PassThrough();
  const first = Buffer.from('{"input":[],"prefix":"' + "a".repeat(5 * 1024 ** 2));
  const last = Buffer.from('end"}');
  const starts = t.mock.method(Worker.prototype, "postMessage");
  starts.mock.mockImplementationOnce(({ port }: Start) => {
    port.once("message", () => {
      port.close();
      request.end(last);
    });
  });
  const pool = new HttpRewriters();
  const counts: number[] = [];
  try {
    const result = pool.prepare(request, work, AbortSignal.timeout(8000), bytes => counts.push(bytes));
    request.write(first);
    const { value, status } = await result;
    status();
    assert.equal(starts.mock.callCount(), 2);
    assert.deepEqual(counts, [first.length, first.length + last.length]);
    assert.deepEqual(Buffer.from(value.body), Buffer.concat([first, last]));
  } finally { pool.close(); }
});

test("a second worker failure or a missing prefix never produces a partial success", async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-worker-fail-"));
  const work = { ...settings(tmp.path), limit: 12 * 1024 ** 2 };
  const pool = new HttpRewriters();
  const starts = t.mock.method(Worker.prototype, "postMessage", ({ port }: Start) => {
    port.once("message", () => port.close());
  });
  try {
    const fail = (bytes: number) => assert.rejects(pool.prepare(Readable.from([Buffer.alloc(bytes)]), work,
      AbortSignal.timeout(8000), () => {}), WorkerUnavailable);
    await fail(8 * 1024 ** 2 + 1);
    assert.equal(starts.mock.callCount(), 1);
    await fail(8 * 1024 ** 2);
    assert.equal(starts.mock.callCount(), 3);
    const request = new PassThrough();
    const pending = pool.prepare(request, work, AbortSignal.timeout(8000), () => {});
    pool.close();
    await assert.rejects(pending, WorkerUnavailable);
    assert.equal(starts.mock.callCount(), 4);
    request.destroy();
  } finally { pool.close(); }
});

test("concurrent prefixes share 16 MiB and a disconnected upload promptly releases its share", async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-worker-shared-"));
  const work = { ...settings(tmp.path), limit: 12 * 1024 ** 2 };
  const pool = new HttpRewriters();
  const starts = t.mock.method(Worker.prototype, "postMessage", ({ port }: Start) => {
    port.once("message", part => { if (part.length < 1024 ** 2) port.close(); });
  });
  const hold = () => {
    const request = new PassThrough();
    const ready = Promise.withResolvers<void>();
    const done = assert.rejects(pool.prepare(request, work, AbortSignal.timeout(8000), () => ready.resolve()),
      /upload interrupted/);
    request.write(Buffer.alloc(8 * 1024 ** 2));
    return { request, ready: ready.promise, done };
  };
  const first = hold(), second = hold();
  try {
    await Promise.all([first.ready, second.ready]);
    const fail = () => assert.rejects(pool.prepare(Readable.from([Buffer.from("{}")]), work, AbortSignal.timeout(8000),
      () => {}), WorkerUnavailable);
    await fail();
    assert.equal(starts.mock.callCount(), 3);
    first.request.destroy();
    await first.done;
    await fail();
    assert.equal(starts.mock.callCount(), 5);
  } finally {
    first.request.destroy();
    second.request.destroy();
    await Promise.all([first.done, second.done]);
    pool.close();
  }
});
