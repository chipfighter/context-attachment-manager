// Purpose: v0.11 — installing on a platform that uses the core alone (docs/history/v0.11/plan.md 3.8): which platform a shell
// runs in, what `cam connect --apply` writes to the platform's settings and what `cam disconnect` puts back, and what
// each platform's entry reads from its settings.
// Input: temporary folders and environments. Output: test results.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  classifyAntigravityProcesses,
  defaultLauncherDir,
  installAntigravityLauncher,
  LAUNCHER_BUNDLE_ID,
  launcherPathIn,
  macInfoPlist,
  macLauncherScript,
  parseAppleScriptDialogResult,
  readAntigravityLauncher,
  removeAntigravityLauncher,
  windowsShortcutPsScript,
  windowsVbsContent,
} from "../../plugin/src/adapters/antigravity/launcher.ts";
import { geminiCli } from "../../plugin/src/adapters/gemini-cli/platform.ts";
import { opencode } from "../../plugin/src/adapters/opencode/platform.ts";
import { pi } from "../../plugin/src/adapters/pi/platform.ts";
import piExtension from "../../plugin/src/adapters/pi/extension.ts";
import { workbuddy } from "../../plugin/src/adapters/workbuddy/platform.ts";
import { cline } from "../../plugin/src/adapters/cline/platform.ts";
import { goose } from "../../plugin/src/adapters/goose/platform.ts";
import { kiloCode } from "../../plugin/src/adapters/kilo-code/platform.ts";
import { qwenCode } from "../../plugin/src/adapters/qwen-code/platform.ts";
import { applyEdits, undoEdits } from "../../plugin/src/core/config-edit.ts";
import { readRoute, registerRoute } from "../../plugin/src/core/routes.ts";
import { corePlatformOf, detectPlatform } from "../../plugin/src/platforms.ts";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "cam-connect-")));
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const info = { url: "http://127.0.0.1:17892/__cam/routes/" + "a".repeat(32), mcp: { command: "node", args: ["/x/plugin-server.ts"], env: { CAM_HOST: "test" } } };

test("cam connect gives the installed MCP the provider route's engine port and absolute data folder", (t) => {
  const home = temp();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cam = resolve(import.meta.dirname, "../../plugin/src/cam.ts");
  const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, WORKBUDDY_CONFIG_DIR: join(home, ".workbuddy"), CAM_DATA_DIR: "cam-data", CAM_ENGINE_PORT: "18100" };
  execFileSync(process.execPath, [cam, "connect", "workbuddy", "--apply", "--port", "18200"], { cwd: home, env });

  const config = json(join(home, ".workbuddy", "settings.json"));
  assert.match(config.env.CODEBUDDY_BASE_URL, /^http:\/\/127\.0\.0\.1:18201\/__cam\/routes\/[a-f0-9]{32}$/);
  const mcp = json(join(home, ".workbuddy", ".mcp.json")).mcpServers["context-attachment-manager"];
  assert.deepEqual(mcp.env, { CAM_HOST: "workbuddy", CAM_ENGINE_PORT: "18200", CAM_DATA_DIR: join(home, "cam-data") });
  assert.equal(mcp.alwaysLoad, true, "WorkBuddy must load cam_view_image eagerly instead of deferring behind ToolSearch");
});

