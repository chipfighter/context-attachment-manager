// Local, disposable host records, real hook and authenticated loopback RPC.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { GoogleSession } from "../../plugin/src/adapters/antigravity/handoff-profile.ts";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { ProjectIdentities, projectIdentity } from "../../plugin/src/project-identity.ts";
import { agFixture, googleHeaders, googleRoute, profile } from "./visual-antigravity-fixtures.ts";
import { workspace } from "./visual-fixtures.ts";

type Json = Record<string, any>;
const list = "cam_project_list", publish = "cam_project_publish";
const prefix = "mcp__plugin_codex-attachment-manager_codex_attachment_manager__";

async function setup(t: TestContext, google = new GoogleSession(), active = () => true) {
  const w = workspace(t);
  mkdirSync(join(w.root, "state", "projects", "v1"), { recursive: true });
  const homes = { ...w.homes, antigravity: join(w.root, "..", ".gemini") };
  const identities = new ProjectIdentities(homes, google, w.root, active);
  const server = createServer(identities.handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address === "object");
  const call = (host: "codex" | "claude" | "antigravity", meta: Json, name = list, args: Json = {}) =>
    projectIdentity(address.port, w.root, host, name, args, meta);
  return { w, google, identities, call };
}

test("Codex project identity follows active main calls including Code Mode, never a panel or child", async t => {
  const { w, identities, call } = await setup(t);
  const c = w.client("codex");
  c.ask("List files.");
  const key = "x-codex-turn-metadata";
  const claim = { thread_id: c.session, session_id: c.session, turn_id: c.turn, turn_trigger: "composer" };
  const meta = { plugin_id: PLUGIN_ID, threadId: c.session, itemId: "item", callId: "nested", [key]: claim };
  const lookup = (m: Json) => call("codex", m);
  assert.equal(await lookup(meta), null);
  c.add({ type: "custom_tool_call", name: "exec", namespace: "functions", id: meta.itemId, call_id: "outer" });
  assert.equal(await lookup(meta), null);
  identities.observe({ ...c.peer, turn: randomUUID() }, c.json);
  assert.equal(await lookup(meta), null);
  identities.observe(c.peer, c.json);
  identities.observe(c.peer, c.json);
  const result = await lookup(meta);
  assert(result && result.host === "codex" && result.session === c.session && result.turn === c.turn);
  assert.equal(result.project, w.project);
  assert.equal(result.call, "nested");
  assert.match(result.actor, /^[a-f0-9]{64}$/);
  for (const bad of [{ threadId: c.session }, { ...meta, plugin_id: "other" }, { ...meta, itemId: "unknown" },
      ...[{ turn_trigger: "side_chat" }, { parent_thread_id: c.session }, { subagent_kind: "thread_spawn" },
        { session_id: randomUUID() }, { turn_id: randomUUID() }, { agent_path: "/root/child" }]
        .map(extra => ({ ...meta, [key]: { ...claim, ...extra } }))]) {
    assert.equal(await lookup(bad), null);
  }
  assert.equal(await call("codex", meta, list, { session: c.session }), null);
  assert.equal(await call("codex", meta, "cam_project_read", { id: "draft", format: "original" }), null);
  c.add({ type: "custom_tool_call_output", call_id: "outer", output: "ok" });
  assert.equal(await lookup(meta), null);
  const args = { file: "proof.png", title: "Draft" };
  c.add({ type: "function_call", id: "direct", name: publish, call_id: "direct", arguments: JSON.stringify(args) });
  const direct = { ...meta, itemId: "direct", callId: "direct" };
  assert.equal(await lookup(direct), null);
  assert.equal(await call("codex", direct, publish, { file: "other.png" }), null);
  assert.equal((await call("codex", direct, publish, args))?.actor, result.actor);
  identities.observe({ ...c.peer, account: randomUUID() }, c.json);
  assert.equal(await call("codex", direct, publish, args), null);
  identities.observe(c.peer, c.json);
  assert.equal(await call("codex", direct, publish, args), null);
  c.finish();
  assert.equal(await call("codex", direct, publish, args), null);
});

test("Codex rejects a forked session header even if the active tool metadata looks like a main call", async t => {
  const { w, identities, call } = await setup(t);
  const c = w.client("codex");
  c.ask("List.");
  identities.observe(c.peer, c.json);
  c.add({ type: "function_call", id: "direct", name: list, call_id: "direct", arguments: "{}" });
  const meta = { plugin_id: PLUGIN_ID, threadId: c.session, itemId: "direct", callId: "direct",
    "x-codex-turn-metadata": { thread_id: c.session, session_id: c.session, turn_id: c.turn } };
  assert.ok(await call("codex", meta));
  const original = readFileSync(c.file, "utf8");
  for (const field of ["forked_from_id", "parent_thread_id", "forked_from_thread_id"]) {
    writeFileSync(c.file, original.replace('"source":"cli"', '"source":"cli","' + field + '":"' + randomUUID() + '"'));
    assert.equal(await call("codex", meta), null);
  }
});

