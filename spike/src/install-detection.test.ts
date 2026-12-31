// Exercise the commands people copy from INSTALL.md with synthetic credentials only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { promisify } from "node:util";
import { detectPlatform } from "../../plugin/src/platforms.ts";

const execFileAsync = promisify(execFile);
const root = new URL("../../", import.meta.url);
const guide = readFileSync(new URL("INSTALL.md", root), "utf8");
const section = guide.split("### Find the agent")[1].split("## Codex")[0];
const windows = process.platform === "win32";
const snippets = [...section.matchAll(/^```(powershell|sh)\r?\n([\s\S]*?)\r?\n```/gm)]
  .filter(([, shell]) => shell === (windows ? "powershell" : "sh"))
  .map(([, , source]) => source.replaceAll("\r\n", "\n"));

function baseEnv(signals: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...(windows && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    CODEX_MCP_NODE_PATH: process.execPath,
    OPENAI_API_KEY: "fake-unrelated-secret",
    HERMES_HOME: "fake-private-directory",
    DSH_PROFILE: "fake-private-profile",
    ...signals,
  };
}

async function check(source: string, signals: NodeJS.ProcessEnv) {
  const env = baseEnv(signals);
  const { stdout, stderr } = await execFileAsync(
    windows ? "powershell.exe" : "sh",
    windows ? ["-NoProfile", "-NonInteractive", "-Command", source] : ["-c", source],
    { cwd: root, env, encoding: "utf8", windowsHide: true },
  );
  assert.equal(stderr, "");
  assert.equal(stdout.trim(), detectPlatform(env).platform ?? "", Object.keys(signals).join(", "));
}

test("INSTALL filters cam detect, including next commands containing private settings", async () => {
  assert.equal(snippets.length, 2);
  assert.match(snippets[0], /cam(?:\.cmd)? detect/);
  await Promise.all([
    check(snippets[0], { HERMES_SESSION_KEY: "fake-session-key" }),
    check(snippets[0], { DSH_SHELL: "1" }),
    check(snippets[0], { CODEX_THREAD_ID: "fake-id", CLAUDECODE: "1" }),
  ]);
});

test("INSTALL without CAM or Node prints just one confirmed platform or nothing", async () => {
  const cases: NodeJS.ProcessEnv[] = [
    {}, { CODEX_THREAD_ID: "fake-thread" }, { CLAUDECODE: "1" }, { CLAUDECODE: "1", CODEX_THREAD_ID: "fake-thread" },
    { CODEBUDDY: "1" }, { CODEBUDDY: "1", WORKBUDDY_TOKEN: "fake-token" }, { CODEBUDDY: "1", CODEBUDDY_NODE_BIN: "/WorkBuddy/bin" },
    { OPENCODE: "1" }, { GEMINI_CLI: "1" }, { PI_SESSION_ID: "fake-session" }, { PI_PROVIDER: "fake-provider" }, { DSH_SHELL: "1" },
    { HERMES_SESSION_ID: "fake-id" }, { HERMES_SESSION_KEY: "fake-key" }, { HERMES_INTERACTIVE: "1" },
    { QWEN_CODE: "1" }, { CLINE_ACTIVE: "true" }, { CLINE_ACTIVE: "TRUE" }, { KILO: "1" }, { GOOSE_TERMINAL: "1" },
  ];
  if (!windows) {
    await Promise.all(cases.map((signals) => check(snippets[1], signals)));
    return;
  }
  // Execute the verbatim INSTALL.md PowerShell snippet across all 20 env sets inside
  // one Windows PowerShell process instead of spawning powershell.exe 20 times.
  const allKeys = [...new Set(cases.flatMap((c) => Object.keys(c)))];
  const runner = [
    "$ErrorActionPreference = 'Stop'",
    "$cases = $env:CAM_CASES_JSON | ConvertFrom-Json",
    "$keys = $env:CAM_CLEAR_KEYS -split ','",
    "$results = @()",
    "foreach ($c in $cases) {",
    "  foreach ($k in $keys) { Remove-Item -Path ('Env:' + $k) -ErrorAction SilentlyContinue }",
    "  foreach ($p in $c.PSObject.Properties) { Set-Item -Path ('Env:' + $p.Name) -Value ([string]$p.Value) }",
    "  $out = (" + snippets[1] + " | Out-String).Trim()",
    "  $results += $out",
    "}",
    "ConvertTo-Json -InputObject $results -Compress",
  ].join("\n");
  const { stdout, stderr } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", runner],
    {
      cwd: root,
      env: { ...baseEnv({}), CAM_CASES_JSON: JSON.stringify(cases), CAM_CLEAR_KEYS: allKeys.join(",") },
      encoding: "utf8",
      windowsHide: true,
    },
  );
  assert.equal(stderr, "");
  const actual: string[] = JSON.parse(stdout.trim());
  assert.equal(actual.length, cases.length);
  cases.forEach((signals, i) => {
    assert.equal(actual[i], detectPlatform(baseEnv(signals)).platform ?? "", Object.keys(signals).join(", "));
  });
});
