// Only synthetic host records. All launches are captured, never forwarded to
// a real browser, native dialog or existing CAM profile.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";
import { GoogleSession } from "../../plugin/src/adapters/antigravity/handoff-profile.ts";
import { bindThread } from "../../plugin/src/adapters/codex/binding.ts";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { codexProject } from "../../plugin/src/adapters/codex/media-scope.ts";
import { bindingsDirOf } from "../../plugin/src/core/paths.ts";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { launchProjectOwner } from "../../plugin/src/project-control.ts";
import { codexProjectPanel, type ProjectLauncher } from "../../plugin/src/project-host-panel.ts";
import { ProjectIdentities } from "../../plugin/src/project-identity.ts";
import { workspace } from "./visual-fixtures.ts";

test("Codex checks the host's own main thread before opening management, with no URL in the reply", async t => {
  const w = workspace(t);
  const c = w.client("codex");
  c.ask("Inspect the project.");
  const threadId = c.session, meta = { threadId, thread_id: threadId, progressToken: 42, plugin_id: PLUGIN_ID };
  const launches: Parameters<ProjectLauncher>[] = [];
  const open: ProjectLauncher = async (...args) => { launches.push(args); return true; };
  const invoke = (claim: Record<string, unknown> | undefined, extra = {}) =>
    codexProjectPanel(w.root, w.homes.codex, { action: "open", ...extra }, claim, open);
  const expected = (status: string) => ({ content: [], _meta: { project: { status } } });
  for (const claim of [undefined, {}, { threadId: randomUUID() }, { ...meta, thread_id: randomUUID() },
    { ...meta, "x-codex-turn-metadata": {} }, { ...meta, itemId: "nested" }, { ...meta, callId: "tool" },
    { ...meta, plugin_id: "other" }, { ...meta, session_id: randomUUID() }, { ...meta, agent_path: "/root/child" }]) {
    const answer = await invoke(claim);
    assert(["denied", "unavailable"].includes(answer._meta.project.status));
    assert.deepEqual(answer, expected(answer._meta.project.status));
  }
  for (const extra of [{ action: "manage" }, { project: w.project }, { session: c.session }, { threadId }, { key: "owner" }])
    assert.deepEqual(await invoke(meta, extra), expected("denied"));
  const fork = w.client("codex");
  writeFileSync(fork.file, readFileSync(fork.file, "utf8").replace('"source":"cli"', '"source":"cli","parent_thread_id":"' + threadId + '"'));
  assert.notEqual((await invoke({ threadId: fork.session }))._meta.project.status, "opened");
  assert.deepEqual(launches, []);
  assert.deepEqual(await invoke(meta, { lang: "zh" }), expected("opened"));
  assert.deepEqual(launches, [[w.root, w.project, false]]);
  const failed = await codexProjectPanel(w.root, w.homes.codex, { action: "open" }, meta,
    async () => { throw Error("Private launcher details"); });
  assert.deepEqual(failed, expected("unavailable"));
  bindThread(threadId, randomUUID(), bindingsDirOf(w.root));
  assert.deepEqual(await invoke(meta), expected("denied"));
  assert.equal(launches.length, 1);
  assert(!existsSync(join(w.root, "state", "projects")));
});

test("Codex status creates no project or enrollment and counts only the caller's visible versions and choices", async t => {
  const w = workspace(t);
  const c = w.client("codex");
  c.ask("Check the status.");
  const status = async () => {
    const result = await codexProjectPanel(w.root, w.homes.codex, { action: "status" }, {threadId: c.session},
      async () => assert.fail("unexpected launch"));
    assert.deepEqual(result.content, []);
    assert(!("structuredContent" in result));
    return result._meta.project;
  };
  assert.deepEqual(await status(), { status: "available" });
  assert(!existsSync(join(w.root, "state", "projects")));
  using owner = new ProjectStore(w.root, w.project, true);
  const who = { ...codexProject(w.homes.codex, c.session), session: c.session, turn: c.turn };
  const shared = await owner.upload("shared.log", Readable.from([Buffer.from("shared")]));
  const hidden = await owner.upload("private.log", Readable.from([Buffer.from("private")]));
  owner.manage({ op: "share", id: shared.id, sharing: { hosts: ["codex"] } });
  owner.manage({ op: "decide", slot: "visible", id: shared.id, base: 0 });
  owner.manage({ op: "decide", slot: "private", id: hidden.id, base: 0 });
  assert.deepEqual(await status(), { status: "available" });
  assert.deepEqual(owner.state().peers, []);
  assert.throws(() => owner.list(who), { code: "access" });
  assert.deepEqual(await status(), { status: "pending" });
  const { key } = owner.state().peers[0];
  owner.manage({ op: "access", key, access: { list: ["log"], read: [], publish: [], decide: false, expires: Date.now() + 60_000 } });
  assert.deepEqual(await status(), { status: "active", name: "project", versions: 1, decisions: 1 });
  owner.manage({ op: "share", id: shared.id, sharing: { hosts: ["claude"] } });
  assert.deepEqual(await status(), { status: "active", name: "project", versions: 0, decisions: 0 });
  owner.manage({ op: "access", key, access: null });
  assert.deepEqual(await status(), { status: "available" });
  assert.deepEqual(owner.state().peers, []);
  owner.manage({ op: "enable", enabled: false });
  assert.deepEqual(await status(), { status: "disabled" });
});

