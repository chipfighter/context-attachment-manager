// Windows only. No endpoint, auth, model, project or plugin-cache overrides.
// Run with node spike/transport/c5-host.ts [--video]
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { engineTestPort } from "../src/proxy-test-ports.ts";
import { sample } from "./astra-clips.ts";
import { systemEnv } from "./v20-replay-host.ts";

const video = process.argv[2] === "--video";
assert(process.platform === "win32" && process.argv.length === (video ? 3 : 2));
const cli = findCodexCli();
assert(cli && isAbsolute(cli) && /codex\.exe$/i.test(cli));
const local = join(import.meta.dirname, "../../local");
mkdirSync(local, { recursive: true });
function tones() {
  const old = sample().data;
  let current = sample().data;
  while (current === old) current = sample().data;
  return [old, current].map(data => Buffer.from(data, "base64"));
}
const originals = video ? (await import("./c5-host-video.ts")).edits() : tones();
for (const enabled of ["0", "1"]) {
  using temp = mkdtempDisposableSync(join(realpathSync.native(local), "cam-c5-"));
  const dir = temp.path, home = join(dir, "home"), data = join(dir, "engine"), scratch = join(dir, "tmp");
  for (const folder of [home, data, scratch]) mkdirSync(folder);
  for (const [i, name] of ["old", "new"].entries())
    writeFileSync(join(dir, name + (video ? ".mp4" : ".wav")), originals[i]);
  const blocked = "http://127.0.0.1:1", port = String(await engineTestPort("media"));
  const child = spawnSync(process.execPath, [join(import.meta.dirname, "c5-host-trial.ts"), "--port", port, "--stay"], {
    cwd: dir, windowsHide: true, encoding: "utf8", timeout: 80_000,
    env: { ...systemEnv(), CODEX_CLI_PATH: cli, CODEX_HOME: home, CODEX_SQLITE_HOME: home,
      CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1", CAM_ENGINE_PORT: port, CAM_DATA_DIR: data, CAM_AUDIO_WS: enabled,
      ...(video && { CAM_VIDEO_TRIAL: "1" }),
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: scratch, TMP: scratch, TMPDIR: scratch,
      GEMINI_HOME: join(dir,"gemini"), CLAUDE_CONFIG_DIR: join(dir,"claude"),
      HTTP_PROXY: blocked, HTTPS_PROXY: blocked, ALL_PROXY: blocked, NO_PROXY: "localhost,127.0.0.1" },
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw Error(child.stdout + child.stderr);
  const result = JSON.parse(child.stdout.trim().split(/\r?\n/).at(-1)!);
  assert(result.delta === (enabled === "1"));
  console.log(JSON.stringify(result));
}
