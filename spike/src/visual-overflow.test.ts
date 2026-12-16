import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { agNative, readAgBatch } from "../../plugin/src/adapters/antigravity/handoff-native.ts";
import { nativeReadBudget } from "../../plugin/src/core/handoff/native.ts";
import { Handoff } from "../../plugin/src/handoff.ts";
import { agFixture, googleHeaders, googleRoute, profile } from "./visual-antigravity-fixtures.ts";
import { images, inspect, question, workspace } from "./visual-fixtures.ts";

for (const mode of ["media", "read_file"]) {
  test(`An oversized App ${mode} set revokes only the matching grant and cannot supply even one image`, async t => {
    const w = workspace(t), first = agFixture(w), other = agFixture(w), large = agFixture(w);
    const homes = {...w.homes, antigravity: first.home};
    function start() {
      const h = new Handoff(w.root, homes);
      h.google.bootstrap({...googleRoute, url: "/v1internal:loadCodeAssist"}, googleHeaders)!(200, profile());
      return h;
    }
    const h = start();
    async function observe(app: typeof first, finish = true) {
      const json = app.json;
      const peer = h.google.peer(googleRoute, googleHeaders, json);
      assert.ok(peer);
      assert.equal(await h.prepare(peer, json), null);
      if (finish) app.finish();
    }
    function ask(engine: Handoff, prompt: string) {
      const client = w.client("codex");
      client.ask(prompt);
      return engine.prepare(client.peer, client.json);
    }
    first.ask("这是极光审核页的三个设计稿。第二张最合适，就用这版。", images);
    other.ask("这是极光登录页的三个设计稿。第一张最合适，就用这版。", images);
    await observe(first);
    await observe(other);
    const review = await ask(h, inspect), login = await ask(h, inspect.replace("审核页","登录页"));
    assert.ok(review && login && review.valid?.() && login.valid?.());

    const prompt = "这是极光审核页的21个设计稿。第三张最合适，就用这版。";
    const batch = Array.from({length: 21}, (_, i) => images[i % images.length]);
    if (mode === "media") large.ask(prompt, batch);
    else {
      // The named paths deliberately do not exist. Only the App logs are evidence.
      const paths = batch.map((_, i) => join(w.project, i + ".png"));
      large.ask([prompt, ...paths].join("\n"));
      for (const [i, path] of paths.entries())
        large.call("read_file", {Path: path}, "Showing binary file of type image/png", batch[i]);
    }
    await observe(large, false);
    assert.equal(review.valid!(), false);
    assert.equal(login.valid!(), true);
    large.finish();
    assert.equal(login.valid!(), true);
    const restart = start();
    assert.equal(await ask(restart, question), null);
    assert.ok((await ask(restart, question.replace("审核页","登录页")))?.brief.includes("第一张最合适"));
    const budget = nativeReadBudget(statSync(large.file).size);
    const turn = agNative(large.session, large.home, budget)?.turns[0];
    assert.ok(turn?.uploads.length);
    assert.equal(budget.exceeded, false);
    assert.equal(readAgBatch([turn.uploads[0]]), null);
    assert.equal(turn.uploads[0].data(), null);
  });
}

test("An oversized set cannot displace another identity or project, or use a mismatched native count", async t => {
  const w = workspace(t), first = agFixture(w);
  const h = new Handoff(w.root, {...w.homes, antigravity: first.home});
  async function observe(app: typeof first, project = app.json.project, mismatch = false) {
    h.google.bootstrap({...googleRoute, url: "/v1internal:loadCodeAssist"}, googleHeaders)!(200, profile(project));
    const json: typeof app.json = {...app.json, project};
    if (mismatch) json.request.contents[0].parts.pop();
    const peer = h.google.peer(googleRoute, googleHeaders, json);
    assert.ok(peer);
    assert.equal(await h.prepare(peer, json), null);
    app.finish();
  }
  first.ask("这是极光审核页的三个设计稿。第二张最合适，就用这版。", images);
  await observe(first);
  for (const kind of ["identity", "project", "count"]) {
    const next = agFixture(w, kind === "project" ? w.homes.codex : w.project);
    next.ask("这是极光审核页的22个设计稿。第三张最合适，就用这版。", Array(22).fill(images[0]));
    await observe(next, kind === "identity" ? "another-profile" : undefined, kind === "count");
    h.google.bootstrap({...googleRoute, url: "/v1internal:loadCodeAssist"}, googleHeaders)!(200, profile());
    const c = w.client("codex");
    c.ask(question);
    assert.ok((await h.prepare(c.peer, c.json))?.brief.includes("第二张最合适"), kind);
  }
});
