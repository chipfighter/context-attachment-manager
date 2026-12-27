// The browser API on a real loopback listener. No browser profile, project
// files, host sessions or CAM installation are needed.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, readdirSync, realpathSync } from "node:fs";
import { request, type IncomingHttpHeaders, type OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import { MAX_BLOB_BYTES } from "../../plugin/src/core/project/blobs.ts";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import type { Revision } from "../../plugin/src/core/project/types.ts";
import { startProjectPanel } from "../../plugin/src/project-panel.ts";

type Reply = { status: number; headers: IncomingHttpHeaders; body: Buffer };
type Body = string | Buffer | Buffer[];
const json = { "Content-Type": "application/json" };
const upload = { "Content-Type": "application/octet-stream", "X-CAM-Name": encodeURIComponent("日志 1.log") };

async function fixture(t: TestContext, idleMs?: number) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-project-web-"));
  const project = join(dir.path, "project"), data = join(dir.path, "data");
  let store: ProjectStore | undefined, panel: Awaited<ReturnType<typeof startProjectPanel>> | undefined;
  t.after(async () => { await panel?.close(); store?.close(); dir.remove(); });
  mkdirSync(project);
  store = new ProjectStore(data, project, true);
  panel = await startProjectPanel(store, { idleMs });
  const url = new URL(panel.url);
  const auth = { Authorization: "Bearer " + url.hash.slice(1) };
  const write = { ...auth, Origin: url.origin };
  function send(path: string, headers: OutgoingHttpHeaders = auth, body?: Body, method = body === undefined ? "GET" : "POST") {
    return new Promise<Reply>((resolve, reject) => {
      const req = request({ hostname: url.hostname, port: url.port, path, agent: false, method, headers }, res => {
        buffer(res).then(body => resolve({ body, status: res.statusCode!, headers: res.headers }), reject);
      });
      req.once("error", reject);
      if (Array.isArray(body)) {
        for (const chunk of body) req.write(chunk);
        req.end();
      } else req.end(body);
    });
  }
  const post = (value: object, path = "/api/action") => send(path, { ...write, ...json }, JSON.stringify(value));
  return { panel, url, send, auth, write, post, store, dir: dir.path };
}

function value(res: Reply) {
  assert.equal(res.status, 200, res.body.toString("utf8", 0, 200));
  return JSON.parse(res.body.toString());
}

