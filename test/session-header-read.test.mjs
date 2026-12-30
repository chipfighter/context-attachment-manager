import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs, { appendFileSync, mkdirSync, mkdtempDisposableSync, renameSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-start-"));
after(() => tmp.remove());
Object.assign(process.env, { HOME: tmp.path, USERPROFILE: tmp.path, CAM_DATA_DIR: join(tmp.path, "data"),
  CODEX_HOME: join(tmp.path, "codex"), CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0" });
const { forkOrigin, spawnParent, threadStartedAt, sessionMetaOf, recentFolders } =
  await import("../plugin/src/adapters/codex/thread-index.ts");
const date = "2026-01-01T12:00:00Z", later = "2026-01-02T12:00:00Z";
const header = (id, fields = {}) => JSON.stringify({ type: "session_meta", timestamp: date,
  payload: { id, ...fields } }) + "\n";
const spawn = parent => ({ source: { subagent: { thread_spawn: { parent_thread_id: parent } } } });
function fixture(id = randomUUID()) {
  const dir = join(tmp.path, randomUUID(), "sessions");
  const [folder] = recentFolders(dir);
  mkdirSync(folder, { recursive: true });
  const path = thread => join(folder, "rollout-2026-01-01T12-00-00-" + thread + ".jsonl");
  return { dir, id, path, file: path(id) };
}

function countOpens(t, file) {
  const open = fs.openSync;
  let count = 0;
  fs.openSync = (path, flags, ...args) => {
    if (path === file && flags === "r") count++;
    return open(path, flags, ...args);
  };
  syncBuiltinESMExports();
  t.after(() => { fs.openSync = open; syncBuiltinESMExports(); });
  return () => count;
}

test("default selection lookups share a header, independent session reads do not", t => {
  const { dir, id, file } = fixture();
  const parent = randomUUID();
  writeFileSync(file, header(id, spawn(parent)));
  const opens = countOpens(t, file);
  assert.equal(forkOrigin(dir, id), null);
  assert.equal(spawnParent(dir, id), parent);
  assert.equal(threadStartedAt(dir, id), date);
  assert.equal(opens(), 1);
  assert.equal(sessionMetaOf(dir, id).id, id);
  assert.equal(opens(), 2);
});

test("fork ancestry, spawn and start time are independent across session roots", () => {
  const { dir, id, file, path } = fixture(), other = fixture(id);
  const parent = randomUUID(), sibling = randomUUID();
  writeFileSync(path(parent), header(parent));
  writeFileSync(file, header(id, { timestamp: later, forked_from_id: parent, ...spawn(sibling) }));
  writeFileSync(other.file, header(id, { timestamp: later, ...spawn(sibling) }));
  const local = forkOrigin(dir, id);
  assert.deepEqual(local, { parent, at: later });
  local.parent = sibling;
  assert.equal(forkOrigin(other.dir, id), null);
  assert.equal(threadStartedAt(other.dir, id), later);
  assert.equal(threadStartedAt(dir, id), date);
  assert.equal(spawnParent(dir, id), null);
  assert.equal(spawnParent(other.dir, id), sibling);
});

test("absence, partial, ambiguous or foreign headers cannot seed defaults", () => {
  const { dir, id, file } = fixture(), parent = randomUUID();
  assert.equal(threadStartedAt(dir, id), null);
  for (const row of ["", "{\n", header(id).trim(), header(parent), header(id).replace('"id":', '"id":"other","id":')]) {
    writeFileSync(file, row);
    assert.equal(threadStartedAt(dir, id), null);
  }
  writeFileSync(file, header(id, { forked_from_id: parent, timestamp: later }));
  assert.equal(threadStartedAt(dir, id), later);
  renameSync(file, file + ".old");
  writeFileSync(file, header(id));
  assert.equal(forkOrigin(dir, id), null);
  assert.equal(threadStartedAt(dir, id), date);
  writeFileSync(file, "{\n");
  assert.equal(threadStartedAt(dir, id), null);
});

test("large default metadata checks reuse the handle but revalidate on append and regrowth", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { dir, id, file } = fixture(), parent = randomUUID();
  writeFileSync(file, header(id));
  truncateSync(file, 4 * 1024 ** 2);
  const opens = countOpens(t, file);
  assert.equal(threadStartedAt(dir, id), date);
  appendFileSync(file, "\n");
  assert.equal(spawnParent(dir, id), null);
  writeFileSync(file, header(id, spawn(parent)));
  truncateSync(file, 4 * 1024 ** 2 + 2);
  assert.equal(spawnParent(dir, id), parent);
  assert.equal(opens(), 1);
  t.mock.timers.tick(15001);
  appendFileSync(file, "\n");
  assert.equal(spawnParent(dir, id), parent);
  assert.equal(opens(), 2);
  t.mock.timers.tick(15001);
});
