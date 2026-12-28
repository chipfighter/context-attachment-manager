import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { connectProject, ProjectError, type ProjectConnection, type ProjectOptions } from "../../sdk/src/index.ts";

const camRoot = resolve(import.meta.dirname, "../..");

test("SDK sends only the derived identity and keeps the model payload separate from host claims", async t => {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-sdk-channel-"));
  t.after(() => dir.remove());
  mkdirSync(join(dir.path, "src"));
  // A local stand-in inspects the wire, including the actual child environment.
  // Return only a boolean verdict. No identity or secret is written to disk.
  writeFileSync(join(dir.path, "src", "project-bridge.ts"), `
    import { createInterface } from "node:readline"
    const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
    const hello = JSON.parse((await lines.next()).value)
    const safe = process.argv.length === 2 && !process.env.CAM_SDK_TEST_TOKEN &&
      Object.keys(hello).sort().join() === "actor,project,session" &&
      /^[0-9a-f]{64}$/.test(hello.actor) && hello.session === "host"
    console.log(JSON.stringify({ value: safe ? "ABCDEF0123456789" : "invalid" }))
    const read = JSON.parse((await lines.next()).value)
    const claims = read.turn === "trusted" && read.call === "host-call" && read.action === "read" &&
      read.view.turn === "forged" && !read.stream
    console.log(JSON.stringify({ value: { parts: [], summary: claims ? "safe" : "wrong claims" } }))
  `);
  const previous = process.env.CAM_SDK_TEST_TOKEN;
  process.env.CAM_SDK_TEST_TOKEN = "synthetic";
  t.after(() => {
    if (previous === undefined) delete process.env.CAM_SDK_TEST_TOKEN;
    else process.env.CAM_SDK_TEST_TOKEN = previous;
  });
  const client = await connectProject({ camRoot: dir.path, project: dir.path, app: "app",
    tenant: "tenant", session: "host", secret: randomBytes(32) });
  try {
    const payload = { page: 1, turn: "forged", stream: "open", action: "publish" };
    assert.equal((await client.turn("trusted", "host-call").read("test", payload)).summary, "safe");
  } finally { await client.close(); }
});

function fixture(t: TestContext) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-project-sdk-"));
  const project = join(dir.path, "work"), data = join(dir.path, "data");
  mkdirSync(project);
  const store = new ProjectStore(data, project, true);
  const previous = process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR = data;
  const clients: ProjectConnection[] = [];
  t.after(async () => {
    if (previous === undefined) delete process.env.CAM_DATA_DIR;
    else process.env.CAM_DATA_DIR = previous;
    await Promise.all(clients.map(client => client.close()));
    store.close();
    dir.remove();
  });
  const options = { camRoot, project, app: "demo", tenant: "shop", session: "review", secret: randomBytes(32) };
  async function connect(changes?: Partial<ProjectOptions>) {
    const client = await connectProject({ ...options, ...changes });
    clients.push(client);
    return client;
  }
  async function grant(client: ProjectConnection) {
    await assert.rejects(client.turn("first").list(), { code: "access" });
    const peer = store.state().peers.find(row => row.fingerprint === client.fingerprint);
    assert.ok(peer);
    assert.equal(peer.host, "sdk");
    assert.equal(peer.access, null);
    store.manage({ op: "access", key: peer.key, access: {
      list: ["log"], read: ["log"], publish: ["log"], decide: true, expires: Date.now() + 600_000,
    } });
    return peer.key;
  }
  return { connect, grant, options, store, project };
}

test("project SDK requires a trusted host and an existing project, with no owner operations", async t => {
  const { connect, store, project } = fixture(t);
  for (const change of [{ project: "." }, { camRoot: "." }, { secret: randomBytes(31) }, { tenant: "" }])
    await assert.rejects(connect(change), TypeError);
  const other = join(project, "other");
  mkdirSync(other);
  await assert.rejects(connect({ project: other }), ProjectError);
  assert.deepEqual(store.state().peers, []);
  const client = await connect();
  assert.throws(() => client.turn(""), TypeError);
  assert.deepEqual(Object.keys(client.turn("one")).sort(), ["decide", "list", "original", "publish", "read", "review"]);
  await client.close();
  await assert.rejects(client.turn("two").list(), { code: "bridge" });
});

