// Only disposable databases and synthetic PCM. Faults are injected at SQLite
// boundaries in the test process or a private child, with no production hooks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { openMedia } from "../../plugin/src/core/media/database.ts";
import { MediaStore } from "../../plugin/src/core/media/store.ts";
import type { AudioCall, MediaProject } from "../../plugin/src/core/media/types.ts";

const skip = !["win32", "linux"].includes(process.platform);
const file = "take.wav";
function wav(value: number, size: number) {
  const data = Buffer.alloc(44 + size, value);
  Buffer.from("524946460000000057415645666d74201000000001000100401f0000803e0000020010006461746100000000", "hex").copy(data);
  data.writeUInt32LE(data.length - 8, 4);
  data.writeUInt32LE(size, 40);
  return data;
}

function fixture(t: TestContext) {
  const tmp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-crash-"));
  t.after(() => tmp.remove());
  const root = join(tmp.path, "cam");
  const p: MediaProject = { host: "codex", actor: "actor", project: join(tmp.path, "project") };
  mkdirSync(p.project);
  const original = wav(1, 128), path = join(p.project, file);
  writeFileSync(path, original);
  const store = new MediaStore(root);
  try {
    const first: AudioCall = { ...p, epoch: store.grant(p), thread: "main", turn: "one", window: "branch",
      cutoff: 1, item: "item1", call: "call1", engine: "test", route: "local", model: "offline" };
    const second = { ...first, cutoff: 2, item: "item2", call: "call2" };
    const saved = store.prepare(first, [{ file }]);
    const replacement = wav(2, 256 * 1024);
    writeFileSync(path, replacement);
    return { root, first, second, original, replacement, saved };
  } finally { store.close(); }
}

// The child gets only this test's synthetic scope. Bind before spawning so
// that a failed test can never fall back to a default storage location.
function child(root: string, call: AudioCall, code: string) {
  const url = new URL("../../plugin/src/core/media/store.ts", import.meta.url);
  const script = `
    import { DatabaseSync } from "node:sqlite";
    import { writeSync } from "node:fs";
    import { MediaStore } from ${JSON.stringify(url.href)};
    const store = new MediaStore(process.argv[1]);
    const call = JSON.parse(process.argv[2]);
    ${code}
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, root, JSON.stringify(call)],
    { windowsHide: true, timeout: 30000, encoding: "utf8" });
  assert.ifError(result.error);
  return result;
}

function interrupt(root: string, call: AudioCall, action: "prepare" | "clear") {
  const killed = child(root, call, `
    const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      if (sql === "BEGIN IMMEDIATE") exec.call(this, "PRAGMA cache_size=4; PRAGMA cache_spill=ON");
      if (sql === "COMMIT" && this.isTransaction &&
          ["blobs", "versions", "actions"].every(table =>
            this.prepare("SELECT count(*) n FROM " + table).get().n === ${action === "prepare" ? 2 : 0})) {
        writeSync(1, "pending");
        process.kill(process.pid, "SIGKILL");
      }
      return exec.call(this, sql);
    };
    ${action === "prepare" ? 'store.prepare(call, [{ file: "take.wav" }]);' : "store.clear(call);"}
  `);
  assert.equal(killed.stdout, "pending", killed.stderr);
  assert.notEqual(killed.status, 0);
}

test("a killed writer leaves no partial revision or receipt and the same call can retry", { skip }, t => {
  const { root, first, second, original, replacement, saved } = fixture(t);
  const dbFile = join(root, "state", "media", "v1", "audio.sqlite");
  const size = statSync(dbFile).size;
  interrupt(root, second, "prepare");
  assert.ok(statSync(dbFile).size > size, "dirty pages spilled to disk");
  assert.ok(statSync(dbFile + "-journal").size > 0);
  const db = openMedia(root);
  try {
    assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
    for (const table of ["blobs", "versions", "actions"])
      assert.equal(db.prepare("SELECT count(*) n FROM " + table).get()?.n, 1);
  } finally { db.close(); }
  const store = new MediaStore(root);
  try {
    const retry = store.prepare(second, [{ file }]);
    assert.equal(retry.views[0].revision, 2);
    assert.ok(store.restore(second, retry.receipt)[0].data.equals(replacement));
    assert.deepEqual(store.restore(first, saved.receipt), [{ view: saved.views[0], data: original }]);
  } finally { store.close(); }
});

test("SQLite page exhaustion rolls back a real capture without replacing the committed take", { skip }, t => {
  const { root, first, second, saved, original } = fixture(t);
  // max_page_count applies to one connection. Observe the actual store's
  // connection during startup, then remove the spy before injecting the limit.
  const spy = t.mock.method(DatabaseSync.prototype, "exec");
  const store = new MediaStore(root);
  const db = spy.mock.calls[0].this as DatabaseSync;
  spy.mock.restore();
  try {
    const pages = db.prepare("PRAGMA page_count").get()!.page_count;
    db.exec("PRAGMA max_page_count=" + pages);
    assert.throws(() => store.prepare(second, [{ file }]), { errcode: 13 }); // SQLITE_FULL
    assert.equal(db.isTransaction, false);
    assert.deepEqual(store.status(first), { active: true, versions: 1, bytes: original.length });
    assert.deepEqual(store.restore(first, saved.receipt), [{ view: saved.views[0], data: original }]);
  } finally { store.close(); }
});

test("concurrent clear revokes before deleting, even if the cleaner dies before commit", { skip }, t => {
  const { root, first, second, saved, original } = fixture(t);
  const store = new MediaStore(root);
  try {
    const exec = DatabaseSync.prototype.exec;
    let interrupted = false;
    const hook = t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
      if (sql === "BEGIN IMMEDIATE" && !interrupted) {
        // prepare has read the file but has not locked the database yet.
        interrupt(root, first, "clear");
        interrupted = true;
      }
      return exec.call(this, sql);
    });
    assert.throws(() => store.prepare(second, [{ file }]), /Audio access unavailable/);
    hook.mock.restore();
    assert.equal(interrupted, true);
    assert.throws(() => store.restore(first, saved.receipt));
  } finally { store.close(); }
  const restarted = new MediaStore(root);
  try {
    // The old rows survive the aborted deletion. Their grant must not.
    assert.deepEqual(restarted.status(first), { active: false, versions: 1, bytes: original.length });
    assert.throws(() => restarted.restore(first, saved.receipt));
    const retry = child(root, first, "store.clear(call); store.close();");
    assert.equal(retry.status, 0, retry.stderr);
    assert.deepEqual(restarted.status(first), { active: false, versions: 0, bytes: 0 });
    assert.throws(() => restarted.restore(first, saved.receipt));
  } finally { restarted.close(); }
});
