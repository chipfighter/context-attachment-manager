// Exercise the commands people copy from INSTALL.md with synthetic credentials only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { detectPlatform } from "../../plugin/src/platforms.ts";

const root = new URL("../../", import.meta.url);
const guide = readFileSync(new URL("INSTALL.md", root), "utf8");
const section = guide.split("### Find the agent")[1].split("## Codex")[0];
const windows = process.platform === "win32";
const snippets = [...section.matchAll(/^```(powershell|sh)\r?\n([\s\S]*?)\r?\n```/gm)]
  .filter(([, shell]) => shell === (windows ? "powershell" : "sh"))
  .map(([, , source]) => source.replaceAll("\r\n", "\n"));

function check(source: string, signals: NodeJS.ProcessEnv) {
  const env = {
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    CODEX_MCP_NODE_PATH: process.execPath,
    OPENAI_API_KEY: "fake-unrelated-secret",
    HERMES_HOME: "fake-private-directory",
    DSH_PROFILE: "fake-private-profile",
    ...signals,
  };
  const result = spawnSync(windows ? "powershell.exe" : "sh",
    windows ? ["-NoProfile", "-NonInteractive", "-Command", source] : ["-c", source],
    { cwd: root, env, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.trim(), detectPlatform(env).platform ?? "", Object.keys(signals).join(", "));
}

test("INSTALL filters cam detect, including next commands containing private settings", () => {
  assert.equal(snippets.length, 2);
  assert.match(snippets[0], /cam(?:\.cmd)? detect/);
  check(snippets[0], { HERMES_SESSION_KEY: "fake-session-key" });
  check(snippets[0], { DSH_SHELL: "1" });
  check(snippets[0], { CODEX_THREAD_ID: "fake-id", CLAUDECODE: "1" });
});

test("INSTALL without CAM or Node prints just one confirmed platform or nothing", () => {
  const cases: NodeJS.ProcessEnv[] = [
    {}, { CODEX_THREAD_ID: "fake-thread" }, { CLAUDECODE: "1" }, { CLAUDECODE: "1", CODEX_THREAD_ID: "fake-thread" },
    { CODEBUDDY: "1" }, { CODEBUDDY: "1", WORKBUDDY_TOKEN: "fake-token" }, { CODEBUDDY: "1", CODEBUDDY_NODE_BIN: "/WorkBuddy/bin" },
    { OPENCODE: "1" }, { GEMINI_CLI: "1" }, { PI_SESSION_ID: "fake-session" }, { PI_PROVIDER: "fake-provider" }, { DSH_SHELL: "1" },
    { HERMES_SESSION_ID: "fake-id" }, { HERMES_SESSION_KEY: "fake-key" }, { HERMES_INTERACTIVE: "1" },
    { QWEN_CODE: "1" }, { CLINE_ACTIVE: "true" }, { CLINE_ACTIVE: "TRUE" }, { KILO: "1" }, { GOOSE_TERMINAL: "1" },
  ];
  for (const signals of cases) check(snippets[1], signals);
});
