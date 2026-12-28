// node spike/src/review-codex-probe.ts --offline [zh|en]
// --online zh OR --online en requires a dedicated signed-in subscription
// profile at CAM_REVIEW_CODEX_HOME. Verify auto-recharge is disabled first.
// Local app-server + source MCP + production HTTP engine. Only the upstream
// and the missing creator identity of the offline CLI are simulated.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { systemEnv } from "../transport/v20-replay-host.ts";
import { dedicatedHome } from "./review-codex-probe-profile.ts";

const [mode, lang, ...extra] = process.argv.slice(2);
const live = mode === "--online";
assert((mode === "--offline" || live && process.platform === "win32") && !extra.length &&
  (!live && lang === undefined || lang === "zh" || lang === "en"), "Use --offline [zh|en] or --online <zh|en>");
const folder = join(import.meta.dirname, "../../local/review-live-codex");
const history = join(folder, "archived.txt");
const profile = live ? dedicatedHome(process.env.CAM_REVIEW_CODEX_HOME,
  [codexHome(), join(homedir(), ".codex"), ...[process.env.USERPROFILE, process.env.HOME].flatMap(
    p => p ? [join(p, ".codex")] : [])],
  new Set(existsSync(history) ? readFileSync(history, "utf8").split(/\r?\n/) : [])) : undefined;
mkdirSync(folder, { recursive: true });
const blocked = "http://127.0.0.1:1";
let failed = false;
for (const language of lang ? [lang] : ["zh", "en"]) {
  const dir = mkdtempSync(join(realpathSync.native(folder), "run-"));
  const home = join(dir, "home"), tmp = join(dir, "tmp"), port = String(randomInt(22000, 40000));
  for (const name of [home, tmp, join(dir, "project"), join(dir, "mirror"), join(dir, "sqlite")]) mkdirSync(name);
  const child = spawnSync(process.execPath, [join(import.meta.dirname, "review-codex-probe-host.ts"),
    mode, "--port", port, "--stay", "--force-http"], {
    windowsHide: true, cwd: dir, stdio: "inherit", timeout: live ? 1_200_000 : 210_000,
    env: { ...systemEnv(), CODEX_HOME: join(dir, "mirror"), CODEX_SQLITE_HOME: join(dir, "sqlite"), CAM_DATA_DIR: join(dir, "engine"),
      CAM_LANG: language, CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CAM_ENGINE_PORT: port,
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: tmp, TEMP: tmp, TMPDIR: tmp,
      ...(live ? { CAM_REVIEW_PROFILE: profile } :
        { HTTP_PROXY: blocked, HTTPS_PROXY: blocked, ALL_PROXY: blocked }), NO_PROXY: "localhost,127.0.0.1",
    },
  });
  if (child.error) throw child.error;
  if (child.status !== 0) failed = true;
}
if (failed) process.exitCode = 1;
