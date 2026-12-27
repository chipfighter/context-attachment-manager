// Purpose: v0.13 — the plugin keeps itself up to date (plugin/src/core/update.ts, adapters/codex/update.ts,
// adapters/claude/update.ts): which installs it touches, when it checks, what it records, how it reads GitHub's answer
// and how it moves Codex's marketplace to a release. The platforms' command lines are stood in for here; the real ones
// were run by hand against throwaway Codex and Claude Code homes (docs/design.md#updates).
// Input: temporary folders, a local HTTP server. Output: Node test assertions only.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { changeUpdate, compareVersions, due, isOurRepo, latestRelease, parseVersion, readUpdateState, releaseFromLocation, updateOnce, updateView, DAY_MS, RETRY_MS, type Installed, type Platform, type Release } from "../../plugin/src/core/update.ts";
import { codexPlatform, gitSourceUrl, isFullGitSha, parseLsRemoteTagCommit, readMarketplaceSource, setMarketplaceRef } from "../../plugin/src/adapters/codex/update.ts";
import { cliEnv, findClaudeCli } from "../../plugin/src/adapters/claude/update.ts";

const root = () => mkdtempSync(join(tmpdir(), "cam-update-"));
const NOW = Date.parse("2026-11-23T08:00:00Z");

test("only installs from this repository on GitHub count, under its current or its old name", () => {
  for (const source of ["chipfighter/context-attachment-manager", "https://github.com/chipfighter/context-attachment-manager.git", "git@github.com:chipfighter/context-attachment-manager.git", "https://github.com/chipfighter/codex-attachment-manager", "chipfighter/Context-Attachment-Manager/", "https://github.com/chipfighter/context-attachment-manager.git/", "https://github.com/chipfighter/context-attachment-manager.git//", "https://github.com/chipfighter/context-attachment-manager.GIT/", "ssh://git@github.com/chipfighter/context-attachment-manager.git", "ssh://git@github.com/chipfighter/context-attachment-manager", "ssh://git@github.com/chipfighter/context-attachment-manager.git/"]) assert.equal(isOurRepo(source), true, source);
  for (const source of ["D:\\work\\codex-attachment-manager", "someone/context-attachment-manager", "https://gitlab.com/chipfighter/context-attachment-manager", "ssh://git@gitlab.com/chipfighter/context-attachment-manager.git", "https://github.com/chipfighter/context-attachment-manager.git?ref=main", "https://github.com/chipfighter/context-attachment-manager#readme", "https://github.com/chipfighter/context-attachment-manager.git/extra", undefined]) assert.equal(isOurRepo(source), false, String(source));
});

test("versions: x.y.z with or without v; pre-releases and dev builds are not versions here", () => {
  assert.deepEqual(parseVersion("v0.13.0"), [0, 13, 0]);
  assert.equal(parseVersion("0.10.0-dev.1793616777484"), null);
  assert.ok(compareVersions("0.13.0", "0.12.9") > 0);
  assert.ok(compareVersions("0.12.0", "0.12.1") < 0);
  assert.equal(compareVersions("1.0.0", "v1.0.0"), 0);
});

test("GitHub's redirect for the latest release names its tag; anything else is no answer", () => {
  assert.deepEqual(releaseFromLocation("https://github.com/chipfighter/context-attachment-manager/releases/tag/v0.12.0"), { tag: "v0.12.0", version: "0.12.0" });
  assert.equal(releaseFromLocation("https://github.com/chipfighter/context-attachment-manager/releases"), null);
  assert.equal(releaseFromLocation(undefined), null);
});

