// Exercise the standalone recovery script with the exact blocks emitted by the installer.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { planInstall } from "../../plugin/src/adapters/codex/install.ts";
import { routeBaseUrl, validateBaseUrl } from "../../plugin/src/core/routes.ts";

const windows = process.platform === "win32";
const script = join(import.meta.dirname, "..", "..", "scripts", windows ? "uninstall.ps1" : "uninstall.sh");
const userEnv = "KEEP=example\r\n";

function install(configText: string) {
  const port = 17891;
  let id = 0;
  return planInstall({
    configText, envText: userEnv, port,
    env: { httpProxy: "http://proxy.example:8080", noProxy: null },
    routeBaseUrl: (url) => {
      validateBaseUrl(url, port);
      return routeBaseUrl(port, (++id).toString(16).padStart(32, "0"));
    },
  });
}

function uninstall(t: TestContext, installed: ReturnType<typeof install>) {
  const home = mkdtempSync(join(tmpdir(), "cam recovery-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const codex = join(home, ".codex");
  const data = join(home, "data");
  const config = join(codex, "config.toml");
  const dotenv = join(codex, ".env");
  const cli = join(home, windows ? "codex.cmd" : "codex");
  mkdirSync(codex);
  writeFileSync(config, installed.configText);
  writeFileSync(dotenv, installed.envText!);
  writeFileSync(cli, windows ? '@echo off\r\n>>"%CODEX_HOME%\\calls" echo %*\r\n'
    : '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CODEX_HOME/calls"\n', { mode: 0o700 });
  if (!windows) accessSync(cli, constants.X_OK); // Never fall back to a real Codex CLI on a noexec volume.
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_DATA_HOME: home,
    CODEX_HOME: codex, CAM_DATA_DIR: data, CODEX_CLI_PATH: cli, LC_ALL: "C",
  };
  const result = spawnSync(windows ? "powershell.exe" : "sh",
    windows ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script] : [script],
    { cwd: home, env, windowsHide: true, encoding: "utf8", timeout: 30000 });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const output = result.stdout + result.stderr;
  const calls = join(codex, "calls");
  return {
    status: result.status, output, config: readFileSync(config, "utf8"), dotenv: readFileSync(dotenv, "utf8"),
    calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split(/\r?\n/) : [],
    backups: join(data, "config-backup"),
  };
}

function checkRecovery(t: TestContext, installed: ReturnType<typeof install>, expected: string) {
  const result = uninstall(t, installed);
  assert.equal(result.status, 0, result.output);
  assert.equal(result.config, expected);
  assert.equal(result.dotenv, userEnv);
  const backups = readdirSync(result.backups);
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(result.backups, backups[0]), "utf8"), installed.configText);
  assert.deepEqual(result.calls, [
    "plugin remove codex-attachment-manager@codex-attachment-manager",
    "plugin marketplace remove codex-attachment-manager",
  ]);
}

test("standalone uninstall restores the default endpoint and the user's features", (t) => {
  const config = 'model = "example"\n[features]\nview_image = true\n';
  const installed = install(config);
  assert.match(installed.configText, /\/backend-api\/codex/);
  checkRecovery(t, installed, config);
});

test("standalone uninstall preserves padding in an accepted upstream URL", (t) => {
  const config = 'openai_base_url = " https://relay.example/v1 " # keep padding\n'
    + 'instructions = """\nbase_url = "http://localhost:17892/__cam/routes/example/"\n"""\n';
  checkRecovery(t, install(config), config);
});

test("standalone uninstall restores custom URLs, quotes, comments and line endings byte for byte", (t) => {
  const config = '\uFEFFopenai_base_url\t= "https://top.example/v1?a=%23\\u0026b=2"  # "原样" C:\\tmp\r\n'
    + "model_providers.'relay.one'.base_url = 'https://relay.example/v1' # one\n"
    + '[model_providers."relay.two"]\r\n'
    + "  base_url='https://other.example/%22v2%22'\t# two";
  const installed = install(config);
  assert.equal(installed.configText.match(/^# managed: /gm)?.length, 3);
  checkRecovery(t, installed, config);
});

test("standalone uninstall keeps replacements for both the default and a routed provider", (t) => {
  const header = "model_provider = 'relay'\n[model_providers.relay]\n";
  const installed = install(header + 'base_url = "https://old.example/v1"\n');
  const top = "openai_base_url = 'https://new.example/v1' # new default";
  const provider = '# new provider\nbase_url = "https://new.example/v2"';
  installed.configText = installed.configText.replace(/^openai_base_url = .*$/m, top).replace(/^base_url = .*$/m, provider);
  checkRecovery(t, installed, top + "\n\n" + header + provider + "\n");
});

for (const [damage, corrupt] of [
  ["truncated original metadata", (s: string) => s.replace(/^# original: .*$/m, '# original: "truncated')],
  ["mismatched local route ID", (s: string) => s.replace(/^# managed: .*$/m, line => line.replace(/0{31}1/, "f".repeat(32)))],
  ["truncated local route IDs", (s: string) => s.replaceAll(/0{31}1/g, "1234")],
  ["edited route suffix", (s: string) => s.replace(/^openai_base_url = .*$/m, line => line.replace(/0{31}1/, "$&/"))],
  ["route moved outside its block", (s: string) => s.replace(/^(openai_base_url = .*\n)(# <<< .*\n)/m, "$2$1")],
] as const) {
  test(`standalone uninstall stops before writes or CLI removal on ${damage}`, (t) => {
    const installed = install("openai_base_url = 'https://relay.example/v1'\n");
    const damaged = corrupt(installed.configText);
    assert.notEqual(damaged, installed.configText);
    const result = uninstall(t, { ...installed, configText: damaged });
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, /config\.toml|metadata|CAM block/i);
    assert.doesNotMatch(result.output, /connects directly again|Done\. Restart Codex|were removed|removed the managed/i);
    assert.equal(result.config, damaged);
    assert.equal(result.dotenv, installed.envText);
    assert.deepEqual(result.calls, []);
  });
}