test("Codex account conflicts survive cache eviction without disabling a separately verified next turn", async t => {
  const { w, identities, call } = await setup(t);
  const c = w.client("codex");
  const invoke = () => call("codex", { plugin_id: PLUGIN_ID, threadId: c.session, itemId: c.turn, callId: c.turn,
    "x-codex-turn-metadata": { thread_id: c.session, session_id: c.session, turn_id: c.turn } });
  const ask = () => {
    c.ask("List files.");
    c.add({ type: "function_call", id: c.turn, call_id: c.turn, name: list, arguments: "{}" });
  };
  ask();
  identities.observe({ ...c.peer, account: randomUUID() }, {});
  assert.equal(await invoke(), null);
  identities.observe(c.peer, {});
  assert.equal(await invoke(), null);
  for (let i = 0; i < 600; i++) identities.observe({ ...c.peer, session: randomUUID() }, {});
  identities.observe(c.peer, {});
  assert.equal(await invoke(), null);
  c.finish();
  ask();
  assert.equal(await invoke(), null);
  identities.observe(c.peer, {});
  assert.equal((await invoke())?.turn, c.turn);
  identities.observe({ ...c.peer, account: undefined }, {});
  identities.observe(c.peer, {});
  assert.equal(await invoke(), null);
});

test("Claude project calls consume one reviewed input, leave ask and deny intact and never grant permission", async t => {
  const { w, call, identities } = await setup(t);
  const c = w.client("claude");
  c.ask("Publish this draft.");
  const owner = process.env.CLAUDE_CODE_SESSION_ID;
  process.env.CLAUDE_CODE_SESSION_ID = c.session;
  t.after(() => {
    if (owner == null) delete process.env.CLAUDE_CODE_SESSION_ID;
    else process.env.CLAUDE_CODE_SESSION_ID = owner;
  });
  const { register } = await import(new URL("../../hooks/register.js?project=" + randomUUID(), import.meta.url).href);
  const handlers = new Map<string, Function>();
  register((name: string, ...args: any[]) => {
    handlers.set(args.length === 2 && args[0].tool || name, args.at(-1));
    return { catch() {} };
  });
  const env = new Map<string, string>();
  const host = {
    env: { get: (k: string) => env.get(k), set: (k: string, v: string) => env.set(k, v) },
    session: { id: () => c.session },
    command: { register() {} }, ui: { invalidate() {} }, state: { get: () => ({}), set() {} },
    clock: { after() {}, now: () => 0 },
    http: { fetch: (url: string, init: Json) => {
      const path = new URL(url).pathname;
      if (path === "/__cam/health") return { ok: true, text: JSON.stringify({
        service: "codex-attachment-manager", routingVersion: 1, routingPort: 17892 }) };
      if (path === "/__cam/routes") return { ok: true, text: JSON.stringify({
        id: "test", baseUrl: "http://127.0.0.1:17892/__cam/routes/test", handoffVersion: 1 }) };
      const input = JSON.parse(init.body);
      if (path === "/__cam/handoff") { identities.event(input); return { ok: true }; }
      assert.equal(path, "/__cam/claude/fetch");
      return { ok: identities.claude.handle(input).status === 200 };
    } },
  };
  const send = (name: string, e: Json, decision: Json = {}) => handlers.get(name)!(host,
    Object.freeze(e), async (same: Json) => { assert.equal(same, e); return decision; });
  await send("session.start", {});
  await send("classic.UserPromptSubmit", { session_id: c.session, prompt_id: c.turn });
  await send("turn.start", { turnId: "first" });
  const args = { file: "test.png", title: "Draft" };
  async function review(decision: Json = {}, extra: Json = {}) {
    const id = "toolu_" + randomUUID();
    const tool = prefix + publish;
    const result = await send(tool, { tool, tool_use_id: id, ...args, ...extra }, decision);
    const take = (input: Json = args) => call("claude", { "claudecode/toolUseId": id }, publish, input);
    return { result, take };
  }
  assert.equal(await (await review()).take(), null);
  identities.observe(c.peer, c.json);
  const allowed = await review();
  assert.deepEqual(allowed.result, {});
  const context = await allowed.take({ title: args.title, file: args.file });
  assert(context && context.host === "claude" && context.session === c.session && context.turn === c.turn);
  assert.equal(context.project, w.project);
  assert.match(context.actor, /^[a-f0-9]{64}$/);
  assert.equal(await allowed.take(), null);
  const ask = await review({ ask: "Confirm" });
  assert.deepEqual(ask.result, { ask: "Confirm" });
  assert.equal((await ask.take())?.actor, context.actor);
  const blocked = await review({ deny: "Blocked" });
  assert.deepEqual(blocked.result, { deny: "Blocked" });
  assert.equal(await blocked.take(), null);
  const changed = await review();
  assert.equal(await changed.take({ ...args, file: "other.png" }), null);
  assert.equal(await changed.take(), null);
  const redirected = await review();
  assert.equal(await redirected.take({ ...args, project: w.project }), null);
  assert.equal(await redirected.take(), null);
  assert.equal(await (await review({}, { agent_id: "assistant" })).take(), null);
  const late = await review();
  await send("turn.complete", { turnId: "first" });
  assert.equal(await late.take(), null);
});