test("Antigravity connects with eager MCP and a process-only desktop launch, then restores its settings", (t) => {
  const dir = temp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cam = resolve(import.meta.dirname, "../../plugin/src/cam.ts");
  const gemini = join(dir, "Gemini 配置");
  const settings = join(gemini, "config", "mcp_config.json");
  const previous = { mcpServers: { other: { command: "other-server" }, "context-attachment-manager": { command: "old-cam" } } };
  mkdirSync(join(gemini, "config"), { recursive: true });
  writeFileSync(settings, JSON.stringify(previous));
  const env = { ...process.env, GEMINI_HOME: gemini, CLOUD_CODE_URL: "", CAM_DATA_DIR: join(dir, "cam-data") };
  const launchers = join(dir, "launchers");
  const connect = spawnSync(process.execPath, [cam, "connect", "antigravity", "--apply", "--port", "18200", "--launcher-dir", launchers], { cwd: dir, env, encoding: "utf8" });
  assert.equal(connect.status, 0, connect.stderr);
  const installed = json(settings).mcpServers;
  assert.deepEqual(installed.other, previous.mcpServers.other);
  assert.deepEqual(installed["context-attachment-manager"].tools, {
    cam_view_image: { eager: true }, cam_project_list: { eager: true }, cam_project_read: { eager: true },
    cam_project_decide: { eager: true }, cam_project_publish: { eager: true },
  });
  assert.deepEqual(installed["context-attachment-manager"].env, { CAM_HOST: "antigravity", CAM_ENGINE_PORT: "18200", CAM_DATA_DIR: join(dir, "cam-data") });
  assert.match(connect.stdout, /launch antigravity --port 18200/);
  assert.match(connect.stdout, /https:\/\/daily-cloudcode-pa\.googleapis\.com/);
  assert.match(connect.stdout, /proxy\.ts[^\r\n]*--port 18200 --stay/);
  if (process.platform === "darwin") {
    const appBundle = join(launchers, "Antigravity (CAM).app");
    assert.ok(existsSync(join(appBundle, "Contents", "Info.plist")));
    assert.ok(readFileSync(join(appBundle, "Contents", "Info.plist"), "utf8").includes(LAUNCHER_BUNDLE_ID));
    const script = join(appBundle, "Contents", "MacOS", "antigravity-cam");
    assert.ok(existsSync(script));
    assert.ok((statSync(script).mode & 0o111) !== 0, "launcher executable bit is set");
  }
  if (process.platform === "win32") {
    assert.ok(connect.stdout.includes(`$env:GEMINI_HOME = '${gemini}'`));
    assert.match(connect.stdout, /\$env:CLOUD_CODE_URL\s*=\s*'http:\/\/127\.0\.0\.1:18201\/__cam\/routes\/[a-f0-9]{32}'/);
    assert.match(connect.stdout, /Antigravity\.exe/);
    const saved = readAntigravityLauncher(env.CAM_DATA_DIR)!;
    assert.ok(existsSync(saved.path));
    const helper = readFileSync(saved.helperPath!);
    assert.equal(helper.readUInt16LE(), 0xfeff);
    assert.ok(helper.toString("utf16le").includes(gemini));
    const undo = connect.stdout.split("Antigravity.exe").at(-1)!;
    assert.ok(undo.includes(`$env:CAM_DATA_DIR = '${join(dir, "cam-data")}'`), "disconnect in a new shell needs the same data folder");
  } else {
    const app = connect.stdout.split("\n").find(line => line.includes("CLOUD_CODE_URL="))!;
    assert.ok(app.includes(`GEMINI_HOME='${gemini}'`));
    assert.match(app, /CLOUD_CODE_URL='http:\/\/127\.0\.0\.1:18201\/__cam\/routes\/[a-f0-9]{32}'/);
    assert.match(app, process.platform === "darwin" ? /Antigravity\.app\/Contents\/MacOS\// : /antigravity$/);
    const undo = connect.stdout.split("\n").find(line => line.includes("disconnect antigravity"))!;
    assert.ok(undo.includes(`CAM_DATA_DIR='${join(dir, "cam-data")}'`));
  }
  assert.match(connect.stdout, /cam\.ts' disconnect antigravity/);
  assert.deepEqual(readdirSync(join(gemini, "config")), ["mcp_config.json"]);

  execFileSync(process.execPath, [cam, "disconnect", "antigravity"], { cwd: dir, env });
  assert.deepEqual(json(settings), previous);
  assert.equal(existsSync(join(launchers, "Antigravity (CAM).app")), false);
  assert.equal(readAntigravityLauncher(join(dir, "cam-data")), null);
  if (process.platform === "win32") {
    const windowsEnv = { ...env, CAM_LAUNCHER_DIR: "", GEMINI_HOME: join(dir, "配置") };
    execFileSync(process.execPath, [cam, "connect", "antigravity", "--apply", "--port", "18200"], { env: windowsEnv });
    const cliOnly = readAntigravityLauncher(env.CAM_DATA_DIR)!;
    assert.equal(cliOnly.path, "");
    assert.equal(cliOnly.port, 18200);
    assert.equal(cliOnly.geminiHome, windowsEnv.GEMINI_HOME);
    assert.equal(existsSync(join(launchers, "Antigravity (CAM).lnk")), false);
    execFileSync(process.execPath, [cam, "disconnect", "antigravity"], { env: windowsEnv });
    const inactive = spawnSync(process.execPath, [cam, "launch", "antigravity"], { env: windowsEnv });
    assert.equal(inactive.status, 1);
  }
});

test("Antigravity launcher generates safe macOS .app and Windows .lnk/.vbs scripts and guards removal", (t) => {
  const dir = temp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(defaultLauncherDir("darwin", {}), "/Applications");
  assert.equal(defaultLauncherDir("win32", {}), null);
  assert.equal(defaultLauncherDir("linux", {}), null);
  assert.equal(launcherPathIn("/Apps", "darwin"), join("/Apps", "Antigravity (CAM).app"));
  assert.equal(launcherPathIn("C:\\Desktop", "win32"), join("C:\\Desktop", "Antigravity (CAM).lnk"));

  const record = {
    path: join(dir, "Antigravity (CAM).app"),
    port: 59546,
    routeUrl: "http://127.0.0.1:59547/__cam/routes/" + "a".repeat(32),
    dataDir: join(dir, "my team's data"),
    node: "/opt/my node's/bin/node",
    camScript: "/repo/my's cam/plugin/src/cam.ts",
    appPath: "/Applications/Antigravity.app/Contents/MacOS/Antigravity",
    geminiHome: join(dir, "gemini's home"),
  };

  const plist = macInfoPlist();
  assert.ok(plist.includes(LAUNCHER_BUNDLE_ID));
  assert.ok(plist.includes("<key>LSUIElement</key>"));
  const macScript = macLauncherScript(record);
  assert.ok(macScript.startsWith("#!/bin/sh\n"));
  assert.ok(macScript.includes("CAM_DATA_DIR='"));
  assert.ok(macScript.includes("my team'\\''s data"));
  assert.ok(macScript.includes("'/opt/my node'\\''s/bin/node' '/repo/my'\\''s cam/plugin/src/cam.ts' launch antigravity --port 59546 --gui"));

  const winRecord = {
    ...record,
    path: "C:\\Users\\my team\\Desktop\\Antigravity (CAM).lnk",
    dataDir: "C:\\Users\\my \"team\"\\AppData\\Local\\CAM-Antigravity",
    node: "C:\\Program Files\\nodejs\\node.exe",
    camScript: "C:\\cam\\plugin\\src\\cam.ts",
    appPath: "C:\\Users\\tester\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe",
    geminiHome: undefined,
  };
  const vbs = windowsVbsContent(winRecord);
  assert.match(vbs, /^[\x00-\x7F]+$/);
  assert.ok(vbs.includes('env("CAM_DATA_DIR") = "C:\\Users\\my ""team""\\AppData\\Local\\CAM-Antigravity"'));
  assert.ok(vbs.includes(", 0, False"));
  const ps = windowsShortcutPsScript(winRecord.path, "C:\\data\\launch.vbs", winRecord.appPath, "C:\\Users\\tester\\AppData\\Local\\Programs\\antigravity");
  assert.match(ps, /^[\x00-\x7F]+$/);
  assert.ok(ps.includes("$sc.TargetPath = 'wscript.exe'"));
  assert.ok(ps.includes("Antigravity.exe,0"));

  const installed = installAntigravityLauncher({
    dataDir: join(dir, "cam-data"),
    port: 59546,
    routeUrl: record.routeUrl,
    node: process.execPath,
    camScript: resolve(import.meta.dirname, "../../plugin/src/cam.ts"),
    launcherDir: join(dir, "apps"),
    platform: "darwin",
    iconSource: null,
  });
  assert.ok(installed && existsSync(installed.path));
  assert.equal(readAntigravityLauncher(join(dir, "cam-data"))?.port, 59546);

  // Guard: refuse to remove an .app bundle whose Info.plist does not carry CAM's bundle identifier.
  writeFileSync(join(installed.path, "Contents", "Info.plist"), "<plist><dict><key>CFBundleIdentifier</key><string>com.example.other</string></dict></plist>");
  const refused = removeAntigravityLauncher(join(dir, "cam-data"));
  assert.deepEqual(refused.removed, []);
  assert.ok(existsSync(installed.path));
});

test("classifyAntigravityProcesses distinguishes none, cam, and direct desktop states", () => {
  const route = "http://127.0.0.1:59547/__cam/routes/" + "b".repeat(32);
  const otherRoute = "http://127.0.0.1:59547/__cam/routes/" + "c".repeat(32);
  assert.equal(classifyAntigravityProcesses("123 node plugin-server.ts\n456 /Applications/Antigravity (CAM).app/Contents/MacOS/antigravity-cam", route, "darwin"), "none");
  assert.equal(classifyAntigravityProcesses(`100 /Applications/Antigravity.app/Contents/MacOS/Antigravity\n101 /Applications/Antigravity.app/Contents/Resources/bin/language_server --cloud_code_endpoint ${route}/`, route, "darwin"), "cam");
  // Real macOS Antigravity keeps --cloud_code_endpoint pointing to daily-cloudcode-pa even when CLOUD_CODE_URL overrides it in env (ps eww).
  assert.equal(classifyAntigravityProcesses(`81316 /Applications/Antigravity.app/Contents/MacOS/Antigravity HOME=/Users/u\n81824 /Applications/Antigravity.app/Contents/Resources/bin/language_server --cloud_code_endpoint https://daily-cloudcode-pa.googleapis.com CLOUD_CODE_URL=${route}`, route, "darwin"), "cam");
  assert.equal(classifyAntigravityProcesses(`81316 /Applications/Antigravity.app/Contents/MacOS/Antigravity CLOUD_CODE_URL=${route}`, route, "darwin"), "cam");
  assert.equal(classifyAntigravityProcesses(`81316 /Applications/Antigravity.app/Contents/MacOS/Antigravity CLOUD_CODE_URL=${otherRoute}`, route, "darwin"), "direct");
  assert.equal(classifyAntigravityProcesses("100 /Applications/Antigravity.app/Contents/MacOS/Antigravity\n101 /Applications/Antigravity.app/Contents/Resources/bin/language_server --cloud_code_endpoint https://daily-cloudcode-pa.googleapis.com", route, "darwin"), "direct");
  assert.equal(classifyAntigravityProcesses("200 \"C:\\Users\\u\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe\"", route, "win32"), "direct");
  assert.equal(classifyAntigravityProcesses(`201 language_server_windows_x64.exe --cloud_code_endpoint="${route}"`, route, "win32"), "cam");
  assert.equal(classifyAntigravityProcesses(`"C:\\Program Files\\Antigravity\\language_server.exe" --cloud_code_endpoint "${route}"`, route, "win32"), "cam");

  assert.equal(parseAppleScriptDialogResult("button returned:退出并用 CAM 重启\n", "退出并用 CAM 重启"), true);
  assert.equal(parseAppleScriptDialogResult("button returned:取消\n", "退出并用 CAM 重启"), false);
  assert.equal(parseAppleScriptDialogResult("", "退出并用 CAM 重启"), false);
});

for (const os of ["darwin", "linux"] as const) {
  test(`Antigravity on ${os} prints process-scoped shell commands with quoted paths`, (t) => {
    t.mock.property(process, "platform", os);
    const plan = corePlatformOf("antigravity")!.setup!({ home: tmpdir(), env: { GEMINI_HOME: "my team's config" }, provider: null });
    const steps = plan.launch!({ ...info, mcp: { ...info.mcp, command: "/my team's/bin/node", env: { CAM_DATA_DIR: "/my team's/data" } } });
    assert.doesNotMatch(steps.join("\n"), /PowerShell|\$env:|Antigravity\.exe|\bexport\b/);
    const app = steps.find(line => line.includes("CLOUD_CODE_URL="))!;
    assert.ok(app.includes(`CLOUD_CODE_URL='${info.url}'`));
    assert.ok(app.includes("my team'\\''s config'"));
    assert.match(app, os === "darwin" ? /\/Applications\/Antigravity\.app\/Contents\/MacOS\/(Antigravity|Electron)'$/ : / antigravity$/);
    const commands = steps.filter(line => line.includes("--port 17891 --stay") || line.includes("disconnect antigravity"));
    assert.equal(commands.length, 2);
    for (const command of commands) assert.ok(command.startsWith("CAM_DATA_DIR='/my team'\\''s/data' '/my team'\\''s/bin/node' "));
  });
}

test("Antigravity forwards signed-in traffic only to the stock Google HTTPS origins", (t) => {
  const dir = temp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const platform = "antigravity";
  const stock = "https://cloudcode-pa.googleapis.com";
  const defaultSetup = corePlatformOf(platform)!.setup!({ home: dir, env: {}, provider: null });
  assert.deepEqual(defaultSetup.edits(info).map((edit) => edit.file), [join(dir, ".gemini", "config", "mcp_config.json")]);

  const route = registerRoute({ platform, baseUrl: stock }, dir);
  assert.deepEqual(readRoute(route.id, dir), { ...route, baseUrl: `${stock}/` });
  for (const baseUrl of [
    "https://cloudcode-pa.googleapis.com.attacker.example/",
    "http://cloudcode-pa.googleapis.com/",
    `${stock}:8443/`,
    `${stock}/v1internal`,
    `${stock}/?proxy=another`,
  ]) {
    assert.throws(() => registerRoute({ platform, baseUrl }, dir), /stock Google Code Assist HTTPS origin/);
  }
  writeFileSync(join(dir, "routes", `${route.id}.json`), JSON.stringify({ ...route, baseUrl: "https://relay.example/" }));
  assert.equal(readRoute(route.id, dir), null, "an existing invalid route is refused before a request is forwarded");
  writeFileSync(join(dir, "routes", `${route.id}.json`), JSON.stringify({ ...route, platform: "gemini-cli", baseUrl: "https://relay.example/" }));
  assert.equal(readRoute(route.id, dir), null, "changing the platform as well cannot redirect a Google sign-in route");
  assert.equal(registerRoute({ platform: "gemini-cli", baseUrl: "https://relay.example/" }, dir).baseUrl, "https://relay.example/");

  const cam = resolve(import.meta.dirname, "../../plugin/src/cam.ts");
  const gemini = join(dir, "gemini config");
  const env = { ...process.env, GEMINI_HOME: gemini, CLOUD_CODE_URL: "", CAM_DATA_DIR: join(dir, "cam-data") };
  const rejected = spawnSync(process.execPath, [cam, "connect", platform, "--apply", "--base-url", "https://relay.example/"], { cwd: dir, env, encoding: "utf8" });
  assert.equal(rejected.status, 1, rejected.stdout);
  assert.equal(existsSync(gemini), false, "a rejected upstream must not change the App's MCP config");
});

test("pi uses the installed engine settings and binds MCP and provider headers to the same session after a switch", (t) => {
  const home = temp();
  const dir = join(home, "pi config");
  const data = join(home, "cam data");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const mcp = { ...info.mcp, env: { CAM_HOST: "pi", CAM_ENGINE_PORT: "18200", CAM_DATA_DIR: data } };
  const setup = pi.setup!({ home, env: process.env, provider: "anthropic" });
  applyEdits("pi", setup.edits({ url: info.url, mcp }), data);
  assert.equal(json(join(dir, "models.json")).providers.anthropic.baseUrl, info.url);
  assert.equal(json(join(dir, "settings.json")).extensions.length, 1);

  type Host = Parameters<typeof piExtension>[0];
  const handlers = new Map<string, Function>();
  const servers = new Map<string, Parameters<Host["registerMcpServer"]>[1]>();
  piExtension({ on: (event, handler) => { handlers.set(event, handler); }, registerMcpServer: (name, config) => { servers.set(name, config); } });
  assert.equal(servers.size, 0, "loading the extension by itself has no conversation to bind");
  for (const [reason, id] of [["startup", "session-one"], ["resume", "session-two"]]) {
    const ctx = { sessionManager: { getSessionId: () => id } };
    handlers.get("session_start")!({ reason }, ctx);
    const headers: Record<string, string> = {};
    handlers.get("before_provider_headers")!({ headers }, ctx);
    assert.equal(headers["x-cam-session"], id);
    const registered = servers.get("context_attachment_manager")!;
    assert.deepEqual(registered.env, { ...mcp.env, CAM_SESSION_ID: id });
    assert.equal(registered.exposure, "direct");
  }

  undoEdits("pi", data);
  assert.deepEqual(json(join(dir, "settings.json")), { extensions: [] });
});

test("which platform a shell command runs in, from the variables each one sets", () => {
  assert.deepEqual(detectPlatform({ GEMINI_CLI: "1" }), { platform: "gemini-cli", matches: ["gemini-cli"] });
  assert.equal(detectPlatform({ OPENCODE: "1" }).platform, "opencode");
  assert.equal(detectPlatform({ PI_SESSION_ID: "s", PI_PROVIDER: "anthropic" }).platform, "pi");
  assert.equal(detectPlatform({ DSH_SHELL: "1" }).platform, "dsh");
  assert.equal(detectPlatform({ HERMES_SESSION_ID: "20261203_000001_abcd" }).platform, "hermes");
  assert.equal(detectPlatform({ HERMES_SESSION_KEY: "gw-session-1" }).platform, "hermes");
  assert.equal(detectPlatform({ HERMES_INTERACTIVE: "1" }).platform, "hermes");
  assert.deepEqual(detectPlatform({ HERMES_HOME: "/home/user/.hermes" }), { platform: null, matches: [] }, "global HERMES_HOME alone must not false-match");
  assert.equal(detectPlatform({ HERMES_SESSION_ID: "s", CODEX_THREAD_ID: "t" }).platform, null, "nested agent shell: ask");
  assert.equal(detectPlatform({ CLAUDECODE: "1" }).platform, "claude");
  assert.equal(detectPlatform({ CODEX_THREAD_ID: "t" }).platform, "codex");
  assert.equal(detectPlatform({ CODEBUDDY: "1", WORKBUDDY_EXTRA_PATHS: "x" }).platform, "workbuddy");
  assert.equal(detectPlatform({ CODEBUDDY: "1", CODEBUDDY_NODE_BIN: "E:\\Tools\\WorkBuddy\\WorkBuddy.exe" }).platform, "workbuddy");
  assert.deepEqual(detectPlatform({ CODEBUDDY: "1" }), { platform: null, matches: ["codebuddy"] }, "CodeBuddy without WorkBuddy's marks: ask");
  assert.deepEqual(detectPlatform({}), { platform: null, matches: [] });
  assert.deepEqual(detectPlatform({ CLAUDECODE: "1", CODEX_THREAD_ID: "t" }).platform, null, "one agent started from another's shell: ask");
});

test("connect writes JSON values, list items and env lines and records what was there; disconnect puts it back", () => {
  const dir = temp();
  const data = temp();
  const settings = join(dir, "settings.json");
  const env = join(dir, ".env");
  writeFileSync(settings, JSON.stringify({ keep: true, env: { BASE: "https://relay.example" }, extensions: ["mine.ts"] }));
  writeFileSync(env, "KEY=secret\r\nBASE=https://old.example\r\n");
  const edits = [
    { file: settings, json: ["env", "BASE"], value: info.url },
    { file: settings, json: ["mcpServers", "cam"], value: { command: "node" } },
    { file: settings, add: ["extensions"], value: "/x/extension.ts" },
    { file: env, env: "BASE", value: info.url },
    { file: env, env: "NEW", value: "1" },
  ];
  applyEdits("workbuddy", edits, data);
  assert.deepEqual(json(settings), { keep: true, env: { BASE: info.url }, extensions: ["mine.ts", "/x/extension.ts"], mcpServers: { cam: { command: "node" } } });
  assert.equal(readFileSync(env, "utf8"), `KEY=secret\r\nBASE=${info.url}\r\nNEW=1\r\n`, "line endings kept, the key untouched");
  assert.equal(existsSync(join(data, "config-backup")), false, "no file is copied: settings and .env files may hold API keys");
  applyEdits("workbuddy", edits, data); // a second connect remembers what was there before the first
  undoEdits("workbuddy", data);
  assert.deepEqual(json(settings), { keep: true, env: { BASE: "https://relay.example" }, extensions: ["mine.ts"], mcpServers: {} });
  assert.equal(readFileSync(env, "utf8"), "KEY=secret\r\nBASE=https://old.example\r\n");
});

test("disconnect leaves a setting the user changed since; connect refuses a file that is not plain JSON and writes nothing", () => {
  const dir = temp();
  const data = temp();
  const settings = join(dir, "settings.json");
  applyEdits("pi", [{ file: settings, json: ["providers", "anthropic", "baseUrl"], value: info.url }], data);
  writeFileSync(settings, JSON.stringify({ providers: { anthropic: { baseUrl: "https://mine.example" } } }));
  const undone = undoEdits("pi", data);
  assert.equal(undone.kept.length, 1);
  assert.equal(json(settings).providers.anthropic.baseUrl, "https://mine.example");
  const commented = join(dir, "opencode.jsonc");
  writeFileSync(commented, '{\n  // mine\n  "model": "anthropic/x"\n}\n');
  const other = join(dir, "other.json");
  assert.throws(() => applyEdits("opencode", [{ file: other, json: ["a"], value: 1 }, { file: commented, json: ["b"], value: 2 }], data), /not plain JSON/);
  assert.equal(existsSync(other), false, "checked before anything is written");
});

test("each platform reads where its requests go now and what to write", () => {
  const home = temp();
  mkdirSync(join(home, ".workbuddy"));
  writeFileSync(join(home, ".workbuddy", "settings.json"), JSON.stringify({ env: { CODEBUDDY_BASE_URL: "https://relay.example/v2" } }));
  const wb = workbuddy.setup!({ home, env: {}, provider: null });
  assert.equal(wb.current, "https://relay.example/v2", "a relay set before is kept as the destination");
  assert.deepEqual(wb.edits(info).map((edit) => edit.file.split(/[\\/]/).slice(-2).join("/")), [".workbuddy/settings.json", ".workbuddy/.mcp.json"]);

  mkdirSync(join(home, ".gemini"));
  writeFileSync(join(home, ".gemini", "settings.json"), JSON.stringify({ security: { auth: { selectedType: "gemini-api-key" } } }));
  const gemini = geminiCli.setup!({ home, env: {}, provider: null });
  assert.equal(gemini.fallback, "https://generativelanguage.googleapis.com");
  assert.deepEqual(gemini.edits(info)[0], { file: join(home, ".gemini", ".env"), env: "GOOGLE_GEMINI_BASE_URL", value: info.url });
  writeFileSync(join(home, ".gemini", "settings.json"), JSON.stringify({ security: { auth: { selectedType: "vertex-ai" } } }));
  assert.throws(() => geminiCli.setup!({ home, env: {}, provider: null }), /vertex-ai/);

  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ model: "openai/gpt-x" }));
  const oc = opencode.setup!({ home, env: {}, provider: null });
  assert.equal(oc.fallback, "https://api.openai.com/v1", "the provider of the configured model");
  assert.deepEqual((oc.edits(info)[0] as { json: string[] }).json, ["provider", "openai", "options", "baseURL"]);

  assert.throws(() => pi.setup!({ home, env: {}, provider: null }), /name the provider/);
  const p = pi.setup!({ home, env: { PI_PROVIDER: "anthropic" }, provider: null });
  assert.equal(p.fallback, "https://api.anthropic.com", "the provider pi uses now, from its shell");
});

