// Synthetic App traffic and a temporary App database. The ordinary Gemini
// rewriter, the first-party request check and the visual grant are separate.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { agNative } from "../../plugin/src/adapters/antigravity/handoff-native.ts";
import { rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { agFetchName } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";
import type { Offer } from "../../plugin/src/adapters/protocols/handoff.ts";
import { nativeReadBudget } from "../../plugin/src/core/handoff/native.ts";
import { Handoff } from "../../plugin/src/handoff.ts";
import { callPlatformTool, platformToolsFor } from "../../plugin/src/mcp-core.ts";
import { agFixture, cloud, googleHeaders, googleRoute, profile } from "./visual-antigravity-fixtures.ts";
import { choose, images, inspect, notes, workspace } from "./visual-fixtures.ts";

type Json = Record<string, any>;
const bootstrap = { ...googleRoute, url: "/v1internal:loadCodeAssist" };
const read = { name: "read_file" };
const audio = { mimeType: "audio/mpeg", data: "AQIDBA==" };

function setup(t: TestContext) {
  const w = workspace(t), app = agFixture(w);
  const engine = () => new Handoff(w.root, { ...w.homes, antigravity: app.home });
  const h = engine();
  h.google.bootstrap(bootstrap, googleHeaders)!(200, profile());
  const native = () => agNative(app.session, app.home, nativeReadBudget());
  const peer = (body = app.json) => h.google.peer(googleRoute, googleHeaders, body);
  const rewrite = (body: Json, offer?: Offer | null) =>
    rewritePlatformRequest("antigravity", googleRoute.url.split("?")[0], Buffer.from(JSON.stringify(body)),
      undefined, null, w.root, "en", undefined, false, offer);
  async function seedVisualChoice() {
    const c = w.client("codex");
    c.ask(choose, images);
    await h.prepare(c.peer, c.json);
    c.finish(notes);
  }
  return { w, app, h, engine, native, peer, rewrite, seedVisualChoice };
}

function priorRead(app: ReturnType<typeof agFixture>) {
  app.ask("Review the soundtrack.");
  app.call(read.name, { Path: join(app.project, "track.mp3") }, "Showing binary file of type audio/mpeg");
  app.contents[2].parts[0].functionResponse.parts = [{ inlineData: audio }];
  app.finish();
}

test("A1: native media replay is independent of the App visual tool, account and request identity", t => {
  const { app, peer, rewrite, native } = setup(t);
  priorRead(app);
  app.ask(inspect);
  const image = app.json.request.tools[0].functionDeclarations[0];
  for (const [tools, visual, omitted] of [
    [[], false, 0], [[read], false, 1], [[image], true, 0], [[image, read], true, 1],
  ] as const) {
    const body = app.json;
    body.request.tools = [{ functionDeclarations: tools }];
    const out = rewrite(body);
    assert.equal(!!peer(body), visual);
    assert.equal(!!out.session, visual);
    assert.equal(out.report.omittedMedia ?? 0, omitted);
    assert.equal(out.report.handoff, undefined);
    assert.deepEqual(JSON.parse(out.body.toString()).request.contents[2].parts[0].functionResponse.parts,
      omitted ? [] : [{ inlineData: audio }]);
  }
  const restricted = app.json;
  restricted.request.tools[0].functionDeclarations.push(read);
  restricted.request.toolConfig = { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [read.name] } };
  assert.equal(peer(restricted), null);
  assert.equal(rewrite(restricted).report.omittedMedia, 1);
  for (const choice of [{ mode: 3 }, { allowedFunctionNames: "cam_view_image" }, { allowed_function_names: [read.name] }]) {
    restricted.request.toolConfig = { functionCallingConfig: choice };
    assert.equal(peer(restricted), null);
    assert.equal(rewrite(restricted).session, null);
  }
  const anonymous = app.json;
  anonymous.request.tools[0].functionDeclarations.push(read);
  delete anonymous.request.labels;
  delete anonymous.requestId;
  delete anonymous.project;
  assert.equal(peer(anonymous), null);
  assert.equal(rewrite(anonymous).report.omittedMedia, 1);
  anonymous.request.toolConfig = { functionCallingConfig: { mode: "NONE" } };
  assert.equal(rewrite(anonymous).report.omittedMedia, undefined);
  assert.deepEqual(native()!.turns[0].uploads, []);
});

test("A1: a shared first prompt and internally consistent request labels cannot prove the current native step", async t => {
  const { w, h, app, native, peer, rewrite, seedVisualChoice } = setup(t);
  await seedVisualChoice();
  app.ask(inspect);
  const other = agFixture(w);
  other.ask(inspect);
  assert.notEqual(other.session, app.session);
  assert.ok(rewrite(app.json).session);
  assert.equal(rewrite(app.json).session, rewrite(other.json).session);
  const wrong = app.json;
  wrong.request.labels.last_step_index = "1";
  assert.equal(peer(wrong), null);
  wrong.requestId = wrong.requestId.replace(/\/1$/, "/2");
  assert.equal(peer(wrong)?.step, 1);
  assert.equal(native()?.step, 0);
  assert.equal(await h.prepare(peer(wrong)!, wrong), null);
  assert.equal(await h.prepare(peer()!, app.json), null); // Same turn cannot retry a missed grant.
  assert.ok((await h.prepare(peer(other.json)!, other.json))?.valid?.());
});