test("Claude owner and organization are stable across sessions, foreign users and fork records fail closed", async t => {
  const { w, call, identities } = await setup(t);
  const prior = process.env.CLAUDE_CODE_SESSION_ID;
  const owner = process.env.CLAUDE_CODE_SESSION_ID = randomUUID();
  t.after(() => {
    if (prior == null) delete process.env.CLAUDE_CODE_SESSION_ID;
    else process.env.CLAUDE_CODE_SESSION_ID = prior;
  });
  const lookup = async (options: { org?: string; user?: string; fork?: boolean } = {}) => {
    const c = w.client("claude");
    c.ask("List.");
    const data = readFileSync(c.file, "utf8").replace("org-a", options.org ?? "org-a");
    writeFileSync(c.file, options.fork ? data.replace('"type":"user"', '"type":"user","forkedFrom":"source"') : data);
    const request = c.json;
    if (options.user) request.metadata.user_id = JSON.stringify({ session_id: c.session, account_uuid: options.user });
    const id = randomUUID();
    identities.event({ session: c.session, event: "prompt", promptId: c.turn });
    identities.observe(c.peer, request);
    assert.equal(identities.claude.handle({ op: "project", owner, session: c.session,
      call: id, prompt: c.turn, tool: list, args: {} }).status, 200);
    return call("claude", { "claudecode/toolUseId": id });
  };
  const first = await lookup();
  assert(first);
  assert.equal((await lookup())?.actor, first.actor);
  const other = await lookup({ org: "org-b" });
  assert(other && other.actor !== first.actor);
  assert.equal(await lookup({ user: randomUUID() }), null);
  assert.equal(await lookup({ fork: true }), null);
});

test("Claude waits for the exact submitted prompt and cannot carry a pending call across a session or turn change", async t => {
  let running = true;
  const { w, call, identities } = await setup(t, undefined, () => running);
  const prior = process.env.CLAUDE_CODE_SESSION_ID;
  const owner = process.env.CLAUDE_CODE_SESSION_ID = randomUUID();
  t.after(() => {
    if (prior == null) delete process.env.CLAUDE_CODE_SESSION_ID;
    else process.env.CLAUDE_CODE_SESSION_ID = prior;
  });
  const take = identities.claude.takeProject.bind(identities.claude);
  for (const drift of ["none", "switch", "next", "account", "reopen", "complete", "retire"]) {
    const c = w.client("claude");
    c.ask("First request.");
    c.finish();
    const previous = readFileSync(c.file);
    c.ask("Second request.");
    if (drift === "complete") c.finish();
    const current = readFileSync(c.file);
    writeFileSync(c.file, previous);
    const session = c.session, promptId = c.turn, id = randomUUID();
    identities.event({ session, event: "prompt", promptId });
    identities.observe(c.peer, c.json);
    const binding = { op: "project", owner, session, call: id, prompt: promptId, tool: list, args: {} };
    assert.equal(identities.claude.handle(binding).status, 200);
    // Synchronize with consumption, so this exercises a write after the
    // first native read even on a busy runner.
    const started = Promise.withResolvers<void>();
    identities.claude.takeProject = (...args) => { started.resolve(); return take(...args); };
    const lookup = () => call("claude", { "claudecode/toolUseId": id });
    const pending = lookup();
    await Promise.race([started.promise, pending.then(() => assert.fail("missing binding"))]);
    if (drift === "switch") identities.claude.handle({ op: "end", owner, session });
    if (drift === "retire") running = false;
    if (drift === "next") identities.event({ session, event: "prompt", promptId: randomUUID() });
    if (drift === "account") identities.observe(c.peer,
      { metadata: { user_id: JSON.stringify({ session_id: session, account_uuid: randomUUID() }) } });
    if (drift === "reopen") {
      identities.event({ session, event: "end", promptId });
      identities.event({ session, event: "prompt", promptId });
      identities.observe(c.peer, c.json);
    }
    writeFileSync(c.file, current);
    const result = await pending;
    if (drift === "none") assert.equal(result?.turn, promptId);
    else assert.equal(result, null, drift);
    assert.equal(await lookup(), null);
  }
});

