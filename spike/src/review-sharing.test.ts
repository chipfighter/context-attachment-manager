// Use native synthetic conversations for review turns. Project access is
// granted to the identities enrolled by the desktop MCPs and the SDK bridge.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import test from "node:test";
import { applyAgHandoff } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";
import { applyHandoff, type Offer } from "../../plugin/src/adapters/protocols/handoff.ts";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import type { ProjectHost } from "../../plugin/src/core/project/types.ts";
import type { Display } from "../../plugin/src/core/review/brief.ts";
import { Handoff } from "../../plugin/src/handoff.ts";
import { handoffPeer } from "../../plugin/src/handoff-scope.ts";
import { clients } from "./project-four-clients-fixtures.ts";
import { agFixture, googleHeaders, googleRoute, profile } from "./visual-antigravity-fixtures.ts";
import { images, workspace, type Client } from "./visual-fixtures.ts";

const pick = "登录页选第二张，标题缩小，按钮改蓝。";
const question = "登录页上次定了哪版？";

function setup(cleanup: AsyncDisposableStack) {
  const w = workspace({ after: f => cleanup.defer(f) });
  for (const [key, value] of Object.entries({ CAM_DATA_DIR: w.root, CODEX_HOME: w.homes.codex })) {
    const old = process.env[key];
    process.env[key] = value;
    cleanup.defer(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const app = agFixture(w);
  const engine = new Handoff(w.root, { ...w.homes, antigravity: app.home });
  engine.google.bootstrap({ ...googleRoute, url: "/v1internal:loadCodeAssist" }, googleHeaders)!(200, profile());
  function ask(c: Client, prompt: string, files: string[] = []) {
    c.ask(prompt, files);
    if (c.host === "claude") assert.ok(engine.event({ event: "prompt", session: c.session, promptId: c.turn }));
    const peer = c.host === "codex" ? handoffPeer({ host: "chatgpt.com", url: "/backend-api/codex/responses" }, {
      authorization: "Bearer synthetic", "chatgpt-account-id": w.account.codex,
      "x-codex-turn-metadata": JSON.stringify({ thread_id: c.session, turn_id: c.turn }),
    }) : handoffPeer({ host: "api.anthropic.com", platform: "claude", url: "/v1/messages" }, {
      authorization: "Bearer sk-ant-oat01-synthetic", "x-claude-code-session-id": c.session,
    });
    assert.ok(peer);
    return engine.prepare(peer, c.json);
  }
  function finish(c: Client) {
    c.finish();
    if (c.host === "claude") assert.ok(engine.event({ event: "end", session: c.session, promptId: c.turn }));
  }
  function askApp() {
    const json = app.json;
    const peer = engine.google.peer(googleRoute, googleHeaders, json);
    assert.ok(peer);
    return engine.prepare(peer, json);
  }
  return { w, app, ask, finish, askApp };
}

function deliver(c: Client | ReturnType<typeof agFixture>, offer: Offer | null): Display {
  assert.ok(offer && offer.valid?.());
  const sent = "contents" in c ? applyAgHandoff(c.json.request.contents, offer)
    : applyHandoff(c.host, c.host === "codex" ? c.json.input : c.json.messages, offer);
  assert.ok(sent);
  assert.equal(sent.images, 0);
  const last = sent.list.at(-1)!;
  assert.equal((last.parts ?? last.content).at(-1).text, offer.brief);
  offer.delivered!();
  return JSON.parse(offer.brief.split("\n").at(-1)!);
}

test("a local choice is recallable without creating a project or disclosing feedback to another host", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { w, app, ask, finish, askApp } = setup(cleanup);
  const source = w.client("codex");
  assert.equal(await ask(source, pick, images), null);
  finish(source);
  const same = w.client("codex");
  const local = deliver(same, await ask(same, question));
  assert.equal(local.selected, 2);
  assert.equal(local.saved, undefined);
  assert.deepEqual(local.feedback.map(item => item.text), ["标题缩小", "按钮改蓝"]);
  assert.equal(await ask(w.client("claude"), question), null);
  app.ask(question);
  assert.equal(await askApp(), null);
  assert.equal(existsSync(join(w.root, "state", "projects", "v1")), false);
  const admin = cleanup.use(new ProjectStore(w.root, w.project, true));
  assert.equal(await ask(w.client("claude"), question), null);
  assert.deepEqual(admin.state().peers, []);
  assert.deepEqual(admin.state().versions, []);
});

test("Codex shares one PNG, Claude confirms feedback, Gemini observes and the SDK edits and withdraws", {
  timeout: 60_000,
}, async () => {
  await using cleanup = new AsyncDisposableStack();
  const { w, app, ask, finish, askApp } = setup(cleanup);
  const admin = cleanup.use(new ProjectStore(w.root, w.project, true));
  const { codex, first, gemini, sdk } = await clients(cleanup, w);
  for (const peer of [codex, first, gemini]) {
    await peer.ask("Request access for this project.");
    const result = await peer.call("list");
    assert.equal(JSON.parse(result.content[0].text).code, "access");
  }
  await assert.rejects(sdk.turn("enroll").list(), { code: "access" });
  function approve(host: ProjectHost, review: boolean) {
    const peer = admin.state().peers.find(p => p.host === host)!;
    admin.manage({ op: "access", key: peer.key, access: { expires: Date.now() + 120_000,
      list: ["image"], read: ["image"], publish: host === "codex" ? ["image"] : [],
      decide: host !== "antigravity", review } });
  }
  approve("codex", false);
  approve("claude", false);
  approve("sdk", false);
  approve("antigravity", true);
  // Enabling reviews after the fact must not turn a status edit into
  // permission to publish an earlier upload.
  const privateDraft = w.client("codex");
  await ask(privateDraft, "首页选第一张，标题缩小。", images);
  finish(privateDraft);
  assert.deepEqual(admin.state().versions, []);
  approve("codex", true);
  await ask(privateDraft, "第一条改好了。");
  finish(privateDraft);
  assert.deepEqual(admin.state().versions, []);
  const author = w.client("codex");
  assert.equal(await ask(author, pick, images), null);
  finish(author);
  const [chosen] = admin.state().reviews!;
  assert.equal(chosen.by, "codex");
  assert.equal(chosen.version, 2);
  assert.equal(chosen.subject, "登录页");
  assert.deepEqual(chosen.items, [
    { number: 1, text: "标题缩小", status: "open" },
    { number: 2, text: "按钮改蓝", status: "open" },
  ]);
  assert.deepEqual(admin.state().versions.map(v => v.id), [chosen.id]);
  assert.equal(await ask(w.client("claude"), question), null);
  assert.deepEqual((await sdk.turn("hidden").list()).versions, []);
  await assert.rejects(buffer(sdk.turn("hidden").original(chosen.id)), { code: "access" });
  approve("claude", true);
  approve("sdk", true);

  // A prepared offer can be dropped by the transport before delivery.
  const skipped = w.client("claude");
  const unsent = await ask(skipped, question);
  assert.ok(unsent?.valid?.());
  finish(skipped);
  await ask(skipped, "第二条改好了。");
  finish(skipped);
  assert.deepEqual(admin.state().reviews, [chosen]);

  const revoked = w.client("claude");
  const queued = await ask(revoked, question);
  assert.ok(queued && queued.valid?.());
  approve("claude", false);
  assert.equal(queued.valid!(), false);
  finish(revoked);
  approve("claude", true);

  const reader = w.client("claude");
  const shared = deliver(reader, await ask(reader, question));
  assert.equal(shared.saved, chosen.id);
  assert.equal(shared.selected, 2);
  assert.deepEqual(shared.images, []);
  assert.deepEqual(shared.feedback, chosen.items.map(item => ({ ...item, version: 2 })));
  finish(reader);
  await ask(reader, "第一条改好了。");
  finish(reader);
  const confirmed = await sdk.turn("resume").review({ user: question });
  assert.ok(confirmed);
  assert.equal(confirmed.by, "claude");
  assert.equal(confirmed.revision, 2);
  assert.deepEqual(confirmed.items.map(item => item.status), ["done", "open"]);
  assert.deepEqual(await buffer(sdk.turn("inspect").original(confirmed.id)), Buffer.from(images[1], "base64"));
  app.ask(question);
  const pending = await askApp();
  const seen = deliver(app, pending);
  assert.equal(seen.saved, confirmed.id);
  assert.deepEqual(seen.feedback.map(item => item.status), ["done", "open"]);
  const updated = await sdk.turn("edit").review({ user: "第二条不用改了。" });
  assert.equal(updated?.by, "sdk");
  assert.deepEqual(updated.items.map(item => item.status), ["done", "dropped"]);
  assert.equal(pending!.valid!(), false);
  assert.equal(await askApp(), null);
  // The original author still has an older local copy.
  const resumed = deliver(author, await ask(author, question));
  assert.deepEqual(resumed.feedback.map(item => item.status), ["done", "dropped"]);
  finish(author);
  const fresh = w.client("claude");
  const last = await ask(fresh, question);
  assert.deepEqual(deliver(fresh, last).feedback.map(item => item.status), ["done", "dropped"]);
  assert.equal(await sdk.turn("clear").review({ user: "撤销上次的选择" }), null);
  assert.equal(last!.valid!(), false);
  assert.equal(await ask(w.client("claude"), question), null);
  await assert.rejects(buffer(sdk.turn("withdrawn").original(chosen.id)), { code: "access" });
});