test("A1: child labels, a native parent, a missing session or a moved project cannot inherit a visual grant", async t => {
  for (const change of ["parent", "missing", "moved"]) {
    const { app, h, peer, native, seedVisualChoice } = setup(t);
    await seedVisualChoice();
    app.ask(inspect);
    const child = app.json;
    child.request.labels.root_cascade_id = randomUUID();
    assert.equal(peer(child), null);
    const offer = await h.prepare(peer()!, app.json);
    assert.ok(offer && offer.valid && offer.valid());
    if (change === "moved") renameSync(app.project, app.project + "-moved");
    else {
      const db = new DatabaseSync(join(app.home, "antigravity", "conversation_summaries.db"));
      try {
        if (change === "parent") db.prepare("INSERT INTO conversation_parents VALUES(?,?)").run(app.session, randomUUID());
        else db.prepare("DELETE FROM conversation_summaries WHERE conversation_id=?").run(app.session);
      } finally { db.close(); }
    }
    assert.ok(peer(), change);
    assert.equal(native(), null, change);
    assert.equal(offer.valid(), false, change);
  }
});

test("A1: a fresh profile binds the consumer project, while a bearer change revokes the running grant", async t => {
  const { h, app, engine, peer, seedVisualChoice } = setup(t);
  await seedVisualChoice();
  app.ask(inspect);
  const current = peer()!;
  const offer = await h.prepare(current, app.json);
  assert.ok(offer && offer.valid && offer.valid());
  const changed = { authorization: "Bearer synthetic-refresh" };
  assert.equal(h.google.peer(googleRoute, changed, app.json), null);
  assert.equal(h.google.account, undefined);
  assert.equal(offer.valid(), false);
  const restarted = engine();
  const google = restarted.google;
  assert.equal(google.peer(googleRoute, changed, app.json), null);
  google.bootstrap(bootstrap, changed)!(200, profile(cloud));
  // No independent Google user identifier is available in this fixture.
  assert.equal(google.peer(googleRoute, changed, app.json)?.account, current.account);
  const foreign = { ...app.json, project: "another-profile" };
  google.bootstrap(bootstrap, changed)!(200, profile(foreign.project));
  const next = google.peer(googleRoute, changed, foreign)!;
  assert.notEqual(next.account, current.account);
  assert.equal(await restarted.prepare(next, foreign), null);
});

test("A1: a PNG receipt coexists with an old MP3 read and cannot restore a grant after restart", async t => {
  const { app, h, engine, w, peer, seedVisualChoice, rewrite } = setup(t);
  await seedVisualChoice();
  priorRead(app);
  app.ask(inspect);
  for (const mimeType of ["audio/mpeg", "video/mp4"]) {
    const mixed = app.json;
    mixed.request.contents.at(-1).parts.push({ inlineData: { mimeType, data: "AQIDBA==" } });
    assert.equal(peer(mixed), null);
  }
  const offer = await h.prepare(peer()!, app.json);
  assert.ok(offer && offer.valid && offer.valid());
  const ids = offer.brief.match(/REF-[0-9a-f]{24}/g)!.slice(0, 1);
  assert.deepEqual(platformToolsFor("en").map((tool: Json) => tool.name), ["cam_view_image"]);
  const call = (name: string, root = app.session) => callPlatformTool("antigravity", name, { ids }, w.root,
    { "antigravity.google/conversation_id": app.session, "antigravity.google/root_conversation_id": root });
  assert.equal(call("cam_view_image", randomUUID()).isError, true);
  for (const name of ["read_file", "cam_listen", "cam_view_clip"]) assert.equal(call(name).isError, true);
  const receipt = call("cam_view_image");
  assert.equal(receipt.isError, false);
  app.call(agFetchName, { ids }, receipt.content[0].text);
  const body = app.json;
  body.request.tools[0].functionDeclarations.push(read);
  const replay = await h.prepare(peer(body)!, body);
  const sent = rewrite(body, replay);
  assert.deepEqual(sent.report.handoff, { images: 1 });
  assert.equal(sent.report.omittedMedia, 1);
  const contents = JSON.parse(sent.body.toString()).request.contents;
  assert.deepEqual(contents[2].parts[0].functionResponse.parts, []);
  assert.deepEqual(contents.at(-1).parts[0].functionResponse.parts,
    [{ inlineData: { mimeType: "image/png", data: images[0] } }]);
  const restarted = engine();
  restarted.google.bootstrap(bootstrap, googleHeaders)!(200, profile());
  const same = restarted.google.peer(googleRoute, googleHeaders, body)!;
  const stale = await restarted.prepare(same, body);
  assert.equal(stale, null);
  const ordinary = rewrite(body, stale);
  assert.equal(ordinary.report.handoff, undefined);
  assert.equal(ordinary.report.omittedMedia, 1);
});

test("A1: malformed declarations and duplicate request keys cannot open a visual grant", t => {
  const { h, app, peer } = setup(t);
  app.ask(inspect);
  const config = app.json;
  config.request.toolConfig = { functionCallingConfig: { allowed_function_names: [agFetchName] } };
  assert.equal(peer(config), null);
  const tool = app.json;
  const declaration = tool.request.tools[0].functionDeclarations[0];
  declaration.description = [declaration.description];
  assert.equal(peer(tool), null);
  const hidden = app.json;
  hidden.request.contents.push({ role: "model", parts: [{ function_call: { name: "read_file" } }] });
  assert.equal(peer(hidden), null);
  const body = app.json;
  const text = JSON.stringify(body);
  const duplicate = text.replace('"requestId":', '"requestId":"different","requestId":');
  assert.deepEqual(JSON.parse(duplicate), body);
  assert.equal(h.google.peer(googleRoute, googleHeaders, body, duplicate), null);
  assert.ok(h.google.peer(googleRoute, googleHeaders, body, text));
  assert.equal(h.google.peer(googleRoute, { authorization: "Bearer synthetic-refresh" }, body, duplicate), null);
  assert.equal(h.google.account, undefined);
});
