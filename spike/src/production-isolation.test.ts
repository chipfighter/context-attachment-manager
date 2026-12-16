// A newer, oversized design set must not make an older decision look unambiguous.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Handoff } from "../../plugin/src/handoff.ts";
import { png } from "./testkit.ts";
import { agFixture, googleHeaders, googleRoute, profile } from "./visual-antigravity-fixtures.ts";
import { images, inspect, workspace } from "./visual-fixtures.ts";

for (const mode of ["upload", "read_file"]) for (const size of [21, 50]) {
  test(`App → Codex: ${size} newer ${mode} PNGs block the older same-topic decision`, async t => {
    const w = workspace(t);
    t.mock.property(process, "env", {...process.env, CAM_DATA_DIR: w.root, CODEX_HOME: w.homes.codex});
    const first = agFixture(w), next = agFixture(w);
    const h = new Handoff(w.root, {...w.homes, antigravity: first.home});
    h.google.bootstrap({...googleRoute, url: "/v1internal:loadCodeAssist"}, googleHeaders)!(200, profile());
    async function observe(app: typeof first) {
      const json = app.json;
      const peer = h.google.peer(googleRoute, googleHeaders, json);
      assert.ok(peer);
      assert.equal(await h.prepare(peer, json), null);
    }
    async function lookup() {
      const c = w.client("codex");
      c.ask(inspect);
      return h.prepare(c.peer, c.json);
    }
    first.ask("这是极光审核页的三个设计稿。第二张最合适，就用这版。", images);
    await observe(first);
    first.finish();
    const prior = await lookup();
    assert.ok(prior && prior.brief.includes("第二张最合适"));
    assert.equal(prior.brief.match(/REF-[a-f0-9]{24}/g)?.length, 3);
    prior.delivered!();

    const title = `这是极光审核页的${size}个设计稿。第三张最合适，就用这版。`;
    const batch = Array.from({length: size}, (_, i) => png(8, 8, (x, y) => [x, y, i]).toString("base64"));
    if (mode === "upload") next.ask(title, batch);
    else {
      const paths = batch.map((data, i) => {
        const path = join(w.project, "new-" + i + ".png");
        writeFileSync(path, Buffer.from(data, "base64"));
        return path;
      });
      next.ask([title, ...paths].join("\n"));
      for (const [i, path] of paths.entries()) {
        await observe(next);
        next.call("read_file", {Path: path}, "Showing binary file of type image/png", batch[i]);
      }
    }
    await observe(next);
    next.finish();
    assert.equal(!!await lookup(), false, "fresh Codex task received a stale offer");
  });
}