const headers = { host: "localhost:17891", origin: "http://localhost:17891", "sec-fetch-site": "same-origin",
  "content-type": "application/json", "x-cam-panel": "1" };
function claude(t: TestContext, launch?: ProjectLauncher) {
  const w = workspace(t);
  const c = w.client("claude");
  c.ask("Check the project.");
  let active = true;
  const calls: Parameters<ProjectLauncher>[] = [];
  const ids = new ProjectIdentities(w.homes, new GoogleSession(), w.root, () => active, async (...args) => {
    calls.push(args);
    return launch ? launch(...args) : true;
  });
  const url = "/__cam/claude/project?session=" + c.session;
  const event = (event: string) => ids.event({ session: c.session, event, promptId: c.turn });
  const request = (body = '{"action":"open"}', extra = {}, target = url) =>
    ids.panel.request("POST", target, { ...headers, ...extra }, body);
  return { w, c, ids, calls, url, event, request, stop: () => { active = false; } };
}

test("Claude requires independent confirmation even before the first catalog exists", async t => {
  const { w, c, ids, calls, url, event, request } = claude(t);
  assert.deepEqual(await request('{"action":"status"}'), { status: 200, body: { status: "confirm" } });
  for (const extra of [{ origin: undefined }, { origin: "https://elsewhere.invalid" }, { "x-cam-panel": undefined },
    { "sec-fetch-site": "cross-site" }, { "content-type": "text/plain" }]) assert.equal((await request(undefined, extra)).status, 403);
  for (const bad of ['{}', '{"action":"manage"}', '{"action":"open","project":"other"}', '{"action":"open","action":"open"}'])
    assert.equal((await request(bad)).status, 403);
  assert.equal((await request(undefined, {}, url + "&session=" + randomUUID())).status, 403);
  assert.deepEqual(await request(), { status: 200, body: { status: "denied" } });
  event("prompt");
  assert.deepEqual(await request(), { status: 200, body: { status: "denied" } });
  ids.observe(c.peer, c.json);
  c.finish();
  event("end");
  assert.deepEqual(await request(), { status: 200, body: { status: "opened" } });
  assert.deepEqual(calls, [[w.root, w.project, true]]);
  assert(!existsSync(join(w.root, "state", "projects")));
});

test("Claude cannot open on a stale, switched, forked or conflicting main conversation", async t => {
  for (const reason of ["retired", "clear", "resume", "fork", "account", "later", "incomplete"]) {
    const { c, ids, calls, event, request, stop } = claude(t);
    event("prompt");
    ids.observe(c.peer, c.json);
    if (reason === "retired") stop();
    if (reason === "clear") event("clear");
    if (reason === "resume") { c.finish(); event("end"); event("clear"); }
    if (reason === "fork") writeFileSync(c.file, readFileSync(c.file, "utf8").replace('"type":"user"', '"type":"user","forkedFrom":"fork"'));
    if (reason === "account") ids.observe(c.peer, {
      metadata: { user_id: JSON.stringify({ session_id: c.session, account_uuid: randomUUID() }) },
    });
    if (reason === "later") { c.finish(); c.ask("Later"); }
    if (reason === "incomplete") event("end");
    assert.deepEqual(await request(), { status: 200, body: { status: "denied" } }, reason);
    assert.deepEqual(calls, []);
  }
});

test("a Claude browser cannot activate a first-time project or reopen an existing one without the native prompt", async t => {
  for (const first of [true, false]) {
    const approvals: [string, boolean][] = [];
    const { w, c, ids, event, request } = claude(t, (root, project, confirm) =>
      launchProjectOwner(root, project, confirm, {
        approve: async (dir, setup) => { approvals.push([dir, setup]); return false; },
        open: async () => assert.fail("unexpected browser launch"),
        start: async () => assert.fail("unexpected server launch"),
      }));
    if (!first) new ProjectStore(w.root, w.project, true).close();
    event("prompt");
    ids.observe(c.peer, c.json);
    assert.deepEqual(await request(), { status: 200, body: { status: "unavailable" } });
    assert.deepEqual(approvals, [[w.project, first]]);
    if (first) assert(!existsSync(join(w.root, "state", "projects")));
  }
});

test("Claude launch waits for confirmation, suppresses duplicate prompts and exposes no error detail", async t => {
  for (const cancel of [true, false]) {
    const reply = Promise.withResolvers<boolean>();
    const { c, ids, calls, event, request } = claude(t, () => reply.promise);
    event("prompt");
    ids.observe(c.peer, c.json);
    const opening = request();
    assert.equal(calls.length, 1);
    assert.deepEqual(await request(), { status: 200, body: { status: "unavailable" } });
    if (cancel) reply.resolve(false);
    else reply.reject(Error("Private owner URL"));
    assert.deepEqual(await opening, { status: 200, body: { status: "unavailable" } });
    assert.equal(calls.length, 1);
  }
});
