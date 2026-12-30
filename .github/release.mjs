// Release inputs come from Git blobs at the tag, even on a manual run
// started from another revision. Never execute a script from the target tag.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const files = ["install.ps1", "install.sh", "uninstall.ps1", "uninstall.sh"];
const checks = [
  "Unit tests", "Root regression tests", "Build and install the SDK in an isolated consumer",
  "Install the Codex command line", "Plugin smoke test", "Install script smoke test",
];
const run = (bin, ...args) => execFileSync(bin, args, { windowsHide: true, maxBuffer: 32 * 1024 ** 2 });
const git = (...args) => run("git", ...args).toString("utf8");
const normalize = text => text.replaceAll("\r\n", "\n").trim();

export function mainPassed(repo, commit, get) {
  const { workflow_runs: [run] } = get("actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=" + commit + "&per_page=1");
  if (!run || run.head_sha !== commit || run.head_repository?.full_name !== repo ||
      run.event !== "push" || run.head_branch !== "main" || run.path !== ".github/workflows/ci.yml" ||
      run.status !== "completed" || run.conclusion !== "success") return;
  const { jobs } = get("actions/runs/" + run.id + "/jobs");
  const passed = ["windows-latest", "macos-latest", "ubuntu-latest"].every(os =>
    jobs.some(j => j.name === "test (" + os + ")" && j.head_sha === commit && j.conclusion === "success" &&
      checks.every(name => j.steps?.some(s => s.name === name && s.conclusion === "success"))));
  if (passed) return run.id;
}

export function build(tag, commit, read = file => git("show", commit + ":" + file)) {
  assert.match(tag, /^v\d+\.\d+\.\d+$/);
  assert.match(commit, /^[a-f0-9]{40}$/);
  const version = tag.slice(1);
  for (const file of ["plugin/.codex-plugin/plugin.json", ".claude-plugin/plugin.json"])
    assert.equal(JSON.parse(read(file)).version, version, file);
  const marketplace = JSON.parse(read(".claude-plugin/marketplace.json"));
  const plugin = marketplace.plugins.find(p => p.name === "codex-attachment-manager");
  assert.equal(plugin?.version, version);
  assert.equal(plugin.source.ref, tag);
  assert.equal(plugin.source.source, "url");
  assert.equal(plugin.source.url, "https://github.com/chipfighter/context-attachment-manager.git");

  const notes = read("CHANGELOG.md").split(/^## /m).slice(1)
    .filter(section => section.startsWith("[" + version + "] ") || section.startsWith(version + " "));
  assert.equal(notes.length, 1, "Expected one changelog entry for " + tag);
  const scripts = new Map(files.map(name => {
    const source = read("scripts/" + name);
    if (name.startsWith("install.")) assert(source.includes("__CAM_REF__"), "Missing commit placeholder in " + name);
    return [name, Buffer.from(source.replaceAll("__CAM_REF__", commit))];
  }));
  return { notes: "## " + notes[0], scripts };
}

// Only an explicit absence in a successful listing can permit creation.
// A partial draft, a duplicate tag or different bytes must stop the run.
export function verify(tag, bundle, releases, download, requirePublished) {
  const entries = releases.filter(r => r.tag_name === tag);
  if (!entries.length && !requirePublished) return false;
  assert.equal(entries.length, 1, "Expected exactly one release for " + tag);
  const [entry] = entries;
  if (requirePublished) assert.equal(entry.draft, false, "Release is still a draft");
  assert.equal(entry.prerelease, false);
  assert.equal(entry.name, tag);
  assert.equal(normalize(entry.body), normalize(bundle.notes), "Release notes differ");
  assert.deepEqual(entry.assets.map(a => a.name).sort(), files);
  for (const asset of entry.assets) {
    assert.equal(asset.state, "uploaded");
    const bytes = bundle.scripts.get(asset.name);
    assert.equal(asset.size, bytes.length, asset.name);
    assert(bytes.equals(download(asset.id)), "Unexpected contents of " + asset.name);
  }
  return true;
}

function main(mode, tag, commit) {
  const { GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: event, GITHUB_REF: ref } = process.env;
  assert(repo && (event === "workflow_dispatch" || event === "push"));
  assert(mode === "check" || mode === "draft");
  if (event === "push") {
    assert.equal(ref, "refs/tags/" + tag);
    assert.equal(git("rev-parse", "HEAD").trim(), commit);
  } else assert.equal(mode, "check");
  const api = (path, ...args) => run("gh", "api", "repos/" + repo + "/" + path, ...args);
  const get = path => JSON.parse(api(path));
  const bundle = build(tag, commit);
  const entries = () => JSON.parse(api("releases?per_page=100", "--paginate", "--slurp")).flat();
  const download = id => api("releases/assets/" + id, "-H", "Accept: application/octet-stream");
  const exists = verify(tag, bundle, entries(), download, event === "workflow_dispatch");
  assert.equal(get("commits/refs/tags/" + tag).sha, commit, "Tag moved");
  if (mode === "check") {
    const id = mainPassed(repo, commit, get);
    const evidence = id ? "[Three-platform CI](https://github.com/" + repo + "/actions/runs/" + id + ")" : "Running the full test matrix";
    const result = exists ? "Release notes and all four scripts verified" : "Checked files for a new draft";
    const summary = "### " + tag + " at " + commit + "\n\n" + result + ". " + evidence + ".\n";
    console.log(summary);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    appendFileSync(process.env.GITHUB_OUTPUT, `commit=${commit}\ntested=${!!id}\nexists=${exists}\n`);
    return;
  }
  if (exists) return;
  const dir = mkdtempSync(join(tmpdir(), "cam-release-"));
  const notes = join(dir, "notes.md");
  writeFileSync(notes, bundle.notes);
  for (const [name, bytes] of bundle.scripts) writeFileSync(join(dir, name), bytes);
  run("gh", "release", "create", tag, ...files.map(name => join(dir, name)), "--repo", repo,
    "--draft", "--verify-tag", "--title", tag, "--notes-file", notes);
  assert(verify(tag, bundle, entries(), download, false), "Draft unavailable after creation");
}

if (import.meta.main) main(...process.argv.slice(2));