test("v0.11, more platforms: Qwen Code, Cline, Kilo Code and goose are told apart by their own variables", () => {
  assert.equal(detectPlatform({ QWEN_CODE: "1" }).platform, "qwen-code");
  assert.equal(detectPlatform({ CLINE_ACTIVE: "true" }).platform, "cline");
  assert.equal(detectPlatform({ KILO: "1" }).platform, "kilo-code");
  assert.equal(detectPlatform({ GOOSE_TERMINAL: "1" }).platform, "goose");
  assert.equal(detectPlatform({ OPENCODE: "1", KILO: "1" }).platform, null, "both: ask");
});

test("v0.11, more platforms: what Qwen Code, Cline, Kilo Code and goose read and write", () => {
  const home = temp();
  mkdirSync(join(home, ".qwen"));
  writeFileSync(join(home, ".qwen", "settings.json"), JSON.stringify({ security: { auth: { selectedType: "openai" } }, model: { name: "b" }, modelProviders: { openai: [{ id: "a", baseUrl: "https://a.example/v1" }, { id: "b", baseUrl: "https://b.example/v1", envKey: "KEY" }] }, env: { KEY: "sk-secret" } }));
  const qwen = qwenCode.setup!({ home, env: {}, provider: null });
  assert.equal(qwen.current, "https://b.example/v1", "the model in use");
  const data = temp();
  applyEdits("qwen-code", qwen.edits(info), data);
  const written = json(join(home, ".qwen", "settings.json"));
  assert.equal(written.modelProviders.openai[1].baseUrl, info.url);
  assert.equal(written.modelProviders.openai[0].baseUrl, "https://a.example/v1", "the other model stays");
  assert.equal(written.env.KEY, "sk-secret", "the key stays where it was");
  undoEdits("qwen-code", data);
  assert.equal(json(join(home, ".qwen", "settings.json")).modelProviders.openai[1].baseUrl, "https://b.example/v1");
  writeFileSync(join(home, ".qwen", "settings.json"), JSON.stringify({ security: { auth: { selectedType: "qwen-oauth" } } }));
  assert.throws(() => qwenCode.setup!({ home, env: {}, provider: null }), /qwen-oauth/);

  mkdirSync(join(home, ".cline", "data", "settings"), { recursive: true });
  writeFileSync(join(home, ".cline", "data", "settings", "providers.json"), JSON.stringify({ version: 1, lastUsedProvider: "anthropic", providers: { anthropic: { settings: { provider: "anthropic", apiKey: "sk-ant" } } } }));
  const c = cline.setup!({ home, env: {}, provider: null });
  assert.equal(c.fallback, "https://api.anthropic.com/v1");
  assert.deepEqual((c.edits(info)[0] as { json: string[] }).json, ["providers", "anthropic", "settings", "baseUrl"]);
  assert.throws(() => cline.setup!({ home, env: {}, provider: "cline" }), /own account/);

  mkdirSync(join(home, ".config", "kilo"), { recursive: true });
  writeFileSync(join(home, ".config", "kilo", "kilo.json"), JSON.stringify({ model: "google/gemini-x" }));
  assert.equal(kiloCode.setup!({ home, env: {}, provider: null }).fallback, "https://generativelanguage.googleapis.com/v1beta");

  const appdata = temp();
  const yaml = process.platform === "win32" ? join(appdata, "Block", "goose", "config") : join(home, ".config", "goose");
  mkdirSync(yaml, { recursive: true });
  writeFileSync(join(yaml, "config.yaml"), "GOOSE_PROVIDER: openai\nOPENAI_HOST: \"https://relay.example\"\n");
  const g = goose.setup!({ home, env: { APPDATA: appdata }, provider: null });
  assert.equal(g.current, "https://relay.example", "the address set in config.yaml");
  assert.ok(g.manual, "YAML is not written: the steps are printed");
});
