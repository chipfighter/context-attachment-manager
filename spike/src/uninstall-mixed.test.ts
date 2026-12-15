// Emergency removal must work without a working plugin, even when two writers used different line endings.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const begin = "# >>> codex-attachment-manager: managed proxy setting, remove it with the tool >>>";
const end = "# <<< codex-attachment-manager <<<";
const block = (setting: string, eol: string) => [begin, setting, end, "", ""].join(eol);

test("emergency uninstall removes both LF and CRLF blocks, preserving mixed user settings and the original backup", (t) => {
  const home = mkdtempSync(join(tmpdir(), "cam-uninstall-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const data = join(home, "data");
  const windows = process.platform === "win32";
  const cli = join(home, windows ? "stub.cmd" : "stub");
  writeFileSync(cli, windows ? '@echo off\r\n>>"%CODEX_HOME%\\calls" echo %*\r\n' : '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CODEX_HOME/calls"\n', { mode: 0o700 });
  const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, CODEX_HOME: home, CAM_DATA_DIR: data, CODEX_CLI_PATH: cli, LC_ALL: "C" };
  const script = join(import.meta.dirname, "..", "..", "scripts", windows ? "uninstall.ps1" : "uninstall.sh");
  const config = join(home, "config.toml");
  const dotenv = join(home, ".env");
  const user = 'model = "example"\n[features]\r\nview_image = true\n';
  const original = "\uFEFF" + block('openai_base_url = "http://localhost:17891/backend-api/codex"', "\r\n")
    + block('openai_base_url = "http://localhost:17901/backend-api/codex"', "\n") + user;
  const other = "FIRST=one\r\nSECOND=two\n";
  writeFileSync(config, original);
  writeFileSync(dotenv, block("NO_PROXY=localhost", "\n") + block("NO_PROXY=127.0.0.1", "\r\n") + other);
  if (windows) execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], { env, windowsHide: true });
  else execFileSync("sh", [script], { env });
  assert.equal(readFileSync(config, "utf8"), "\uFEFF" + user);
  assert.equal(readFileSync(dotenv, "utf8"), other);
  const backups = join(data, "config-backup");
  const files = readdirSync(backups);
  assert.equal(files.length, 1);
  assert.equal(readFileSync(join(backups, files[0]), "utf8"), original);
  assert.deepEqual(readFileSync(join(home, "calls"), "utf8").trim().split(/\r?\n/), [
    "plugin remove codex-attachment-manager@codex-attachment-manager",
    "plugin marketplace remove codex-attachment-manager",
  ]);
});
