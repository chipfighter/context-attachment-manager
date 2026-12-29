// Hold delivery of a real worker request. The other project lookup must
// complete before release, independent of disk or worker startup speed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { GoogleSession } from "../../plugin/src/adapters/antigravity/handoff-profile.ts";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { CodexProjectCalls } from "../../plugin/src/adapters/codex/project-worker.ts";
import { ProjectIdentities, projectIdentity } from "../../plugin/src/project-identity.ts";
import { workspace } from "./visual-fixtures.ts";

const name = "cam_project_list";
function pending(w: ReturnType<typeof workspace>) {
  const client = w.client("codex");
  client.ask("List.");
  client.add({ type: "function_call", name, arguments: "{}", id: "item", call_id: "call" });
  const { session, turn, peer } = client;
  const meta = { plugin_id: PLUGIN_ID, threadId: session, itemId: "item", callId: "call",
    "x-codex-turn-metadata": { thread_id: session, session_id: session, turn_id: turn } };
  return { session, peer, meta };
}

test("a busy Codex project worker leaves another session live and cannot override an account conflict", async t => {
  const w = workspace(t);
  mkdirSync(join(w.root, "state", "projects", "v1"), { recursive: true });
  const ids = new ProjectIdentities(w.homes, new GoogleSession(), w.root);
  const server = createServer(ids.handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address === "object");
  const lookup = (c: ReturnType<typeof pending>) => projectIdentity(address.port, w.root, "codex", name, {}, c.meta);
  const a = pending(w), b = pending(w);
  ids.observe(a.peer, {});
  ids.observe(b.peer, {});
  const gate = Promise.withResolvers<() => void>();
  const send = Worker.prototype.postMessage;
  const workers = new Set<Worker>();
  t.mock.method(Worker.prototype, "postMessage", function(this: Worker, ...args: Parameters<typeof send>) {
    const first = !workers.size;
    workers.add(this);
    if (first) gate.resolve(() => send.apply(this, args));
    else send.apply(this, args);
  });
  const blocked = lookup(a);
  const release = await Promise.race([gate.promise, blocked.then(() => assert.fail("expected a worker"))]);
  assert.equal((await lookup(b))?.session, b.session);
  assert.equal((await lookup(b))?.session, b.session);
  assert.equal(workers.size, 2);
  ids.observe({ ...a.peer, account: randomUUID() }, {});
  release();
  assert.equal(await blocked, null);
});

test("worker exit fails its own lookup and frees capacity for the queued call", async t => {
  const w = workspace(t), a = pending(w);
  const calls = new CodexProjectCalls();
  const verify = () => calls.verify(w.homes.codex, name, {}, a.meta, w.account.codex);
  const send = Worker.prototype.postMessage;
  const workers = new Set<Worker>();
  t.mock.method(Worker.prototype, "postMessage", function(this: Worker, ...args: Parameters<typeof send>) {
    workers.add(this);
    if (workers.size > 1) send.apply(this, args);
  });
  const first = verify(), second = verify();
  assert.equal(workers.size, 1);
  await [...workers][0].terminate();
  assert.equal(await first, null);
  assert.equal((await second)?.session, a.session);
  assert.equal(workers.size, 2);
});

test("Codex project workers bound pending calls and count queue time against the same deadline", async t => {
  const w = workspace(t), calls = new CodexProjectCalls();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const send = t.mock.method(Worker.prototype, "postMessage", () => {});
  const jobs = Array.from({ length: 19 }, () =>
    calls.verify(w.homes.codex, name, {}, { threadId: randomUUID() }, w.account.codex));
  assert.equal(send.mock.callCount(), 2);
  assert.equal(await Promise.race([jobs[18], Promise.resolve("queued")]), null);
  now = 5000;
  t.mock.timers.tick(now);
  assert.deepEqual(await Promise.all(jobs), Array(jobs.length).fill(null));
  assert.equal(send.mock.callCount(), 2);
});
