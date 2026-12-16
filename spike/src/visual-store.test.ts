// Cold start, identity reuse and opt-out without a live engine.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, mkdirSync, renameSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test, { type TestContext } from "node:test";
import { handoffStore, handoffEnabled, setHandoff, pruneHandoffs, lifetime } from "../../plugin/src/core/handoff/store.ts";

function setup(t: TestContext) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-visual-state-"));
  t.after(() => temp.remove());
  const root = join(temp.path, "data");
  const project = join(temp.path, "one", "storefront");
  const other = join(temp.path, "two", "storefront");
  for (const dir of [project, other]) mkdirSync(dir, { recursive: true });
  return { root, project, other, entries: () => readdirSync(join(root, "state", "handoff")).filter(f => f.endsWith(".json")) };
}

test("handoff store: persists only in one physical directory, never inherits a namesake or replacement", t => {
  const { root, project, other, entries } = setup(t);
  const a = handoffStore(root, project)!;
  a.save({ batches: [], actors: { codex: "1" }, profiles: "a" });
  const reopened = handoffStore(root, project)!;
  assert.equal(reopened.read()?.actors.codex, "1");
  assert.equal(handoffStore(root, other)!.read(), null);
  renameSync(project, join(project, "..", "moved"));
  mkdirSync(project);
  assert.equal(handoffStore(root, project)!.read(), null);
  assert.equal(entries().length, 1);
  assert.equal(entries()[0].includes("storefront"), false);
});

test("handoff store: a forged or swapped index cannot open an older grant", t => {
  const { root, project, other, entries } = setup(t);
  const a = handoffStore(root, project)!, b = handoffStore(root, other)!;
  a.save({ batches: [], actors: {}, profiles: "a" });
  const dir = join(root, "state", "handoff");
  const first = entries()[0];
  const raw = readFileSync(join(dir, first), "utf8");
  b.save({ batches: [], actors: {}, profiles: "a" });
  writeFileSync(join(dir, entries().find(f => f !== first)!), raw);
  assert.throws(() => b.read());
  writeFileSync(join(dir, first), raw.slice(0, -7));
  assert.throws(() => a.read());
});

test("handoff store: project and account-wide off immediately discard old permissions, even for a running writer", t => {
  const { root, project, other, entries } = setup(t);
  const a = handoffStore(root, project)!, b = handoffStore(root, other)!;
  const state = { batches: [], actors: {}, profiles: "a" };
  a.save(state);
  b.save(state);
  setHandoff(root, false, project);
  assert.equal(handoffStore(root, project), null);
  assert.throws(() => a.save(state));
  assert.equal(b.read()?.profiles, "a");
  setHandoff(root, true, project);
  assert.equal(handoffStore(root, project)!.read(), null);
  setHandoff(root, false);
  assert.equal(handoffEnabled(root), false);
  assert.equal(handoffStore(root, other), null);
  assert.equal(entries().length, 0);
  setHandoff(root, true);
  assert.equal(handoffEnabled(root), true);
  assert.equal(handoffStore(root, other)!.read(), null);
});

test("handoff store: background pruning only touches expired CAM registration files", t => {
  const { root, project, entries } = setup(t);
  const a = handoffStore(root, project)!;
  a.save({ batches: [], actors: {}, profiles: "a" });
  pruneHandoffs(root, Date.now());
  assert.equal(entries().length, 1);
  pruneHandoffs(root, Date.now() + lifetime + 5000);
  assert.equal(entries().length, 0);
  assert.equal(handoffStore(root, project)!.key.equals(a.key), true);
});