test("App identity joins a verified login, a root conversation, one native project and the current user step", async t => {
  const { w, google, call, identities } = await setup(t);
  const a = agFixture(w);
  a.ask("List files.");
  const meta = { "antigravity.google/conversation_id": a.session, "antigravity.google/root_conversation_id": a.session };
  const lookup = () => call("antigravity", meta);
  assert.equal(await lookup(), null);
  google.bootstrap({ ...googleRoute, url: "/v1internal:loadCodeAssist" }, googleHeaders)!(200, profile());
  const observe = () => identities.observe(google.peer(googleRoute, googleHeaders, a.json), a.json);
  assert.equal(await lookup(), null);
  observe();
  const result = await lookup();
  assert(result && result.project === w.project && result.host === "antigravity");
  assert.match(result.actor, /^[a-f0-9]{64}$/);
  assert.equal(await call("antigravity", { ...meta, "antigravity.google/root_conversation_id": randomUUID() }), null);
  a.call("mcp_context-attachment-manager_" + list, {}, "ok");
  assert.equal(await lookup(), null);
  observe();
  assert.equal((await lookup())?.turn, result.turn);
  appendFileSync(a.file, JSON.stringify({ step_index: 3, type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE",
    tool_calls: [{ name: "mcp_context-attachment-manager_" + list, args: { toolSummary: "Check files" } }] }) + "\n");
  assert.equal((await lookup())?.actor, result.actor);
  assert.equal(await call("antigravity", meta, list, { query: "changed" }), null);
  const db = new DatabaseSync(join(a.home, "antigravity", "conversation_summaries.db"));
  try {
    db.prepare("INSERT INTO conversation_parents VALUES(?, ?)").run(a.session, randomUUID());
    assert.equal(await lookup(), null);
    db.exec("DELETE FROM conversation_parents");
  } finally { db.close(); }
  assert.ok(await lookup());
  google.peer(googleRoute, { authorization: "Bearer different-synthetic-profile" }, a.json);
  assert.equal(await lookup(), null);
  google.bootstrap({ ...googleRoute, url: "/v1internal:loadCodeAssist" }, googleHeaders)!(200, profile());
  assert.equal(await lookup(), null);
  observe();
  assert.ok(await lookup());
  const child = a.json;
  child.request.labels.root_cascade_id = randomUUID();
  identities.observe(google.peer(googleRoute, googleHeaders, child), child);
  assert.equal(await lookup(), null);
});

test("App can wait for a partial native line, but a newer observed request cancels the earlier lookup", async t => {
  const google = new class extends GoogleSession {
    onRead?: () => void;
    override get epoch() { this.onRead?.(); return super.epoch; }
  }();
  const { w, call, identities } = await setup(t, google);
  google.bootstrap({ ...googleRoute, url: "/v1internal:loadCodeAssist" }, googleHeaders)!(200, profile());
  for (const replaced of [false, true]) {
    const a = agFixture(w);
    a.ask("List files.");
    const observe = () => identities.observe(google.peer(googleRoute, googleHeaders, a.json), a.json);
    observe();
    const complete = readFileSync(a.file);
    writeFileSync(a.file, complete.subarray(0, -2));
    const scheduled = Promise.withResolvers<void>();
    // The engine verifies the epoch during its first native lookup.
    google.onRead = scheduled.resolve;
    const lookup = () => call("antigravity",
      { "antigravity.google/conversation_id": a.session, "antigravity.google/root_conversation_id": a.session });
    const pending = lookup();
    await Promise.race([scheduled.promise, pending.then(() => assert.fail("missing native lookup"))]);
    if (replaced) observe();
    writeFileSync(a.file, complete);
    assert.equal(!!(await pending), !replaced);
    assert.ok(await lookup());
  }
});

test("a different CAM root cannot elicit any host claims or arguments from the MCP", async t => {
  const w = workspace(t);
  const engine = new ProjectIdentities(w.homes, new GoogleSession(), join(w.root, "unrelated"));
  const received: number[] = [];
  const server = createServer((req, res) => {
    received.push(Number(req.headers["content-length"]));
    void engine.handle(req, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address === "object");
  assert.equal(await projectIdentity(address.port, w.root, "codex", publish,
    { file: "sensitive.wav" }, { threadId: randomUUID() }), null);
  assert.deepEqual(received, [0]);
});
