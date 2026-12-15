// Purpose: v0.1-5 — switching Codex between the engine and a direct connection: 启用 writes the settings with a
// backup, 停用 gives back the very same files; only the panel may switch, never the model; and the plugin counts as
// gone only on clear signs (no folder in Codex's cache, or turned off in config.toml).
// Input: a temporary Codex home and data folder; output: Node test assertions only.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { callTool, resetSetupBaseline } from "../../plugin/src/mcp-codex.ts";
import { connectDirectly, pluginGone, useEngine, usesEngine } from "../../plugin/src/adapters/codex/setup.ts";
import * as setup from "../../plugin/src/adapters/codex/setup.ts";
import { enableNoProxy, enableProxy } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { codexPlatform } from "../../plugin/src/adapters/codex/update.ts";
import { sampleSessions, THREAD } from "./testfixtures.ts";

// These tests check the Chinese wording: the language is fixed, so neither the system's language nor one a panel
// reported on this machine decides it (v0.1-14).
process.env.CAM_LANG = "zh";

const CONFIG = 'model = "gpt-6-sol"\n\n[features]\nview_image = true\n\n[plugins."codex-attachment-manager@codex-attachment-manager"]\nenabled = true\n';

function tempHome(t: TestContext): { home: string; data: string } {
  const home = mkdtempSync(join(tmpdir(), "cam-setup-home-"));
  const data = mkdtempSync(join(tmpdir(), "cam-setup-data-"));
  const saved = { CODEX_HOME: process.env.CODEX_HOME, CAM_DATA_DIR: process.env.CAM_DATA_DIR };
  process.env.CODEX_HOME = home;
  process.env.CAM_DATA_DIR = data;
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  });
  return { home, data };
}

// Pause a real writer after it has read its inputs but before it replaces either file.
function afterBackup(t: TestContext, act: () => void) {
  const copy = fs.copyFileSync;
  const hook = t.mock.method(fs, "copyFileSync", (...args: Parameters<typeof copy>) => {
    copy(...args);
    act();
  });
  syncBuiltinESMExports();
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports(); });
}

test("a second engine cannot reroute the same provider switch while the first is writing", (t) => {
  const { home, data } = tempHome(t);
  mkdirSync(join(home, "plugins", "cache", "codex-attachment-manager", "codex-attachment-manager", "1"), { recursive: true });
  writeFileSync(join(home, "config.toml"), CONFIG);
  writeFileSync(join(data, "codex-engine.json"), '{"on":true}');
  const url = new URL("../../plugin/src/adapters/codex/setup.ts", import.meta.url).href;
  let other;
  afterBackup(t, () => {
    const script = `import { keepRouted } from "${url}"; console.log(JSON.stringify(keepRouted(17901, [])))`;
    other = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10000 }));
  });
  assert.deepEqual(setup.keepRouted(17891, []), { rerouted: true });
  assert.deepEqual(other, { rerouted: false });
  assert.equal(readdirSync(join(data, "config-backup")).length, 1);
});

for (const file of ["config.toml", ".env"]) {
  test(`an external edit to ${file} during setup stops both writes`, (t) => {
    const { home } = tempHome(t);
    const config = enableProxy(CONFIG, "http://localhost:17891/backend-api/codex").text;
    const env = enableNoProxy("", "localhost").text;
    writeFileSync(join(home, "config.toml"), config);
    writeFileSync(join(home, ".env"), env);
    afterBackup(t, () => writeFileSync(join(home, file), "edited = true\n"));
    assert.throws(() => connectDirectly(), (error: any) => error.key === "conflict.configChanged");
    assert.equal(setup.readConfig(), file === "config.toml" ? "edited = true\n" : config);
    assert.equal(setup.readEnv(), file === ".env" ? "edited = true\n" : env);
    assert.equal(setup.wantsEngine(), null);
    assert.deepEqual(readdirSync(home).sort(), [".env", "config.toml"]);
  });
}

