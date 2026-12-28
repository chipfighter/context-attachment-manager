import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, toNamespacedPath } from "node:path";
import test, { type TestContext } from "node:test";
import { MARKETPLACE, PLUGIN, PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { installLocalMarketplace, pinInstalledMarketplace } from "../../plugin/src/adapters/codex/local-marketplace.ts";
import { readMarketplaceSource } from "../../plugin/src/adapters/codex/update.ts";

const version = "0.22.0-preview.4";
const catalog = join(".agents", "plugins", "marketplace.json");
const manifest = join(".codex-plugin", "plugin.json");
const unexpected = () => assert.fail("unexpected Codex command");

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "cam-source-"));
  const repo = join(root, "work tree"), home = join(root, "codex"), data = join(root, "data");
  const cache = join(home, "plugins", "cache", MARKETPLACE, PLUGIN);
  const config = join(home, "config.toml"), plugin = join(repo, "plugin");
  const old = { CODEX_HOME: process.env.CODEX_HOME, CAM_DATA_DIR: process.env.CAM_DATA_DIR };
  process.env.CODEX_HOME = home;
  process.env.CAM_DATA_DIR = data;
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  mkdirSync(home);
  mkdirSync(dirname(join(repo, catalog)), { recursive: true });
  writeFileSync(join(repo, ".git"), "gitdir: another-place");
  writeFileSync(join(repo, catalog), JSON.stringify({ name: MARKETPLACE, plugins: [{ name: PLUGIN, source: { source: "local", path: "./plugin" } }] }));
  mkdirSync(dirname(join(plugin, manifest)), { recursive: true });
  const setVersion = (value: string) => writeFileSync(join(plugin, manifest), JSON.stringify({ name: PLUGIN, version: value }));
  setVersion(version);
  writeFileSync(join(plugin, "panel.html"), "first");
  for (const file of [".mcp.json", "src/plugin-server.ts", "src/cam.ts", "scripts/launch", "scripts/launch.cmd"]) {
    mkdirSync(dirname(join(plugin, file)), { recursive: true });
    writeFileSync(join(plugin, file), "fixture");
  }
  const text = (source: string, type = "local") => [
    '# user preferences', '[marketplaces.other]', 'source = "mine"', '[marketplaces."' + MARKETPLACE + '"] # CAM',
    'source_type = "' + type + '"', 'source = ' + JSON.stringify(source) + " # preserve", '[plugins."' + PLUGIN_ID + '"]', "enabled = true",
  ].join("\r\n");
  const read = () => readFileSync(config, "utf8");
  const source = () => readMarketplaceSource(read(), MARKETPLACE)!;
  return { repo, home, data, cache, config, plugin, setVersion, text, source, read };
}

test("a Git worktree installs only the marketplace and plugin, isolated from later checkout edits", t => {
  const f = fixture(t);
  writeFileSync(join(f.repo, "private.txt"), "not packaged");
  const calls: string[][] = [];
  const install = installLocalMarketplace(f.repo, version, args => {
    calls.push(args);
    if (args[1] === "marketplace") writeFileSync(f.config, f.text(args[3]));
    else cpSync(join(f.source(), "plugin"), join(f.cache, version), { recursive: true });
  });
  const root = f.source();
  assert.equal(install.reuse, false);
  assert.deepEqual(calls, [["plugin", "marketplace", "add", root], ["plugin", "add", PLUGIN_ID]]);
  assert.deepEqual(readdirSync(root).sort(), [".agents", "plugin"]);
  assert.ok(root.startsWith(join(f.data, "codex-marketplaces")));
  assert.equal(installLocalMarketplace(f.repo, version, unexpected).reuse, true);
  assert.equal(f.source(), root);
  f.setVersion("0.21.3");
  assert.equal(JSON.parse(readFileSync(join(root, "plugin", manifest), "utf8")).version, version);
  assert.throws(() => installLocalMarketplace(f.repo, "0.21.3", unexpected), /newer CAM/);
});