test("project panel serves a static shell and binds the private API to the local origin and fragment secret", async t => {
  const { url, send, auth, write, store } = await fixture(t);
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(Number(url.port));
  assert.match(url.hash, /^#[\w-]{43}$/);
  assert.equal(url.search, "");
  for (const path of ["/", "/project.js", "/project.css"]) {
    const page = await send(path, {});
    assert.equal(page.status, 200);
    assert.match(page.headers["cache-control"]!, /no-store/);
    assert.match(String(page.headers["content-security-policy"]), /frame-ancestors 'none'/);
    assert.equal(page.headers["referrer-policy"], "no-referrer");
    assert.equal(page.headers["cross-origin-resource-policy"], "same-origin");
    assert(!page.body.includes(url.hash.slice(1)));
  }
  const path = "/api/state";
  const state = await send(path);
  assert.deepEqual(value(state), store.state());
  assert.match(state.headers["cache-control"]!, /no-store/);
  assert.equal((await send(path, {})).status, 401);
  assert.equal((await send(path + "?token=" + url.hash.slice(1), {})).status, 401);
  assert.equal((await send(path, { ...auth, Host: "localhost:" + url.port })).status, 403);
  assert.equal((await send(path, { ...auth, "Sec-Fetch-Site": "same-site" })).status, 403);
  assert.equal((await send(path, { ...auth, Authorization: [auth.Authorization, auth.Authorization] })).status, 400);
  const change = JSON.stringify({ op: "enable", enabled: !value(state).enabled });
  assert.equal((await send("/api/action", { Origin: url.origin, ...json }, change)).status, 401);
  for (const headers of [auth, { ...write, Origin: "null" }, { ...write, Origin: "https://example.invalid" }]) {
    const denied = await send("/api/action", { ...headers, ...json }, change);
    assert.equal(denied.status, 403);
    assert.equal(denied.headers["access-control-allow-origin"], undefined);
  }
  assert.deepEqual(store.state(), value(state));
});

test("project API accepts only scoped operations and bounded requests", async t => {
  const { send, post, write, store, dir } = await fixture(t);
  const before = store.state();
  assert.equal((await send("/api/action", write, "{}")).status, 415);
  for (const raw of ["{", "[]", "null", Buffer.from([0xff])]) {
    assert.equal((await send("/api/action", { ...write, ...json }, raw)).status, 400);
  }
  const large = Buffer.alloc(65_537, 32);
  for (const body of [large, [large.subarray(0, 42), large.subarray(42)]]) {
    assert.equal((await send("/api/action", { ...write, ...json }, body)).status, 413);
  }
  for (const body of [{ op: "enable", enabled: !before.enabled, project: dir }, { op: "upload", file: "test.log" }]) {
    const refused = await post(body);
    assert.equal(refused.status, 400);
    assert(!refused.body.includes(dir));
  }
  assert.equal((await post({ id: "x", root: dir }, "/api/preview")).status, 400);
  assert.equal((await send("/api/file/../root")).status, 404);
  for (const name of ["", "%zz", "..%2Ftest.log", "C%3A%5Ctest.log"]) {
    const res = await send("/api/upload", { ...write, ...upload, "X-CAM-Name": name }, "test");
    assert.equal(res.status, 400);
  }
  assert.equal((await send("/api/upload", { ...write, ...upload, "Content-Length": MAX_BLOB_BYTES + 1 }, "")).status, 413);
  assert.deepEqual(store.state(), before);
  assert.equal(value(await post({ op: "enable", enabled: !before.enabled })).enabled, !before.enabled);
});

test("owner uploads remain private, preview only selected lines, and stream exact immutable versions", async t => {
  const { send, auth, write, post } = await fixture(t);
  const original = Buffer.from("first\n第二行\n" + "long entry\n".repeat(8000));
  const version: Revision = value(await send("/api/upload", { ...write, ...upload },
    [original.subarray(0, 7), original.subarray(7)]));
  assert.equal(version.bytes, original.length);
  assert.deepEqual(version.sharing.hosts, []);
  const next: Revision = value(await send("/api/upload", {
    ...write, ...upload, "X-CAM-Asset": version.asset, "X-CAM-Title": encodeURIComponent("新版"),
  }, "new content"));
  assert.equal(next.asset, version.asset);
  assert.equal(next.title, "新版");
  assert.notEqual(next.id, version.id);
  assert.equal(next.version, version.version + 1);
  const choose = { op: "decide", slot: "reference", id: next.id, base: 0 };
  assert.equal(value(await post(choose)).decisions[0].id, next.id);
  const conflict = await post({ ...choose, id: version.id });
  assert.equal(conflict.status, 409);
  assert.equal(JSON.parse(conflict.body.toString()).code, "conflict");
  const preview = value(await post({ id: version.id, view: { firstLine: 2, lastLine: 2 } }, "/api/preview"));
  assert.deepEqual(preview.parts, [{ type: "text", text: "第二行\n" }]);
  const path = "/api/file/" + version.id;
  assert.equal((await send(path, {})).status, 401);
  const info = await send(path, auth, undefined, "HEAD");
  assert.equal(info.body.length, 0);
  assert.equal(info.headers["content-length"], String(original.length));
  assert.equal(info.headers["accept-ranges"], "bytes");
  assert.match(info.headers["content-disposition"]!, /^attachment;/);
  assert.deepEqual((await send(path)).body, original);
  for (const [range, start, end] of [
    ["bytes=7-65539", 7, 65539], ["bytes=11-", 11, original.length - 1],
    ["bytes=-10", original.length - 10, original.length - 1], ["bytes=42-999999", 42, original.length - 1],
  ] as const) {
    const reply = await send(path, { ...auth, Range: range });
    assert.equal(reply.status, 206);
    assert.equal(reply.headers["content-range"], "bytes " + start + "-" + end + "/" + original.length);
    assert.deepEqual(reply.body, original.subarray(start, end + 1));
  }
  for (const range of ["bytes=10-9", "bytes=-0", "bytes=1-2,3-4", "bytes=" + original.length + "-"]) {
    const reply = await send(path, { ...auth, Range: range });
    assert.equal(reply.status, 416);
    assert.equal(reply.headers["content-range"], "bytes */" + original.length);
  }
  const second = await fixture(t);
  assert.equal((await second.send(path, auth)).status, 401);
  assert.equal((await second.send(path)).status, 404);
});

test("project panel stops after inactivity and can be closed twice", { timeout: 30_000 }, async t => {
  const { panel } = await fixture(t, 50);
  await panel.closed;
  await panel.close();
});

test("closing a panel mid-upload waits for staging cleanup", { timeout: 30_000 }, async t => {
  const { panel, store, url, dir, write } = await fixture(t);
  const started = Promise.withResolvers<void>(), save = store.upload.bind(store);
  t.mock.method(store, "upload", (...[name, source, options]: Parameters<typeof save>) => {
    async function* observe() {
      for await (const bytes of source) {
        yield bytes;
        started.resolve();
      }
    }
    return save(name, observe(), options);
  });
  const requestBody = request({ hostname: url.hostname, port: url.port, path: "/api/upload",
    method: "POST", agent: false, headers: { ...write, ...upload } });
  requestBody.on("error", started.reject);
  requestBody.write("partial data");
  await started.promise;
  await panel.close();
  assert.deepEqual(store.state().versions, []);
  assert(!readdirSync(dir, { recursive: true }).some(name => name.includes(".tmp-")));
});
