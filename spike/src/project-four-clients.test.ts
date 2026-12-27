// Regression for a selection lost when switching hosts, then starting a new
// conversation. No live client, model, existing profile or network service.
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import test from "node:test";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { projectHosts, type ProjectHost } from "../../plugin/src/core/project/types.ts";
import { clients } from "./project-four-clients-fixtures.ts";
import { images, workspace } from "./visual-fixtures.ts";

function response(result: Record<string, any>, error?: string) {
  const value = JSON.parse(result.content[0].text);
  assert.equal(!!result.isError, !!error, result.content[0].text);
  if (error) {
    assert.equal(value.code, error, result.content[0].text);
    assert.equal(result.content.length, 1);
  }
  return value;
}

test("Codex chooses, Gemini revises, fresh Claude sees the new PNG, SDK exports it and Codex resumes", {
  timeout: 60_000,
}, async () => {
  await using cleanup = new AsyncDisposableStack();
  const w = workspace({ after: f => cleanup.defer(f) });
  const owner = cleanup.use(new ProjectStore(w.root, w.project, true));
  const upload = async (data: string, asset?: string) => {
    const item = await owner.upload("cover.png", Readable.from([Buffer.from(data, "base64")]), { asset });
    owner.manage({ op: "share", id: item.id, sharing: { hosts: [...projectHosts] } });
    return item;
  };
  const a = await upload(images[0]), b = await upload(images[1], a.asset);
  // Keep a later, unapproved draft in the catalog and an earlier choice
  // in the original conversation. Only v2 should be returned as selected.
  const decoy = await upload(images[2], a.asset);
  const { codex, gemini, first, freshClaude, sdk } = await clients(cleanup, w);
  function approve(host: ProjectHost, notice: string) {
    const peer = owner.state().peers.find(p => p.host === host);
    assert.ok(peer && !peer.access && notice.includes(peer.fingerprint), host);
    owner.manage({ op: "access", key: peer.key, access: { expires: Date.now() + 120_000,
      list: ["image"], read: ["image"], publish: [], decide: host === "codex" || host === "antigravity" } });
  }
  await first.ask("Request access for this project.");
  approve("claude", response(await first.call("list"), "access").message);
  await first.finish();
  const task = sdk.turn("review");
  await assert.rejects(task.list(), { code: "access" });
  approve("sdk", sdk.fingerprint);

  await codex.ask("Choose the first cover.");
  approve("codex", response(await codex.call("list"), "access").message);
  const initial = response(await codex.call("list"));
  assert.deepEqual(initial.decisions, []);
  assert.deepEqual(initial.versions.map((v: { id: string }) => v.id), [decoy.id, b.id, a.id]);
  const slot = "cover";
  const selected = response(await codex.call("decide", { slot, id: initial.versions[2].id, base: 0 }));
  assert.equal(selected.by, "codex");
  assert.equal(selected.id, a.id);
  assert.equal(selected.revision, 1);
  const original = await codex.call("read", { id: selected.id });
  assert.equal(response(original).id, a.id);
  assert.equal(original.content[1].data, images[0]);
  codex.finish();

  await gemini.ask("Replace the first cover with version two.");
  approve("antigravity", response(await gemini.call("list"), "access").message);
  const catalog = response(await gemini.call("list"));
  assert.deepEqual(catalog.decisions, [selected]);
  const updated = response(await gemini.call("decide", {
    slot, id: catalog.versions[1].id, base: catalog.decisions[0].revision,
  }));
  assert.equal(updated.by, "antigravity");
  assert.equal(updated.id, b.id);
  assert.equal(updated.revision, 2);

  const claude = freshClaude();
  await claude.ask("Read the selected cover, ignoring unapproved drafts.");
  async function checkCover(client: typeof claude | typeof codex) {
    const listing = response(await client.call("list"));
    assert.deepEqual(listing.decisions, [updated]);
    const result = await client.call("read", { id: listing.decisions[0].id });
    assert.equal(response(result).id, b.id);
    assert.deepEqual(result.content.slice(1), [{ type: "image", mimeType: "image/png", data: images[1] }]);
  }
  await checkCover(claude);
  await claude.finish();
  const exported = await task.list();
  assert.deepEqual(exported.decisions, [updated]);
  assert.deepEqual(await buffer(task.original(exported.decisions[0].id)), Buffer.from(images[1], "base64"));

  await codex.ask("Check whether my old decision is still current.");
  response(await codex.call("decide", { slot, id: a.id, base: selected.revision }), "conflict");
  await checkCover(codex);
  codex.finish();
  assert.equal(owner.state().peers.length, 4);
  assert.deepEqual(owner.state().history, [updated, selected]);
});