test("a failed atomic replace leaves the original intact and never uses another writer's temp file", (t) => {
  const { home } = tempHome(t);
  const config = enableProxy(CONFIG, "http://localhost:17891/backend-api/codex").text;
  const { configFile } = setup.codexFiles();
  writeFileSync(configFile, config);
  writeFileSync(configFile + ".cam-tmp", "other writer");
  const rename = fs.renameSync;
  const hook = t.mock.method(fs, "renameSync", (...args: Parameters<typeof rename>) => {
    if (args[1] === configFile) throw new Error("rename refused");
    rename(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports(); });
  assert.throws(() => connectDirectly(), /rename refused/);
  assert.equal(setup.readConfig(), config);
  assert.equal(readFileSync(configFile + ".cam-tmp", "utf8"), "other writer");
  assert.deepEqual(readdirSync(home).sort(), ["config.toml", "config.toml.cam-tmp"]);
});

test("a crashed writer's lock and unfinished .env are reclaimed by the next writer", (t) => {
  const { home } = tempHome(t);
  const env = enableNoProxy("OTHER=1\n", "localhost").text;
  writeFileSync(join(home, ".env"), env);
  const url = new URL("../../plugin/src/adapters/codex/setup.ts", import.meta.url).href;
  const script = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { connectDirectly } from "${url}";
    fs.renameSync = () => process.exit(42);
    syncBuiltinESMExports();
    connectDirectly();
  `;
  assert.throws(() => execFileSync(process.execPath, ["--input-type=module", "-e", script], { timeout: 10000 }), (error: any) => error.status === 42);
  assert.equal(setup.readEnv(), env);
  connectDirectly();
  assert.equal(setup.readEnv(), "OTHER=1\n");
  assert.deepEqual(readdirSync(home), [".env"]);
});

test("a late .env edit is preserved and the first write is rolled back", (t) => {
  tempHome(t);
  const config = enableProxy(CONFIG, "http://localhost:17891/backend-api/codex").text;
  const { configFile, envFile } = setup.codexFiles();
  writeFileSync(configFile, config);
  writeFileSync(envFile, enableNoProxy("", "localhost").text);
  const rename = fs.renameSync;
  const hook = t.mock.method(fs, "renameSync", (...args: Parameters<typeof rename>) => {
    rename(...args);
    if (args[1] === configFile) writeFileSync(envFile, "EDIT=1\n");
  });
  syncBuiltinESMExports();
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports(); });
  assert.throws(() => connectDirectly(), (error: any) => error.key === "conflict.configChanged");
  assert.equal(setup.readConfig(), config);
  assert.equal(setup.readEnv(), "EDIT=1\n");
  assert.equal(setup.wantsEngine(), null);
});

test("a failed marketplace update does not revert a user's later ref", async (t) => {
  const { home } = tempHome(t);
  const { configFile } = setup.codexFiles();
  const original = '[marketplaces.codex-attachment-manager]\nref = "v1.0.0"\n';
  const edited = original.replace("v1.0.0", "my-pin");
  writeFileSync(configFile, original);
  const updating = codexPlatform({ cli: join(home, "missing-cli") }).apply({ tag: "v1.0.1", version: "1.0.1" });
  assert.equal(setup.readConfig(), original.replace("v1.0.0", "v1.0.1"));
  writeFileSync(configFile, edited);
  await assert.rejects(updating, /marketplace upgrade failed/);
  assert.equal(setup.readConfig(), edited);
});

test("disconnect and marketplace updates validate the candidate before backing up or writing", async (t) => {
  const { home, data } = tempHome(t);
  const invalid = enableProxy(CONFIG, "http://localhost:17891/backend-api/codex").text
    + '[marketplaces.codex-attachment-manager]\nref = "v1.0.0"\nref = "v1.1.0"\n';
  writeFileSync(join(home, "config.toml"), invalid);
  const malformed = (error: any) => error.key === "conflict.invalidToml";
  assert.throws(() => connectDirectly(), malformed);
  await assert.rejects(codexPlatform({ cli: join(home, "missing-cli") }).apply({ tag: "v1.0.1", version: "1.0.1" }), malformed);
  assert.equal(setup.readConfig(), invalid);
  assert.deepEqual(readdirSync(data), []);
});

test("a background disconnect rechecks that the plugin is still gone", (t) => {
  const { home } = tempHome(t);
  const config = enableProxy(CONFIG, "http://localhost:17891/backend-api/codex").text;
  writeFileSync(join(home, "config.toml"), config);
  assert.equal(pluginGone(), "removed");
  mkdirSync(join(home, "plugins", "cache", "codex-attachment-manager", "codex-attachment-manager", "1"), { recursive: true });
  assert.equal(setup.connectDirectlyIfGone(), false);
  assert.equal(setup.readConfig(), config);
  writeFileSync(join(home, "config.toml"), config.replace("enabled = true", "enabled = false"));
  assert.equal(setup.connectDirectlyIfGone(), true);
  assert.equal(setup.readConfig(), CONFIG.replace("enabled = true", "enabled = false"));
});

test("启用 points Codex at the engine with a backup first; 停用 gives back the very same files", (t) => {
  const { home, data } = tempHome(t);
  writeFileSync(join(home, "config.toml"), CONFIG);
  writeFileSync(join(home, ".env"), "OTHER=1\n");
  useEngine(17891);
  assert.equal(usesEngine(), true);
  assert.match(readFileSync(join(home, "config.toml"), "utf8"), /^# >>> codex-attachment-manager[^\n]*\nopenai_base_url = "http:\/\/localhost:17891\/backend-api\/codex"/);
  assert.equal(readdirSync(join(data, "config-backup")).length, 1, "config.toml was copied before the change");
  connectDirectly();
  assert.equal(usesEngine(), false);
  assert.equal(readFileSync(join(home, "config.toml"), "utf8"), CONFIG);
  assert.equal(readFileSync(join(home, ".env"), "utf8"), "OTHER=1\n");
  assert.equal(existsSync(join(home, "config.toml.cam-tmp")), false, "no temporary file is left behind");
});

test("only the panel may switch the setting; a call from the model is refused; switching back needs no restart", (t) => {
  const { home } = tempHome(t);
  writeFileSync(join(home, "config.toml"), CONFIG);
  resetSetupBaseline();
  const { sessionsDir } = sampleSessions();
  const panelMeta = { threadId: THREAD };
  const modelMeta = { "x-codex-turn-metadata": { thread_id: THREAD, turn_id: "t9" } };
  assert.throws(() => callTool("cam_setup", { enable: true }, modelMeta, sessionsDir), /只有用户能启用或停用/);
  assert.equal(usesEngine(), false);
  const on = callTool("cam_setup", { enable: true }, panelMeta, sessionsDir).structuredContent;
  assert.deepEqual(on.setup, { usesEngine: true, changed: "enabled" });
  assert.equal(on.totals.images, 3, "the panel state comes along");
  const off = callTool("cam_setup", { enable: false }, panelMeta, sessionsDir).structuredContent;
  assert.deepEqual(off.setup, { usesEngine: false, changed: null }, "back to what Codex loaded: no restart due");
  // Starting from a Codex that goes through the engine, 停用插件 is what waits for the restart.
  useEngine(17891);
  resetSetupBaseline();
  assert.deepEqual(callTool("cam_setup", { enable: false }, panelMeta, sessionsDir).structuredContent.setup, { usesEngine: false, changed: "disabled" });
  assert.equal(readFileSync(join(home, "config.toml"), "utf8"), CONFIG);
});

test("the plugin counts as gone only when its cache folder is missing or config.toml turns it off", (t) => {
  const { home } = tempHome(t);
  writeFileSync(join(home, "config.toml"), CONFIG);
  assert.equal(pluginGone(), "removed");
  mkdirSync(join(home, "plugins", "cache", "codex-attachment-manager", "codex-attachment-manager", "0.1.0"), { recursive: true });
  assert.equal(pluginGone(), null);
  writeFileSync(join(home, "config.toml"), CONFIG.replace("enabled = true", "enabled = false"));
  assert.equal(pluginGone(), "disabled");
  writeFileSync(join(home, "config.toml"), 'model = "gpt-6-sol"\n');
  assert.equal(pluginGone(), null, "an entry written some other way is not taken as a removal");
});

test("custom provider setup persists its target before pointing Codex at the local route", (t) => {
  const { home, data } = tempHome(t);
  const original = 'model_provider = "relay"\n[model_providers.relay]\nbase_url = "https://relay.example:8443/prefix/v1"\nenv_key = "RELAY_API_KEY"\nwire_api = "responses"\n';
  writeFileSync(join(home, "config.toml"), original);
  useEngine(17891);
  const installed = readFileSync(join(home, "config.toml"), "utf8");
  assert.match(installed, /^base_url = "http:\/\/localhost:17892\/__cam\/routes\/[a-zA-Z0-9_-]+"$/m);
  const routes = join(data, "routes");
  assert.equal(existsSync(routes), true, "the upstream binding is already persisted when the config is written");
  const records = readdirSync(routes).filter((file) => file.endsWith(".json")).map((file) => JSON.parse(readFileSync(join(routes, file), "utf8")));
  assert.ok(records.some((record) => record.platform === "codex" && record.baseUrl === "https://relay.example:8443/prefix/v1"));
  assert.equal(useEngine(17891).configChanged, false);
  connectDirectly();
  assert.equal(readFileSync(join(home, "config.toml"), "utf8"), original);
});

test("unsupported provider syntax leaves config and env unchanged and creates no backup", (t) => {
  const { home, data } = tempHome(t);
  for (const original of [
    'openai_base_url = """https://relay.example/v1"""\n',
    'model_provider = "relay"\nmodel_providers = { relay = { base_url = "https://relay.example/v1", name = "Relay" } }\n',
  ]) {
    writeFileSync(join(home, "config.toml"), original);
    writeFileSync(join(home, ".env"), "OTHER=unchanged\n");
    assert.throws(() => useEngine(17891), (error: any) => error.key === "conflict.endpointSyntax");
    assert.equal(readFileSync(join(home, "config.toml"), "utf8"), original);
    assert.equal(readFileSync(join(home, ".env"), "utf8"), "OTHER=unchanged\n");
    assert.equal(existsSync(join(data, "config-backup")), false);
    assert.equal(existsSync(join(data, "routes")), false);
  }
});

test("setup rejects a provider pointing back at the engine on any path without changing files", (t) => {
  const { home, data } = tempHome(t);
  for (const target of ["http://localhost:17891/v1", "http://127.0.0.1:17891/other", "http://[::1]:17891/api", "https://localhost:17891/prefix", "http://localhost:17892/v1"]) {
    const original = `[model_providers.relay]\nbase_url = "${target}"\n`;
    writeFileSync(join(home, "config.toml"), original);
    assert.throws(() => useEngine(17891), (error: any) => error.key === "conflict.proxyLoop");
    assert.equal(readFileSync(join(home, "config.toml"), "utf8"), original);
    assert.equal(existsSync(join(data, "config-backup")), false);
    assert.equal(existsSync(join(data, "routes")), false);
  }
});

test("engine preflight plans custom routes without writing config, route records or backups", (t) => {
  const { home, data } = tempHome(t);
  const original = 'openai_base_url = "https://relay.example:8443/prefix/v1"\n';
  writeFileSync(join(home, "config.toml"), original);
  writeFileSync(join(home, ".env"), "OTHER=unchanged\n");
  const plan = setup.planEngine(17891);
  assert.equal(plan.configChanged, true);
  assert.match(plan.configText, /^openai_base_url = "http:\/\/localhost:17892\/__cam\/routes\/0{32}"$/m);
  assert.equal(readFileSync(join(home, "config.toml"), "utf8"), original);
  assert.equal(readFileSync(join(home, ".env"), "utf8"), "OTHER=unchanged\n");
  assert.deepEqual(readdirSync(data), []);
});

test("engine preflight rejects unsafe configuration without creating route data", (t) => {
  const { home, data } = tempHome(t);
  for (const [original, key] of [
    ['openai_base_url = """https://relay.example/v1"""\n', "conflict.endpointSyntax"],
    ['openai_base_url = "http://localhost:17891/v1"\n', "conflict.proxyLoop"],
  ]) {
    writeFileSync(join(home, "config.toml"), original);
    assert.throws(() => setup.planEngine(17891), (error: any) => error.key === key);
    assert.equal(readFileSync(join(home, "config.toml"), "utf8"), original);
    assert.deepEqual(readdirSync(data), []);
  }
});

// v0.11 (user 2026-11-02): a provider switcher (cc-switch) may rewrite config.toml; the engine routes Codex again,
// to the provider the switch picked, as long as the user wants the engine.
test("v0.11: after a provider switch rewrote config.toml, Codex goes through the engine again, to the new provider", (t) => {
  const { home } = tempHome(t);
  mkdirSync(join(home, "plugins", "cache", "codex-attachment-manager", "codex-attachment-manager", "0.11.0"), { recursive: true });
  writeFileSync(join(home, "config.toml"), CONFIG);
  useEngine(17891);
  assert.equal(setup.wantsEngine(), true);
  const recent: number[] = [];
  assert.deepEqual(setup.keepRouted(17891, recent), { rerouted: false }, "nothing to do while routed");
  // The switch: our lines gone, its provider in.
  const switched = readFileSync(join(home, "config.toml"), "utf8").split("\n").filter((line) => !line.startsWith("# >>>") && !line.startsWith("openai_base_url")).join("\n")
    + '\nmodel_provider = "custom"\n[model_providers.custom]\nname = "custom"\nbase_url = "https://picked.example/v1"\n';
  writeFileSync(join(home, "config.toml"), switched);
  assert.equal(setup.keepRouted(17891, recent).rerouted, true);
  const now = readFileSync(join(home, "config.toml"), "utf8");
  assert.match(now, /base_url = "http:\/\/localhost:17892\/__cam\/routes\/[0-9a-f]{32}"/);
  assert.ok(now.includes("https://picked.example/v1"), "the picked provider is kept as the route's destination");
  connectDirectly();
  assert.equal(setup.wantsEngine(), false);
  writeFileSync(join(home, "config.toml"), switched);
  assert.equal(setup.keepRouted(17891, recent).rerouted, false, "disabled by the user: left alone");
});
