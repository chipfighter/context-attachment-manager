// Offline CLI probe. Add --audio-http to exercise the managed WS routing
// callback with a synthetic dynamic tool and no marketplace installation.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { sample } from "./astra-clips.ts";
import { systemEnv } from "./v20-replay-host.ts";

export function runOffline(plugin = false) {
  const audio = import.meta.main && process.argv[2] === "--audio-http";
  assert.equal(process.argv.length, audio ? 3 : 2, "Unexpected arguments");
  const cli = findCodexCli();
  assert(cli && isAbsolute(cli) && !/\.cmd$/i.test(cli), "Installed Codex binary required");
  const wav = Buffer.from(sample().data, "base64");
  const arms = audio ? ["audio-prompt", "audio-http", "audio-reconnect"] :
    plugin ? ["plugin", "plugin-reconnect","plugin-delta"] : ["current", "fallback", "delta"];
  for (const arm of arms) {
    using root = mkdtempDisposableSync(join(tmpdir(), "cam-c1-ws-"));
    const [work, home, data, profile] = ["work", "codex", "cam", "profile"].map(d => join(root.path, d));
    for (const dir of [work, home, data, profile]) mkdirSync(dir);
    writeFileSync(join(profile, "fixture.wav"), wav);
    const blocked = "http://127.0.0.1:1";
    const child = spawnSync(process.execPath, [join(import.meta.dirname, "c1-ws-trial.ts"), arm], {
      cwd: work, windowsHide: true, encoding: "utf8", timeout: 65_000,
      env: { ...systemEnv(), CAM_FIXTURE_CLI: cli, CAM_FIXTURE_ROOT: work, CODEX_CLI_PATH: cli,
        CODEX_HOME: home, CODEX_SQLITE_HOME: home, CAM_DATA_DIR: data, CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1",
        HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile,
        TEMP: profile, TMP: profile, TMPDIR: profile, OPENAI_API_KEY: "sk-test-only-c1",
        HTTP_PROXY: blocked, HTTPS_PROXY: blocked, ALL_PROXY: blocked, NO_PROXY: "localhost,127.0.0.1",
        http_proxy: blocked, https_proxy: blocked, all_proxy: blocked, no_proxy: "localhost,127.0.0.1" },
    });
    if (child.error) throw child.error;
    if (child.status !== 0) throw Error(arm + " failed\n" + child.stdout + child.stderr);
    console.log(child.stdout.trim());
  }
}
if (import.meta.main) runOffline();