test("an equivalent checkout migration preserves comments and all other settings and skips Codex", t => {
  const f = fixture(t);
  rmSync(join(f.repo, ".git"));
  mkdirSync(join(f.repo, ".git"));
  const path = toNamespacedPath(f.repo);
  const before = f.text(path);
  writeFileSync(f.config, before);
  cpSync(f.plugin, join(f.cache, version), { recursive: true });
  assert.equal(installLocalMarketplace(f.repo, version, unexpected).reuse, true);
  assert.equal(f.read(), before.replace(JSON.stringify(path), "'" + f.source() + "'"));
  const backups = join(f.data, "config-backup");
  assert.equal(readFileSync(join(backups, readdirSync(backups)[0]), "utf8"), before);
  assert.ok(!existsSync(join(f.home, ".env")));
});

test("standalone migration pins the installed copy when the worktree has moved on", t => {
  const f = fixture(t);
  writeFileSync(f.config, f.text(f.repo));
  cpSync(f.plugin, join(f.cache, version), { recursive: true });
  f.setVersion("0.22.0-preview.5");
  writeFileSync(join(f.plugin, "panel.html"), "changed");
  const target = pinInstalledMarketplace(f.repo, version);
  assert.equal(f.source(), target);
  assert.equal(readFileSync(join(target, "plugin", "panel.html"), "utf8"), "first");
  assert.equal(JSON.parse(readFileSync(join(target, "plugin", manifest), "utf8")).version, version);
});

test("a partially cleaned cache and a modified snapshot are never trusted", t => {
  const f = fixture(t);
  writeFileSync(f.config, f.text(f.repo));
  const installed = join(f.cache, version);
  cpSync(f.plugin, installed, { recursive: true });
  rmSync(join(installed, "src", "plugin-server.ts"));
  assert.throws(() => pinInstalledMarketplace(f.repo, version), /incomplete/);
  assert.equal(f.source(), f.repo);
  cpSync(f.plugin, installed, { recursive: true });
  const target = pinInstalledMarketplace(f.repo, version);
  writeFileSync(join(target, "plugin", "panel.html"), "modified");
  assert.throws(() => installLocalMarketplace(f.repo, version, unexpected), /incomplete/);
  assert.equal(readFileSync(join(installed, "panel.html"), "utf8"), "first");
});

test("an upgrade protects previous versions before any CLI work and rolls back a failed reinstall", t => {
  const f = fixture(t);
  writeFileSync(f.config, f.text(f.repo));
  const old = join(f.cache, version);
  cpSync(f.plugin, old, { recursive: true });
  const original = pinInstalledMarketplace(f.repo, version);
  const next = "0.22.0-preview.10";
  f.setVersion(next);
  installLocalMarketplace(f.repo, next, args => {
    assert.deepEqual(args, ["plugin", "add", PLUGIN_ID]);
    rmSync(old, { recursive: true });
    cpSync(join(f.source(), "plugin"), join(f.cache, next), { recursive: true });
  });
  assert.equal(readFileSync(join(old, "panel.html"), "utf8"), "first");
  assert.notEqual(f.source(), original);
  const working = f.source();
  writeFileSync(join(f.plugin, "panel.html"), "new build");
  assert.throws(() => installLocalMarketplace(f.repo, next, () => {
    assert.notEqual(f.source(), working);
    rmSync(join(f.cache, next, "panel.html"));
    throw new Error("file locked");
  }), /file locked/);
  assert.equal(f.source(), working);
  assert.equal(readFileSync(join(f.cache, next, "panel.html"), "utf8"), "first");
});

test("other checkouts, Git registrations, active local overrides and unsafe TOML are left intact", t => {
  const f = fixture(t);
  for (const before of [f.text(f.repo, "git"), f.text(f.repo + "-other"), f.text(f.repo).replace("source = " + JSON.stringify(f.repo), '"source" = ' + JSON.stringify(f.repo))]) {
    writeFileSync(f.config, before);
    assert.throws(() => installLocalMarketplace(f.repo, version, unexpected), /marketplace source/);
    assert.equal(f.read(), before);
  }
  mkdirSync(join(f.cache, "local"), { recursive: true });
  writeFileSync(f.config, f.text(f.repo));
  assert.throws(() => installLocalMarketplace(f.repo, version, unexpected), /isolated CODEX_HOME/);
  assert.equal(f.source(), f.repo);
});
