import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { nativeProject } from "../../plugin/src/adapters/antigravity/native-project.ts";

function fixture(t: TestContext, wal = false) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), "cam-ag-project-"));
  const home = join(root, ".gemini"), session = randomUUID(), projectId = randomUUID();
  const project = join(root, "设计 #1"), uri = pathToFileURL(project).href;
  const ag = join(home, "antigravity"), file = join(ag, "conversation_summaries.db");
  const logs = join(ag, "brain", session, ".system_generated", "logs");
  const projects = join(home, "config", "projects"), config = join(projects, projectId + ".json");
  for (const dir of [project, projects, logs]) mkdirSync(dir, { recursive: true });
  const configure = (resources: unknown[], id: string = projectId) =>
    writeFileSync(config, JSON.stringify({ id, projectResources: { resources } }));
  configure([{ folderUri: uri }]);
  const db = new DatabaseSync(file);
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(root, { recursive: true, force: true });
  });
  if (wal) db.exec("PRAGMA journal_mode=WAL");
  db.exec(`
    CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE conversation_summaries (
      conversation_id TEXT, project_id TEXT, workspace_uris TEXT,
      source TEXT DEFAULT '', parent_conversation_id TEXT DEFAULT '', nesting_depth INTEGER DEFAULT 0,
      battle_id TEXT DEFAULT '', winning_conversation_id TEXT DEFAULT '', killed INTEGER DEFAULT 0,
      group_id TEXT DEFAULT '', status TEXT DEFAULT '', step_count INTEGER DEFAULT 0
    );
  `);
  db.prepare("INSERT INTO conversation_summaries(conversation_id,project_id,workspace_uris) VALUES(?,?,?)")
    .run(session, projectId, JSON.stringify([uri]));
  return { home, session, projectId, project, config, logs, file, ag, db, uri, configure, read: () => nativeProject(home, session) };
}

test("read the committed single workspace from live WAL, even before status or step count catches up", t => {
  const { db, projectId, project, logs, read, uri, configure, home, session } = fixture(t, true);
  const expected = { projectId, project, logs };
  assert.deepEqual(read(), expected);
  assert.deepEqual(nativeProject(home.replaceAll("\\", "/"), session), expected);
  configure([{ gitFolder: { folderUri: uri + "/" } }]);
  db.exec("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_RUNNING'");
  assert.deepEqual(read(), expected);
  db.exec("DELETE FROM conversation_summaries");
  assert.equal(read(), null);
});

test("only unique unparented main sessions qualify, checking both parent records", t => {
  const { db, session, home, read, projectId } = fixture(t);
  assert.ok(read());
  for (const id of [randomUUID(), session.toUpperCase(), "../" + session, ""]) assert.equal(nativeProject(home, id), null);
  for (const change of [
    "source='worker'", "nesting_depth=1", "parent_conversation_id='x'", "battle_id='x'", "group_id='x'",
    "winning_conversation_id='x'", "killed=1", "killed=NULL", "project_id='../x'",
  ]) {
    db.exec("UPDATE conversation_summaries SET " + change);
    assert.equal(read(), null, change);
    db.prepare("UPDATE conversation_summaries SET source='', nesting_depth=0, parent_conversation_id='', " +
      "battle_id='', group_id='', winning_conversation_id='', killed=0, project_id=?").run(projectId);
  }
  db.prepare("INSERT INTO conversation_parents VALUES(?,?)").run(session, randomUUID());
  assert.equal(read(), null);
  db.exec("DELETE FROM conversation_parents");
  assert.ok(read());
  db.exec("INSERT INTO conversation_summaries SELECT * FROM conversation_summaries");
  assert.equal(read(), null);
  db.exec("DELETE FROM conversation_summaries WHERE rowid=2; DROP TABLE conversation_parents");
  assert.equal(read(), null);
});

test("workspace URI and project configuration must identify exactly one matching local folder", t => {
  const { db, project, uri, home, configure, config, read } = fixture(t);
  const folder = { folderUri: uri };
  const other = pathToFileURL(home).href;
  configure([folder], randomUUID());
  assert.equal(read(), null);
  for (const resources of [[], [folder, folder], [{ folderUri: other }], [{ ...folder, gitFolder: folder }], [{}]]) {
    configure(resources);
    assert.equal(read(), null);
  }
  writeFileSync(config, "{");
  assert.equal(read(), null);
  configure([folder]);
  const update = db.prepare("UPDATE conversation_summaries SET workspace_uris=?");
  for (const value of ["{", "[]", JSON.stringify([uri, other]), JSON.stringify([other]), JSON.stringify(uri)]) {
    update.run(value);
    assert.equal(read(), null);
  }
  for (const unsafe of [project, "file://remote/share", "file:////remote/share", uri + "?x", uri + "#x", uri + " ",
    uri + "/%2e%2e/" + uri.split("/").at(-1), uri + "/missing", "https://example.invalid/"]) {
    configure([{ folderUri: unsafe }]);
    update.run(JSON.stringify([unsafe]));
    assert.equal(read(), null, unsafe);
  }
});

test("reject redirected ancestors of the workspace, configuration, database and logs", t => {
  const { read, home, logs, project, db } = fixture(t);
  db.close();
  assert.ok(read());
  for (const dir of [project, join(home, "config"), join(home, "antigravity", "brain"), logs, home]) {
    renameSync(dir, dir + ".actual");
    try { symlinkSync(dir + ".actual", dir, "junction"); }
    catch (error) {
      if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM")
        return t.skip("Windows sandbox cannot create junctions");
      throw error;
    }
    assert.equal(read(), null, dir);
    rmSync(dir);
    renameSync(dir + ".actual", dir);
  }
  assert.ok(read());
});

test("reject hard-linked metadata including SQLite sidecars", t => {
  const { read, config, file } = fixture(t, true);
  for (const path of [file, config, file + "-wal", file + "-shm"]) {
    const link = path + ".link";
    assert.ok(read());
    try { linkSync(path, link); }
    catch (error) {
      if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM")
        return t.skip("Windows sandbox cannot create hard links");
      throw error;
    }
    assert.equal(read(), null, path);
    rmSync(link);
  }
  assert.ok(read());
});

test("read checkpointed WAL without recreating files, reject partial sidecars and changes during the read", t => {
  const { db, read, file, ag, project, projectId, logs } = fixture(t, true);
  db.close();
  const before = readdirSync(ag);
  assert.deepEqual(read(), { projectId, project, logs });
  assert.deepEqual(readdirSync(ag), before);
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    writeFileSync(file + suffix, "");
    assert.equal(read(), null, suffix);
    rmSync(file + suffix);
  }
  const close = DatabaseSync.prototype.close;
  t.mock.method(DatabaseSync.prototype, "close", function (this: DatabaseSync) {
    close.call(this);
    const writer = new DatabaseSync(file);
    try { writer.exec("UPDATE conversation_summaries SET killed=1"); }
    finally { close.call(writer); }
  }, { times: 1 });
  assert.equal(read(), null);
  assert.deepEqual(readdirSync(ag), before);
});

test("locked or damaged native storage fails closed", t => {
  const { db, read, file } = fixture(t);
  db.exec("BEGIN EXCLUSIVE");
  assert.equal(read(), null);
  db.exec("ROLLBACK");
  db.close();
  writeFileSync(file, "invalid");
  assert.equal(read(), null);
});
