import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build, mainPassed, verify } from "../../.github/release.mjs";

const commit = "a".repeat(40);
const repo = "example/cam";
const tag = "v1.2.3";
const version = tag.slice(1);

test("only a complete push CI on the same repository, main branch and commit counts", () => {
  const run = {
    id: 7, head_sha: commit, head_branch: "main", head_repository: { full_name: repo },
    event: "push", path: ".github/workflows/ci.yml", status: "completed", conclusion: "success",
  };
  const steps = [
    "Unit tests", "Root regression tests", "Build and install the SDK in an isolated consumer", "Install the Codex command line",
    "Plugin smoke test", "Install script smoke test",
  ].map(name => ({ name, conclusion: "success" }));
  const jobs = ["windows-latest", "macos-latest", "ubuntu-latest"].map(os => ({
    name: "test (" + os + ")", head_sha: commit, conclusion: "success", steps,
  }));
  function evidence(runs, results) {
    return mainPassed(repo, commit, path => {
      if (path === "actions/runs/7/jobs") return { jobs: results };
      assert(path.startsWith("actions/workflows/ci.yml/runs?"));
      assert(path.includes("head_sha=" + commit));
      return { workflow_runs: runs };
    });
  }
  assert.equal(evidence([run], jobs), run.id);
  assert.equal(evidence([], jobs), undefined);
  for (const change of [
    { head_sha: "wrong" }, { head_branch: "feature" }, { head_repository: { full_name: "fork/cam" } },
    { event: "pull_request" }, { path: ".github/workflows/other.yml" },
    { status: "in_progress" }, { conclusion: "failure" },
  ]) assert.equal(evidence([{ ...run, ...change }], jobs), undefined);
  assert.equal(evidence([run], jobs.slice(1)), undefined);
  for (const change of [
    { head_sha: "wrong" }, { conclusion: "cancelled" }, { name: "test (other)" },
    { steps: steps.slice(1) }, { steps: steps.filter(s => s.name !== "Root regression tests") },
    { steps: steps.map(s => s.name === "Root regression tests" ? { ...s, conclusion: "skipped" } : s) },
  ]) assert.equal(evidence([run], [{ ...jobs[0], ...change }, ...jobs.slice(1)]), undefined);
});

function read(file) {
  if (file === "CHANGELOG.md") return "## [1.2.30] newer\n\n## [1.2.3] release\nNotes\n## 1.2.2 older\n";
  if (file === ".claude-plugin/marketplace.json") return JSON.stringify({ plugins: [{
    name: "codex-attachment-manager", version,
    source: { source: "url", url: "https://github.com/chipfighter/context-attachment-manager.git", ref: tag },
  }] });
  if (file.startsWith("scripts/")) return file + " __CAM_REF__ __CAM_REF__";
  return JSON.stringify({ version });
}

test("release notes and script pins come from the exact version", () => {
  const bundle = build(tag, commit, read);
  assert.equal(bundle.notes, "## [1.2.3] release\nNotes\n");
  assert.equal(bundle.scripts.get("install.sh").toString(), "scripts/install.sh " + commit + " " + commit);
  assert.throws(() => build("v1.2.4", commit, read));
  assert.throws(() => build(tag, "main", read));
  for (const [path, text] of [
    ["CHANGELOG.md", read("CHANGELOG.md").repeat(2)], ["CHANGELOG.md", "## 1.2.30 only"],
    [".claude-plugin/marketplace.json", read(".claude-plugin/marketplace.json").replace(tag, "main")],
    ["scripts/install.ps1", "missing pin"],
  ]) assert.throws(() => build(tag, commit, file => file === path ? text : read(file)));
});

test("an existing release must match exactly and manual verification requires publication", () => {
  const bundle = build(tag, commit, read);
  const assets = [...bundle.scripts].map(([name, bytes], id) => ({ name, id, size: bytes.length, state: "uploaded" }));
  const entry = { tag_name: tag, name: tag, draft: false, prerelease: false, body: bundle.notes, assets };
  const download = id => bundle.scripts.get(assets[id].name);
  const check = (entries, manual = true) => verify(tag, bundle, entries, download, manual);
  assert(check([entry]));
  assert.equal(check([], false), false);
  assert.throws(() => check([]));
  assert(check([{ ...entry, draft: true }], false));
  assert.throws(() => check([{ ...entry, draft: true }]));
  assert.throws(() => check([entry, entry], false));
  for (const change of [
    { body: "old" }, { prerelease: true }, { name: "different" }, { assets: assets.slice(1) },
    { assets: assets.map(a => ({ ...a, state: "open" })) },
  ]) assert.throws(() => check([{ ...entry, ...change }], false));
  assert.throws(() => verify(tag, bundle, [entry], id => Buffer.alloc(download(id).length), true), /Unexpected contents/);
});

test("workflow_dispatch cannot invoke draft creation", () => {
  const script = fileURLToPath(new URL("../../.github/release.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "draft", tag, commit], {
    encoding: "utf8", env: { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REPOSITORY: repo },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /AssertionError.*|ERR_ASSERTION/);
});