test("the latest release is read from one request; a page without a redirect is an error; CAM_UPDATE_LATEST pins it", async (t) => {
  let location: string | null = "/chipfighter/context-attachment-manager/releases/tag/v0.13.2";
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers["user-agent"]}`);
    if (location) res.writeHead(302, { location }); else res.writeHead(200);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  assert.deepEqual(await latestRelease({ host: "127.0.0.1", port, secure: false, env: {} }), { tag: "v0.13.2", version: "0.13.2" });
  assert.equal(seen[0], "HEAD /chipfighter/context-attachment-manager/releases/latest context-attachment-manager-update", "one HEAD request, a plain user agent");
  location = null;
  await assert.rejects(latestRelease({ host: "127.0.0.1", port, secure: false, env: {} }), /GitHub answered 200/);
  assert.deepEqual(await latestRelease({ env: { CAM_UPDATE_LATEST: "v0.14.0" } }), { tag: "v0.14.0", version: "0.14.0" });
});

test("Codex's marketplace is moved to a release by its ref, and put back as it was", () => {
  const config = "model = \"gpt-6-sol\"\r\n\r\n[marketplaces.codex-attachment-manager]\r\nsource_type = \"git\"\r\nsource = \"https://github.com/chipfighter/context-attachment-manager.git\"\r\n\r\n[plugins.\"codex-attachment-manager@codex-attachment-manager\"]\r\nenabled = true\r\n";
  const added = setMarketplaceRef(config, "codex-attachment-manager", "v0.13.0");
  assert.equal(added.found, true);
  assert.equal(added.previous, null);
  assert.match(added.text, /source = "https:\/\/github\.com\/chipfighter\/context-attachment-manager\.git"\r\nref = "v0\.13\.0"\r\n\r\n\[plugins\./, "after the table's last line, with the file's line endings");
  const moved = setMarketplaceRef(added.text, "codex-attachment-manager", "v0.13.1");
  assert.equal(moved.previous, "v0.13.0");
  assert.equal(moved.text.match(/^ref = /gm)?.length, 1, "replaced, not added twice");
  assert.equal(setMarketplaceRef(moved.text, "codex-attachment-manager", null).text, config, "removed: the file as it was");
  const mixed = config.replace("git\"\r\n", "git\"\n").replace("true\r\n", "true\n");
  const pinned = setMarketplaceRef(mixed, "codex-attachment-manager", "v0.13.0");
  assert.equal(setMarketplaceRef(pinned.text, "codex-attachment-manager", null).text, mixed, "unrelated line endings are untouched");
  const commented = "[marketplaces.codex-attachment-manager] # pinned\r\nsource_type = 'git'";
  const withoutFinalEol = setMarketplaceRef(commented, "codex-attachment-manager", "v0.13.0");
  assert.equal(withoutFinalEol.text, commented + '\r\nref = "v0.13.0"');
  assert.equal(setMarketplaceRef(withoutFinalEol.text, "codex-attachment-manager", null).text, commented);
  const quoted = setMarketplaceRef("[marketplaces.\"codex-attachment-manager\"]\nref = 'v0.12.0' # pinned\n", "codex-attachment-manager", "v0.13.0");
  assert.equal(quoted.previous, "v0.12.0");
  assert.equal(quoted.text, "[marketplaces.\"codex-attachment-manager\"]\nref = \"v0.13.0\"\n");
  assert.equal(setMarketplaceRef("[marketplaces.other]\nref = \"x\"\n", "codex-attachment-manager", "v1.0.0").found, false, "another marketplace's ref is not touched");
});

test("about once a day; again after six hours when the last check failed or could not install yet", () => {
  const status = (result: any, ago: number) => ({ checkedAt: new Date(NOW - ago).toISOString(), result });
  assert.equal(due(undefined, NOW), true);
  assert.equal(due(status("up-to-date", DAY_MS - 60_000), NOW), false);
  assert.equal(due(status("up-to-date", DAY_MS), NOW), true);
  assert.equal(due(status("updated", RETRY_MS), NOW), false);
  assert.equal(due(status("failed", RETRY_MS - 60_000), NOW), false);
  assert.equal(due(status("failed", RETRY_MS), NOW), true);
  assert.equal(due(status("waiting", RETRY_MS), NOW), true);
  assert.equal(due({ checkedAt: "not a date", result: "up-to-date" }, NOW), true);
});

// A platform whose installs and command line are stood in for.
function fake(installed: Installed, after?: (release: Release) => string | Error): Platform & { applied: Release[] } {
  const applied: Release[] = [];
  return {
    host: "codex",
    applied,
    inspect: async () => installed,
    async apply(release) {
      applied.push(release);
      const result = after ? after(release) : release.version;
      if (result instanceof Error) throw result;
      return result;
    },
  };
}
const latest = (version: string) => async () => ({ tag: `v${version}`, version });

test("a different release is installed and recorded; the same one is not touched; a lower one too (a rollback)", async () => {
  const dir = root();
  const platform = fake({ eligible: true, version: "0.12.0" });
  const outcome = await updateOnce(platform, { root: dir, env: {}, now: () => NOW, latest: latest("0.13.0") });
  assert.deepEqual(platform.applied, [{ tag: "v0.13.0", version: "0.13.0" }]);
  assert.deepEqual(outcome, { ran: true, status: { checkedAt: new Date(NOW).toISOString(), result: "updated", latest: "0.13.0", installed: "0.13.0", from: "0.12.0", to: "0.13.0", updatedAt: new Date(NOW).toISOString() } });
  assert.equal(readUpdateState(dir).hosts?.codex?.result, "updated");
  const same = fake({ eligible: true, version: "0.13.0" });
  assert.equal(((await updateOnce(same, { root: root(), env: {}, now: () => NOW, latest: latest("0.13.0") })) as any).status.result, "up-to-date");
  assert.equal(same.applied.length, 0);
  const rollback = fake({ eligible: true, version: "0.13.1" });
  await updateOnce(rollback, { root: root(), env: {}, now: () => NOW, latest: latest("0.13.0") });
  assert.deepEqual(rollback.applied.map((release) => release.version), ["0.13.0"], "the latest release is followed, also when it is older");
});

test("a local install is left alone, the switch and CAM_AUTO_UPDATE=0 stop it, and a check is not repeated before it is due", async () => {
  const local = fake({ eligible: false, reason: "installed from a local folder", version: "0.13.0" });
  const dir = root();
  const outcome = await updateOnce(local, { root: dir, env: {}, now: () => NOW, latest: latest("0.14.0") });
  assert.equal((outcome as any).status.result, "skipped");
  assert.equal(local.applied.length, 0);
  assert.deepEqual(await updateOnce(local, { root: dir, env: {}, now: () => NOW + 60_000, latest: latest("0.14.0") }), { ran: false, why: "not-due" });
  const off = root();
  changeUpdate("codex", { auto: false }, off);
  assert.deepEqual(await updateOnce(fake({ eligible: true, version: "0.12.0" }), { root: off, env: {}, latest: latest("0.13.0") }), { ran: false, why: "off" });
  assert.deepEqual(await updateOnce(fake({ eligible: true, version: "0.12.0" }), { root: root(), env: { CAM_AUTO_UPDATE: "0" }, latest: latest("0.13.0") }), { ran: false, why: "off" });
});

test("a failed install is recorded with its reason and tried again later; one that installed nothing new waits", async () => {
  const dir = root();
  const broken = fake({ eligible: true, version: "0.12.0" }, () => new Error("codex plugin marketplace upgrade failed (1): offline"));
  const outcome = await updateOnce(broken, { root: dir, env: {}, now: () => NOW, latest: latest("0.13.0") });
  assert.deepEqual((outcome as any).status, { checkedAt: new Date(NOW).toISOString(), result: "failed", reason: "codex plugin marketplace upgrade failed (1): offline" });
  // The lock is free again: the next due check runs.
  assert.equal((await updateOnce(broken, { root: dir, env: {}, now: () => NOW + RETRY_MS, latest: latest("0.13.0") })).ran, true);
  const lagging = fake({ eligible: true, version: "0.12.0" }, () => "0.12.0");
  assert.equal(((await updateOnce(lagging, { root: root(), env: {}, now: () => NOW, latest: latest("0.13.0") })) as any).status.result, "waiting");
  const offline = fake({ eligible: true, version: "0.12.0" });
  const answer = await updateOnce(offline, { root: root(), env: {}, now: () => NOW, latest: async () => { throw new Error("no answer from GitHub"); } });
  assert.equal((answer as any).status.result, "failed");
  assert.equal(offline.applied.length, 0);
});

test("one check at a time on the machine; a lock left over for a quarter of an hour is taken over", async () => {
  const dir = root();
  mkdirSync(join(dir, "state"), { recursive: true });
  writeFileSync(join(dir, "state", "update.lock"), "1");
  assert.deepEqual(await updateOnce(fake({ eligible: true, version: "0.12.0" }), { root: dir, env: {}, latest: latest("0.13.0") }), { ran: false, why: "busy" });
  const { utimesSync } = await import("node:fs");
  const old = new Date(Date.now() - 16 * 60_000);
  utimesSync(join(dir, "state", "update.lock"), old, old);
  assert.equal((await updateOnce(fake({ eligible: true, version: "0.12.0" }), { root: dir, env: {}, latest: latest("0.13.0") })).ran, true);
});

test("the panel: the version, a new one waiting for a restart, the updated note until seen, and the switch", async () => {
  const dir = root();
  await updateOnce(fake({ eligible: true, version: "0.12.0" }), { root: dir, env: {}, now: () => NOW, latest: latest("0.13.0") });
  const waiting = updateView("codex", "0.12.0", dir, {});
  assert.equal(waiting.pending, "0.13.0", "installed, waiting for the next start");
  assert.equal(waiting.notes, "https://github.com/chipfighter/context-attachment-manager/releases/tag/v0.12.0");
  changeUpdate("codex", { seen: "0.12.0" }, dir);
  const restarted = updateView("codex", "0.13.0", dir, {});
  assert.deepEqual([restarted.pending, restarted.updated], [null, "0.13.0"]);
  changeUpdate("codex", { seen: "0.13.0" }, dir);
  assert.equal(updateView("codex", "0.13.0", dir, {}).updated, null, "noted once");
  assert.equal(updateView("claude", "0.13.0", dir, {}).pending, null, "each platform for itself");
  changeUpdate("codex", { auto: false }, dir);
  assert.equal(updateView("claude", "0.13.0", dir, {}).auto, false, "one switch for both platforms");
  changeUpdate("codex", { seen: "not a version" }, dir);
  assert.equal(readUpdateState(dir).seen?.codex, "0.13.0");
});

test("Claude Code's command line: the one named, and it runs outside the session the service belongs to", () => {
  const dir = root();
  const exe = join(dir, "claude.exe");
  writeFileSync(exe, "");
  assert.equal(findClaudeCli({ CAM_CLAUDE_CLI: exe }), exe);
  assert.equal(findClaudeCli({ CAM_CLAUDE_CLI: join(dir, "missing.exe") }), null);
  const env = cliEnv({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "x", CLAUDE_CODE_ENTRYPOINT: "claude-desktop", CLAUDE_PID: "1", CLAUDE_AGENT_SDK_VERSION: "0.3", CAM_HOST: "claude", CLAUDE_CONFIG_DIR: "C:\\c", CLAUDE_CODE_GIT_BASH_PATH: "C:\\git\\bash.exe", DISABLE_AUTOUPDATER: "1", PATH: "p" });
  assert.deepEqual(Object.keys(env).sort(), ["CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CONFIG_DIR", "DISABLE_AUTOUPDATER", "PATH"]);
});

// v0.13: Claude Code clones a "github" source over SSH wherever the user's GitHub key works, and SSH straight to GitHub
// stalled where HTTPS went through a proxy (2026-11-23): the plugin is named by its HTTPS address, at its own release.
test("Claude's marketplace names the plugin by its HTTPS address, at the plugin's own version", async () => {
  const { readFileSync } = await import("node:fs");
  const repoRoot = join(import.meta.dirname, "..", "..");
  const entry = JSON.parse(readFileSync(join(repoRoot, ".claude-plugin", "marketplace.json"), "utf8")).plugins.find((plugin: any) => plugin.name === "codex-attachment-manager");
  const version = JSON.parse(readFileSync(join(repoRoot, ".claude-plugin", "plugin.json"), "utf8")).version;
  assert.deepEqual(entry.source, { source: "url", url: "https://github.com/chipfighter/context-attachment-manager.git", ref: `v${version}` });
  assert.equal(entry.version, version);
});

test("the lock stays fresh while its holder works, so a long check is not taken over; let go, it is gone", async () => {
  const { statSync, utimesSync, existsSync } = await import("node:fs");
  const { takeLock, LOCK_STALE_MS } = await import("../../plugin/src/core/update.ts");
  const dir = root();
  const unlock = takeLock(dir, 20)!;
  assert.ok(unlock);
  const file = join(dir, "state", "update.lock");
  const old = new Date(Date.now() - LOCK_STALE_MS - 60_000);
  utimesSync(file, old, old);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(Date.now() - statSync(file).mtimeMs < 60_000, "touched again by its holder");
  assert.equal(takeLock(dir), null, "still held");
  unlock();
  assert.equal(existsSync(file), false);
  const again = takeLock(dir);
  assert.ok(again, "free again");
  again!();
});

test("a command still running at its time limit is stopped with what it started", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const { runCommand } = await import("../../plugin/src/core/update.ts");
  const dir = root();
  const pidFile = join(dir, "grandchild.pid");
  // A command that starts another program (as claude starts git and ssh), which runs on. On Windows Node puts the
  // programs it starts in a job that ends with it, which Claude Code's git and ssh are not: the second program leaves
  // it (detached), so stopping only the command would leave it running there too (checked by hand, 2026-11-23).
  const grandchild = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
  const command = `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore", detached: process.platform === "win32" }); setInterval(() => {}, 1000);`;
  const ran = await runCommand(process.execPath, ["-e", command], { timeoutMs: 2000 });
  assert.equal(ran.ok, false);
  assert.match(ran.stderr, /timed out/);
  assert.ok(existsSync(pidFile), "the second program had started");
  const pid = Number(readFileSync(pidFile, "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let wait = 0; wait < 50 && alive(); wait++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(alive(), false, "stopped with the command");
});

// Issue #36: Codex compares `git ls-remote <source> <ref>`'s first SHA (annotated tag object) with `git rev-parse HEAD`
// (peeled commit), causing repeated same-version cache refresh failures (os error 5 on Windows). Pinning `ref` to the
// peeled 40-char commit SHA lets Codex recognize the revision directly without `ls-remote` or cache replacement.
test("tag commit parsing prefers peeled ^{} commits, ignores sibling tags, and normalizes SHAs and sources (#36)", () => {
  const tagObj = "37B865FE835EA5B6E7F1815C54C6302FD3EEC932";
  const peeled = "865FF178B7E331E58A69518FCC4FEB3CFDB59B92";
  const other = "a6027e753f6efa496d727abdba5a770fd3289778";
  assert.equal(isFullGitSha(peeled), true);
  assert.equal(isFullGitSha("v0.19.0"), false);
  assert.equal(isFullGitSha("865ff17"), false);
  assert.equal(parseLsRemoteTagCommit(`${tagObj}\trefs/tags/v0.19.0\n${peeled}\trefs/tags/v0.19.0^{}\n`, "v0.19.0"), peeled.toLowerCase());
  assert.equal(parseLsRemoteTagCommit(`${peeled}\trefs/tags/v0.19.0^{}\n${tagObj}\trefs/tags/v0.19.0\n`, "v0.19.0"), peeled.toLowerCase());
  assert.equal(parseLsRemoteTagCommit(`${other}\trefs/tags/v0.19.0-rc1^{}\n${peeled}\trefs/tags/v0.19.0\n`, "v0.19.0"), peeled.toLowerCase());
  assert.equal(parseLsRemoteTagCommit(`${other}\trefs/tags/v0.19.0-rc1\nnot-a-sha\trefs/tags/v0.19.0\n`, "v0.19.0"), null);
  assert.equal(gitSourceUrl("chipfighter/context-attachment-manager"), "https://github.com/chipfighter/context-attachment-manager.git");
  assert.equal(gitSourceUrl("chipfighter/context-attachment-manager/"), "https://github.com/chipfighter/context-attachment-manager.git");
  assert.equal(gitSourceUrl("https://github.com/chipfighter/context-attachment-manager.git"), "https://github.com/chipfighter/context-attachment-manager.git");
  assert.equal(gitSourceUrl("https://github.com/chipfighter/context-attachment-manager.git/"), "https://github.com/chipfighter/context-attachment-manager.git");
  assert.equal(gitSourceUrl("ssh://git@github.com/chipfighter/context-attachment-manager.git/"), "ssh://git@github.com/chipfighter/context-attachment-manager.git");
  assert.equal(gitSourceUrl("git@github.com:chipfighter/context-attachment-manager.git"), "git@github.com:chipfighter/context-attachment-manager.git");
  assert.equal(gitSourceUrl("D:\\work\\codex-attachment-manager\\"), "D:\\work\\codex-attachment-manager\\");
  assert.equal(readMarketplaceSource('\uFEFF[marketplaces."codex-attachment-manager"]\nsource = "chipfighter/context-attachment-manager"\n', "codex-attachment-manager"), "chipfighter/context-attachment-manager");
  assert.equal(readMarketplaceSource('[marketplaces.codex-attachment-manager]\nref = "v0.19.0"\n', "codex-attachment-manager"), null);
  assert.equal(readMarketplaceSource("not valid = [ toml", "codex-attachment-manager"), null);
});

test("Codex update resolves annotated and lightweight release tags to peeled commit SHAs and rolls back on failure (#36)", async (t) => {
  const dir = root();
  const repo = join(dir, "remote-repo");
  const home = join(dir, "codex-home");
  const data = join(dir, "data");
  const snapshotRoot = join(dir, "snapshot");
  for (const each of [repo, home, data, join(snapshotRoot, ".agents", "plugins"), join(snapshotRoot, "plugin", ".codex-plugin")]) {
    mkdirSync(each, { recursive: true });
  }
  const git = (args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true }).trim();
  git(["init", "-b", "main"]);
  git(["config", "user.name", "cam-test"]);
  git(["config", "user.email", "cam-test@example.com"]);
  writeFileSync(join(repo, "file.txt"), "v0.19.0\n");
  git(["add", "."]);
  git(["commit", "-m", "v0.19.0"]);
  const sha190 = git(["rev-parse", "HEAD"]);
  git(["tag", "-a", "v0.19.0", "-m", "annotated 0.19.0"]);
  writeFileSync(join(repo, "file.txt"), "v0.19.1\n");
  git(["add", "."]);
  git(["commit", "-m", "v0.19.1"]);
  const sha191 = git(["rev-parse", "HEAD"]);
  git(["tag", "-a", "v0.19.1", "-m", "annotated 0.19.1"]);
  git(["tag", "v0.19.1-rc1", sha190]);
  writeFileSync(join(repo, "file.txt"), "v0.19.2\n");
  git(["add", "."]);
  git(["commit", "-m", "v0.19.2"]);
  const sha192 = git(["rev-parse", "HEAD"]);
  git(["tag", "v0.19.2", sha192]); // lightweight tag

  writeFileSync(join(snapshotRoot, ".agents", "plugins", "marketplace.json"), JSON.stringify({
    name: "codex-attachment-manager",
    plugins: [{ name: "codex-attachment-manager", source: { path: "./plugin" } }],
  }));
  const writeSnapshotVersion = (ver: string) => {
    writeFileSync(join(snapshotRoot, "plugin", ".codex-plugin", "plugin.json"), JSON.stringify({ version: ver }));
    const cacheDir = join(home, "plugins", "cache", "codex-attachment-manager", "codex-attachment-manager", ver, "src");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, "cam.ts"), `// ${ver}\n`);
  };

  // Fake codex CLI: reads config.toml ref during upgrade and checks that ref is the expected commit SHA.
  const stateFile = join(dir, "fake-state.json");
  const fakeScript = join(dir, "fake-codex.mjs");
  writeFileSync(fakeScript, `
    import { readFileSync, writeFileSync } from "node:fs";
    const state = JSON.parse(readFileSync(${JSON.stringify(stateFile)}, "utf8"));
    const args = process.argv.slice(2);
    if (args[0] === "plugin" && args[1] === "marketplace" && args[2] === "upgrade") {
      if (state.failUpgrade) { console.error("simulated upgrade failure"); process.exit(1); }
      const cfg = readFileSync(${JSON.stringify(join(home, "config.toml"))}, "utf8");
      state.seenRefs.push((cfg.match(/^ref\\s*=\\s*"([^"]+)"/m) || [])[1] ?? null);
      state.installedVersion = state.nextVersion;
      writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(state));
      console.log(JSON.stringify({ upgradedRoots: [${JSON.stringify(snapshotRoot)}], errors: [] }));
      process.exit(0);
    }
    if (args[0] === "plugin" && args[1] === "marketplace" && args[2] === "list") {
      console.log(JSON.stringify({ marketplaces: [{ name: "codex-attachment-manager", root: ${JSON.stringify(snapshotRoot)} }] }));
      process.exit(0);
    }
    if (args[0] === "plugin" && args[1] === "list") {
      if (args[2] !== "--marketplace" || args[3] !== "codex-attachment-manager" || args[4] !== "--json") process.exit(2);
      console.log(JSON.stringify({ installed: [{ pluginId: "codex-attachment-manager@codex-attachment-manager", version: state.installedVersion, marketplaceSource: { sourceType: "git", source: ${JSON.stringify(repo)} } }] }));
      process.exit(0);
    }
    process.exit(1);
  `);
  const fakeCli = process.platform === "win32" ? join(dir, "fake-codex.cmd") : join(dir, "fake-codex.sh");
  writeFileSync(fakeCli, process.platform === "win32"
    ? `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${fakeScript}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(fakeCli, 0o755);

  const saved = { CODEX_HOME: process.env.CODEX_HOME, CAM_DATA_DIR: process.env.CAM_DATA_DIR };
  process.env.CODEX_HOME = home;
  process.env.CAM_DATA_DIR = data;
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });

  const configPath = join(home, "config.toml");
  const initialConfig = `[marketplaces.codex-attachment-manager]\nsource_type = "git"\nsource = ${JSON.stringify(repo)}\nref = "v0.19.0"\n`;
  writeFileSync(configPath, initialConfig);

  // 1. Annotated tag v0.19.1 resolves to peeled commit sha191 (not the tag object SHA and not "v0.19.1").
  writeSnapshotVersion("0.19.1");
  writeFileSync(stateFile, JSON.stringify({ failUpgrade: false, installedVersion: "0.19.0", nextVersion: "0.19.1", seenRefs: [] }));
  const installed1 = await codexPlatform({ cli: fakeCli, anySource: true }).apply({ tag: "v0.19.1", version: "0.19.1" });
  assert.equal(installed1, "0.19.1");
  assert.equal(readFileSync(configPath, "utf8"), `[marketplaces.codex-attachment-manager]\nsource_type = "git"\nsource = ${JSON.stringify(repo)}\nref = "${sha191}"\n`);
  assert.deepEqual(JSON.parse(readFileSync(stateFile, "utf8")).seenRefs, [sha191]);

  // 2. Lightweight tag v0.19.2 resolves to sha192.
  writeSnapshotVersion("0.19.2");
  writeFileSync(stateFile, JSON.stringify({ failUpgrade: false, installedVersion: "0.19.1", nextVersion: "0.19.2", seenRefs: [] }));
  const installed2 = await codexPlatform({ cli: fakeCli, anySource: true }).apply({ tag: "v0.19.2", version: "0.19.2" });
  assert.equal(installed2, "0.19.2");
  assert.equal(readFileSync(configPath, "utf8"), `[marketplaces.codex-attachment-manager]\nsource_type = "git"\nsource = ${JSON.stringify(repo)}\nref = "${sha192}"\n`);

  // 3. When upgrade fails after writing the resolved SHA, rollback restores the previous ref (sha192).
  writeFileSync(stateFile, JSON.stringify({ failUpgrade: true, installedVersion: "0.19.2", nextVersion: "0.19.0", seenRefs: [] }));
  await assert.rejects(codexPlatform({ cli: fakeCli, anySource: true }).apply({ tag: "v0.19.0", version: "0.19.0" }), /marketplace upgrade failed/);
  assert.equal(readFileSync(configPath, "utf8"), `[marketplaces.codex-attachment-manager]\nsource_type = "git"\nsource = ${JSON.stringify(repo)}\nref = "${sha192}"\n`);
});

test("release workflow writes commit hashes into release install scripts and scripts/install.ps1 stays ASCII-only (#36)", () => {
  const repoRoot = join(import.meta.dirname, "..", "..");
  const workflow = readFileSync(join(repoRoot, ".github", "workflows", "release.yml"), "utf8");
  assert.doesNotMatch(workflow, /s\/__CAM_REF__\/\$GITHUB_REF_NAME\//, "release scripts must pin the commit SHA, not the tag name");
  assert.match(workflow, /git rev-parse/, "release workflow resolves the tagged commit hash");
  const ps1 = readFileSync(join(repoRoot, "scripts", "install.ps1"));
  for (let i = 0; i < ps1.length; i++) assert.ok(ps1[i] <= 0x7f, `install.ps1 byte ${i} must be ASCII`);
});

test("install script resolves an annotated CAM_REF tag to its peeled commit SHA and keeps branches untouched (#36)", () => {
  const repoRoot = join(import.meta.dirname, "..", "..");
  const dir = root();
  const fakeBin = join(dir, "bin");
  mkdirSync(fakeBin, { recursive: true });
  const peeledSha = "865ff178b7e331e58a69518fcc4feb3cfdb59b92";
  const tagObjectSha = "37b865fe835ea5b6e7f1815c54c6302fd3eec932";
  const logFile = join(dir, "calls.log");

  const fakeGitScript = join(dir, "fake-git.mjs");
  writeFileSync(fakeGitScript, `
    import { appendFileSync } from "node:fs";
    const args = process.argv.slice(2);
    appendFileSync(${JSON.stringify(logFile)}, "git " + JSON.stringify(args) + "\\n");
    if (args.includes("refs/tags/v0.19.0")) {
      console.log("${tagObjectSha}\\trefs/tags/v0.19.0");
      console.log("${peeledSha}\\trefs/tags/v0.19.0^{}");
    }
  `);
  const fakeCodexScript = join(dir, "fake-codex.mjs");
  writeFileSync(fakeCodexScript, `
    import { appendFileSync } from "node:fs";
    const args = process.argv.slice(2);
    appendFileSync(${JSON.stringify(logFile)}, "codex " + JSON.stringify(args) + "\\n");
    if (args[1] === "marketplace" && args[2] === "add") process.exit(42);
    process.exit(0);
  `);

  const win = process.platform === "win32";
  const fakeGit = join(fakeBin, win ? "git.cmd" : "git");
  const fakeCodex = join(fakeBin, win ? "codex.cmd" : "codex");
  writeFileSync(fakeGit, win ? `@echo off\r\n"${process.execPath}" "${fakeGitScript}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fakeGitScript}" "$@"\n`);
  writeFileSync(fakeCodex, win ? `@echo off\r\n"${process.execPath}" "${fakeCodexScript}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fakeCodexScript}" "$@"\n`);
  if (!win) { chmodSync(fakeGit, 0o755); chmodSync(fakeCodex, 0o755); }

  const runInstall = (scriptPath: string, camRef: string | undefined) => {
    writeFileSync(logFile, "");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CODEX_HOME: join(dir, "home"),
      CODEX_CLI_PATH: fakeCodex,
      PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ""}`,
    };
    delete env.CAM_SOURCE;
    if (camRef === undefined) delete env.CAM_REF; else env.CAM_REF = camRef;
    const [cmd, args] = win
      ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath]]
      : ["sh", [scriptPath]];
    spawnSync(cmd, args, { env, windowsHide: true, encoding: "utf8" });
    return readFileSync(logFile, "utf8").trim().split(/\r?\n/).filter(Boolean);
  };

  const rawScript = join(repoRoot, "scripts", win ? "install.ps1" : "install.sh");
  // 1. Explicit annotated tag in CAM_REF resolves via git ls-remote to the peeled commit SHA.
  const tagCalls = runInstall(rawScript, "v0.19.0");
  assert.ok(tagCalls.some((line) => line.startsWith("git ")), "resolves tag via git ls-remote");
  assert.ok(tagCalls.some((line) => line === `codex ${JSON.stringify(["plugin", "marketplace", "add", "chipfighter/context-attachment-manager", "--ref", peeledSha])}`), `expected peeled SHA in codex add, got: ${tagCalls.join(" | ")}`);

  // 2. Branch name in CAM_REF has no matching tag and stays unchanged.
  const branchCalls = runInstall(rawScript, "main");
  assert.ok(branchCalls.some((line) => line === `codex ${JSON.stringify(["plugin", "marketplace", "add", "chipfighter/context-attachment-manager", "--ref", "main"])}`), `expected branch ref untouched, got: ${branchCalls.join(" | ")}`);

  // 3. Release script with commit SHA already substituted passes it directly without calling git.
  const releaseScript = join(dir, win ? "release-install.ps1" : "release-install.sh");
  writeFileSync(releaseScript, readFileSync(rawScript, "utf8").replaceAll("__CAM_REF__", peeledSha));
  const releaseCalls = runInstall(releaseScript, undefined);
  assert.equal(releaseCalls.some((line) => line.startsWith("git ")), false, "release commit SHA skips git ls-remote");
  assert.ok(releaseCalls.some((line) => line === `codex ${JSON.stringify(["plugin", "marketplace", "add", "chipfighter/context-attachment-manager", "--ref", peeledSha])}`), `expected commit SHA in codex add, got: ${releaseCalls.join(" | ")}`);
});
