import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { handoffStore, lifetime, pruneHandoffs, seal, setHandoff, type Ledger } from "../../plugin/src/core/handoff/store.ts";

const pairs = ["claude", "antigravity"] as const;
function setup(t: TestContext) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-pair-store-"));
  t.after(() => temp.remove());
  const root = join(temp.path, "data"), project = join(temp.path, "project"), other = join(temp.path, "other");
  mkdirSync(project);
  mkdirSync(other);
  return { root, project, other, file: (id: string) => join(root, "state", "handoff", id + ".json") };
}

function ledger(host: "codex" | typeof pairs[number]): Ledger {
  const origin = { host, session: "a", turn: "1", proof: "signed" };
  const seen = { [host + ":a"]: { revision: 0, turn: "1" } };
  return { profiles: "profile", actors: { [host]: "actor" }, batches: [{ origin, changes: [], seen, at: Date.now() }] };
}

test("legacy Claude v1 remains readable and the same project has a separate Antigravity index", t => {
  const { root, project, file } = setup(t);
  const { key } = handoffStore(root, project)!;
  const dir = realpathSync.native(project), info = statSync(dir, { bigint: true });
  const id = seal(key, "project", dir, String(info.dev), String(info.ino), String(info.birthtimeNs));
  // A Codex-only body could belong to either pair. The signature must bind the pair.
  const body = ledger("codex");
  writeFileSync(file(id), JSON.stringify({ version: 1, body, signature: seal(key, "index-v1", id, body) }));
  assert.deepEqual(handoffStore(root, project, "claude")!.read(), body);
  const ag = handoffStore(root, project, "antigravity")!;
  assert.equal(ag.read(), null);
  assert.notEqual(ag.id, id);
  const next = ledger("antigravity");
  ag.save(next);
  assert.deepEqual(handoffStore(root, project, "antigravity")!.read(), next);
  assert.deepEqual(handoffStore(root, project)!.read(), body);
  writeFileSync(file(ag.id), readFileSync(file(id)));
  assert.throws(() => ag.read());
});

test("a missing witness proof or participant revision cannot establish a link", t => {
  const { root, project } = setup(t);
  const store = handoffStore(root, project, "antigravity")!;
  const missing = ledger("codex");
  missing.batches[0].origin.proof = "";
  assert.throws(() => store.save(missing));
  const invalid = ledger("codex");
  invalid.batches[0].seen["codex:a"].revision = -1;
  assert.throws(() => store.save(invalid));
});

for (const pair of pairs) {
  test(pair + " refuses foreign actors, witnesses and seen entries even in a signed index", t => {
    const { root, project, file } = setup(t);
    const store = handoffStore(root, project, pair)!;
    const foreign = pair === "claude" ? "antigravity" : "claude";
    for (const field of ["actors", "origin", "changes", "seen"]) {
      const body = ledger(pair), batch = body.batches[0];
      if (field === "actors") body.actors[foreign] = "actor";
      if (field === "origin") batch.origin.host = foreign;
      if (field === "changes") batch.changes.push({ ...batch.origin, host: foreign });
      if (field === "seen") batch.seen[foreign + ":a"] = { revision: 0, turn: "1" };
      assert.throws(() => store.save(body), field);
      const signature = seal(store.key, "index-v1", store.id, body);
      writeFileSync(file(store.id), JSON.stringify({ version: 1, body, signature }));
      assert.throws(() => store.read(), field);
    }
  });
}

test("project and global switches clear both pairs and block existing writers", t => {
  const { root, project, other } = setup(t);
  const stores = pairs.map(pair => handoffStore(root, project, pair)!);
  for (const pair of pairs) {
    handoffStore(root, project, pair)!.save(ledger(pair));
    handoffStore(root, other, pair)!.save(ledger(pair));
  }
  setHandoff(root, false, project);
  for (const [i, pair] of pairs.entries()) {
    assert.equal(handoffStore(root, project, pair), null);
    assert.throws(() => stores[i].save(ledger(pair)));
    assert.ok(handoffStore(root, other, pair)!.read());
  }
  setHandoff(root, true, project);
  for (const pair of pairs) assert.equal(handoffStore(root, project, pair)!.read(), null);
  setHandoff(root, false);
  for (const pair of pairs) assert.equal(handoffStore(root, other, pair), null);
  setHandoff(root, true);
  for (const pair of pairs) assert.equal(handoffStore(root, other, pair)!.read(), null);
});

test("pruning expires each pair independently", t => {
  const { root, project, file } = setup(t);
  const ag = handoffStore(root, project, "antigravity")!, claude = handoffStore(root, project)!;
  claude.save(ledger("claude"));
  ag.save(ledger("antigravity"));
  const old = new Date(Date.now() - lifetime - 5000);
  utimesSync(file(ag.id), old, old);
  pruneHandoffs(root);
  assert.equal(ag.read(), null);
  assert.ok(claude.read());
});