test("same-machine grants follow the application, tenant and private key across sessions", async t => {
  const { connect, grant, store } = fixture(t);
  const client = await connect();
  const key = await grant(client);
  const log = await store.upload("draft.log", Readable.from([Buffer.from("one\ntwo\n")]));
  const task = client.turn("review-1");
  assert.deepEqual((await task.list()).versions, []);
  store.manage({ op: "share", id: log.id, sharing: { hosts: ["sdk"] } });
  const [catalog, view] = await Promise.all([task.list(), task.read(log.id, { firstLine: 2, lastLine: 2 })]);
  assert.equal(catalog.versions[0].id, log.id);
  assert.equal("sharing" in catalog.versions[0], false);
  assert.deepEqual(view.parts, [{ type: "text", text: "two\n" }]);
  const original = await task.read(log.id, { format: "original" });
  assert.deepEqual(original.parts, [{ type: "document", mimeType: "text/plain",
    data: Buffer.from("one\ntwo\n").toString("base64") }]);
  for (const call of ["a", "b", "c", "c"]) {
    assert.equal((await client.turn("retry", call).read(log.id)).parts.length, 1);
  }
  assert.deepEqual((await client.turn("retry", "d").read(log.id)).parts, []);
  assert.equal((await client.turn("fresh").read(log.id)).parts.length, 1);
  const choice = { slot: "reference", id: log.id, base: 0, note: "approved" };
  const decision = await task.decide(choice);
  assert.equal(decision.id, log.id);
  await assert.rejects(task.decide(choice), ProjectError);
  await client.close();
  const next = await connect({ camRoot: join(camRoot, "plugin"), session: "second" });
  assert.equal(next.fingerprint, client.fingerprint);
  assert.deepEqual((await next.turn("second-1").list()).decisions, [decision]);
  for (const changes of [{ tenant: "other" }, { app: "other" }, { secret: randomBytes(32) }]) {
    const stranger = await connect(changes);
    assert.notEqual(stranger.fingerprint, client.fingerprint);
    await assert.rejects(stranger.turn("review-1").list(), { code: "access" });
    await assert.rejects(stranger.turn("review-1").read(log.id), ProjectError);
    await stranger.close();
  }
  store.manage({ op: "access", key, access: null });
  await assert.rejects(next.turn("second-2").list(), { code: "access" });
});

test("project SDK publishes only an enabled inbox file, never host or model paths", {
  skip: process.platform === "darwin",
}, async t => {
  const { connect, grant, project, store } = fixture(t);
  mkdirSync(join(project, "CAM-Inbox"));
  const file = "build.log";
  writeFileSync(join(project, "CAM-Inbox", file), "inside");
  writeFileSync(join(project, file), "outside");
  const client = await connect();
  await grant(client);
  const task = client.turn("build");
  await assert.rejects(task.publish({ file }), ProjectError);
  store.manage({ op: "inbox", enabled: true });
  for (const path of [join(project, file), "../" + file])
    await assert.rejects(task.publish({ file: path }), ProjectError);
  const version = await task.publish({ file });
  assert.equal("sharing" in version, false);
  assert.equal(version.source, "sdk");
  assert.equal(version.bytes, Buffer.byteLength("inside"));
  assert.equal(store.state().versions.length, 1);
});

test("project SDK streams an immutable original on demand and stops at revocation", async t => {
  const { connect, grant, store } = fixture(t);
  const client = await connect();
  await grant(client);
  const task = client.turn("export");
  const data = Buffer.from("1234567\n".repeat(600_000));
  const { id } = await store.upload("results.log", Readable.from([data]));
  const share = () => store.manage({ op: "share", id, sharing: { hosts: ["sdk"] } });
  share();
  await assert.rejects(task.read(id, { format: "original" }), ProjectError);
  const stream = task.original(id)[Symbol.asyncIterator]();
  const first = await stream.next();
  assert.ok(!first.done && first.value.length < data.length);
  await assert.rejects(buffer(task.original(id)), { code: "busy" });
  store.manage({ op: "share", id, sharing: { hosts: ["sdk"], limit: { firstLine: 1, lastLine: 2 } } });
  await assert.rejects(stream.next(), ProjectError);
  await assert.rejects(buffer(task.original(id)), ProjectError);
  share();
  const interrupted = task.original(id)[Symbol.asyncIterator]();
  await interrupted.next();
  store.manage({ op: "share", id, sharing: { hosts: [] } });
  share();
  await assert.rejects(interrupted.next(), { code: "access" });
  for await (const chunk of task.original(id)) {
    assert.deepEqual(chunk, first.value);
    break;
  }
  assert.deepEqual(await buffer(task.original(id)), data);
});
