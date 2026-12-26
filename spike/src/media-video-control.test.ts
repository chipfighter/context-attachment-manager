// Run the CLI against synthetic main threads and a private, disposable CAM store.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cam = fileURLToPath(new URL("../../plugin/src/cam.ts", import.meta.url));
const skip = !["win32", "linux"].includes(process.platform);

// Only the child gets a simulated interactive terminal. Nothing in the
// production CLI accepts a flag or environment variable to grant access.
const terminal = "data:text/javascript," + encodeURIComponent(`
  import { Interface } from "node:readline/promises";
  import { readFileSync, writeFileSync } from "node:fs";
  import { mock } from "node:test";
  Object.defineProperty(process.stdin, "isTTY", {value:true});
  Object.defineProperty(process.stdout, "isTTY", {value:true});
  mock.method(Interface.prototype, "question", async text => {
    const file = process.env.SWITCH_ACCOUNT;
    if (file) {
      const row = JSON.parse(readFileSync(file, "utf8"));
      row.payload.creator_account_id = "other-account";
      writeFileSync(file, JSON.stringify(row) + "\\n");
    }
    return process.env.CANCEL ? "" : /[a-f0-9]{6}/.exec(text)[0];
  });
`);

function fixture(dir: string) {
  const home = join(dir, "host"), root = join(dir, "state"), cwd = join(dir, "短片");
  const folder = join(home, "sessions", "2026", "12", "24");
  mkdirSync(folder, {recursive:true});
  mkdirSync(cwd);
  const owner = randomUUID(), account = randomUUID();
  function session(extra: object = {}) {
    const id = randomUUID(), file = join(folder, "rollout-2026-12-24T10-10-10-" + id + ".jsonl");
    const payload = {id, creator_user_id:owner, creator_account_id:account, cwd, source:"vscode", ...extra};
    writeFileSync(file, JSON.stringify({type:"session_meta", payload}) + "\n");
    return {id, file};
  }
  function cli(args: string[], tty = false, env: NodeJS.ProcessEnv = {}) {
    const flags = tty ? ["--import", terminal] : [];
    const result = spawnSync(process.execPath, [...flags, cam, ...args], {
      cwd, windowsHide:true, timeout:30_000, encoding:"utf8", input:"yes\n",
      env:{SystemRoot:process.env.SystemRoot, TEMP:dir, TMP:dir, HOME:home, USERPROFILE:home,
        CODEX_HOME:home, CAM_DATA_DIR:root, CAM_AUTO_UPDATE:"0", CAM_NO_ENGINE:"1", CAM_LANG:"en", ...env},
    });
    assert.ifError(result.error);
    return result;
  }
  function run(action: string, thread: string, command = "video") {
    const {status, stdout, stderr} = cli([command, action, thread], action !== "status");
    assert.equal(status, 0, stderr);
    const result = JSON.parse(stdout.trim().split("\n").at(-1)!);
    assert.equal(result.command, command);
    assert.equal(result.action, action);
    return {result, stdout};
  }
  return {root, cwd, session, cli, run};
}

test("video status is read-only and edits require a standalone terminal and a verified scope", () => {
  using dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-video-cli-"));
  const {root, session, cli, run} = fixture(dir.path);
  const {id} = session();
  const sub = session({parent_thread_id:id});
  assert.deepEqual(run("status", id).result, {command:"video", action:"status", active:false, versions:0, bytes:0});
  for (const args of [["grant", id], ["clear", id], ["revoke", "--all"], ["status", sub.id]])
    assert.equal(cli(["video", ...args]).status, 1);
  for (const args of [["grant", "--all"], ["status", "--all"], ["grant", id, "--yes"]]) {
    const result = cli(["video", ...args], true);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /cam video grant/);
  }
  for (const key of ["CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_MCP_PARENT_PID"])
    assert.equal(cli(["video", "grant", id], true, {[key]:id}).status, 1);
  assert.equal(existsSync(root), false);
});

test("MP4 confirmation binds the local identity and directory independently of WAV", {skip}, () => {
  using dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-video-confirm-"));
  const {cwd, session, cli, run} = fixture(dir.path);
  const a = session(), b = session(), other = session({creator_account_id:"other-account"});
  const cancelled = cli(["video", "grant", a.id], true, {CANCEL:"1", CAM_LANG:"zh"});
  assert.equal(cancelled.status, 0, cancelled.stderr);
  assert.ok(cancelled.stdout.includes(cwd));
  assert.match(cancelled.stdout, /MP4[\s\S]*64 MiB.*256 MiB.*1 GiB[\s\S]*已取消/);
  assert.equal(run("status", a.id).result.active, false);
  const switched = cli(["video", "grant", a.id], true, {SWITCH_ACCOUNT:a.file});
  assert.equal(switched.status, 1);
  assert.equal(run("status", other.id).result.active, false);
  assert.equal(run("status", b.id).result.active, false);
  const grant = run("grant", b.id);
  assert.match(grant.stdout, /MP4[\s\S]*64 MiB.*256 MiB.*1 GiB[\s\S]*off by default/);
  assert.match(grant.result.next, /restart Codex.*panel/);
  assert.equal(grant.result.active, true);
  assert.equal(run("status", other.id).result.active, false);
  const repeated = run("grant", session().id);
  assert.equal(repeated.result.active, true);
  assert.ok(!repeated.stdout.includes(cwd));
  assert.equal(run("status", b.id, "media").result.active, false);
  assert.equal(run("grant", b.id, "media").result.active, true);
  assert.equal(run("grant", other.id).result.active, true);
  assert.equal(run("revoke", b.id).result.active, false);
  assert.equal(run("clear", b.id).result.active, false);
  assert.equal(run("status", other.id).result.active, true);
  assert.equal(run("revoke", "--all").result.all, true);
  assert.equal(run("status", other.id).result.active, false);
  assert.equal(run("grant", b.id).result.active, true);
  assert.match(run("clear", "--all").stdout, /all projects and accounts/);
  assert.equal(run("status", b.id).result.active, false);
  assert.equal(run("status", b.id, "media").result.active, true);
});
