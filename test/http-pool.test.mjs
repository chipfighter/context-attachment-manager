import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import test, { after } from "node:test";

const home = mkdtempSync(join(tmpdir(), "cam-http-pool-"));
after(() => rmSync(home, { recursive: true, force: true }));
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home, TEMP: home, TMP: home, TMPDIR: home,
  CODEX_HOME: join(home, "codex"), CAM_DATA_DIR: join(home, "data"), CLAUDE_CONFIG_DIR: join(home, "claude"),
  GEMINI_HOME: join(home, "gemini"), CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", NO_PROXY: "*",
});
const { HttpRewriters, WorkerStartFailed } = await import("../plugin/src/adapters/codex/http-pool.ts");
const { SelectionUnavailable } = await import("../plugin/src/adapters/codex/selection.ts");
const { writeSelection } = await import("../plugin/src/core/selection.ts");
const body = Buffer.from(JSON.stringify({ input: [{ type: "message", role: "user", content: "Hello" }] }));
const work = (thread = randomUUID()) => ({
  thread, turn: randomUUID(), fork: null, path: "/responses", sessions: join(home, "sessions"),
  dir: join(home, "selection"), limit: 1024 ** 2, historyLimit: 0, native: false, resumeGroups: false,
});

function setup(t) {
  const pool = new HttpRewriters();
  t.after(() => pool.close());
  return pool;
}

function prepare(pool, job, req = Readable.from([body]), count = () => {}) {
  return pool.prepare(req, job, new AbortController().signal, count);
}

// Check scheduling directly instead of relying on machine-specific startup times.
test("warm reserves no owner, expires even without a request and respects close", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pool = setup(t);
  pool.warm();
  assert.equal(pool.slots.size, 1);
  assert.equal(pool.owners.size, 0);
  t.mock.timers.tick(90_000);
  pool.warm();
  assert.equal(pool.slots.size, 1);
  t.mock.timers.tick(30_000);
  assert.equal(pool.slots.size, 0);
  pool.close();
  pool.warm();
  assert.equal(pool.slots.size, 0);
});

test("an upload cancels warm expiry until the last status port closes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pool = setup(t);
  pool.warm();
  const [slot] = pool.slots;
  const req = new PassThrough();
  const job = work();
  const pending = prepare(pool, { ...job, replayLimit: job.limit }, req);
  t.mock.timers.tick(120_000);
  assert.ok(pool.slots.has(slot));
  req.end(body);
  const result = await pending;
  t.mock.timers.tick(120_000);
  assert.ok(pool.slots.has(slot));
  const [port] = slot.ports;
  const closed = once(port, "close");
  result.status();
  await closed;
  t.mock.timers.tick(120_000);
  assert.equal(pool.slots.size, 0);
});

test("sequential chats reuse the warmed worker and still validate selection", async t => {
  const pool = setup(t);
  pool.warm();
  const [slot] = pool.slots;
  for (const job of [work(), work()]) {
    const result = await prepare(pool, job);
    result.status();
    assert.deepEqual(Buffer.from(result.value.body), body);
    assert.equal(pool.owners.get(job.thread).slot, slot);
    assert.equal(pool.slots.size, 1);
  }
  const invalid = work();
  writeSelection({ threadId: invalid.thread, unchecked: { bad: {} } }, invalid.dir);
  await assert.rejects(prepare(pool, invalid), SelectionUnavailable);
});

test("busy workers allow growth while 413 feedback keeps its original owner", async t => {
  const pool = setup(t);
  const first = work();
  const result = await prepare(pool, { ...first, replayLimit: first.limit });
  const owner = pool.owners.get(first.thread);
  const [port] = owner.slot.ports;
  const closed = once(port, "close");
  result.status(body.length);
  await closed;
  assert.equal(owner.requests, 0);
  const req = new PassThrough();
  const pending = prepare(pool, work(), req);
  assert.equal(owner.slot.active, 1);
  pool.warm();
  assert.equal(pool.slots.size, 1);
  const other = await prepare(pool, work());
  other.status();
  assert.equal(pool.slots.size, 2);
  const retry = await prepare(pool, first);
  retry.status();
  assert.equal(pool.owners.get(first.thread), owner);
  req.end(body);
  (await pending).status();
});

test("a failed warm worker replays the consumed prefix once on a surviving peer", async t => {
  const pool = setup(t);
  pool.warm();
  const [failed] = pool.slots;
  const req = new PassThrough();
  const job = work();
  const counts = [];
  const pending = prepare(pool, job, req, n => counts.push(n));
  req.write(body.subarray(0, 8));
  const other = work();
  (await prepare(pool, other)).status();
  const peer = pool.owners.get(other.thread).slot;
  assert.notEqual(peer, failed);
  assert.deepEqual(counts, [8]);
  await failed.worker.terminate();
  req.end(body.subarray(8));
  const { value, status } = await pending;
  status();
  assert.equal(value.report.workerRetried, true);
  assert.deepEqual(Buffer.from(value.body), body);
  assert.deepEqual(counts, [8, body.length]);
  assert.equal(pool.owners.get(job.thread).slot, peer);
});

test("a failed warm attempt leaves the original constructor fallback untouched", async t => {
  const pool = setup(t);
  const start = t.mock.method(pool, "createSlot", () => undefined);
  pool.warm();
  const req = Readable.from([body]);
  await assert.rejects(prepare(pool, work(), req), WorkerStartFailed);
  assert.equal(start.mock.callCount(), 3);
  assert.equal(req.readableDidRead, false);
  assert.equal(req.readable, true);
});
