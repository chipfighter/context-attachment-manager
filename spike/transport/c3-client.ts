// Live Windows fixture. No turn is started here. The caller owns the budget,
// the loopback engine and the disposable FFmpeg directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempDisposableSync,
  openSync, readdirSync, readFileSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { isUserThread } from "../../plugin/src/adapters/codex/binding.ts";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { MARKETPLACE, PLUGIN, PLUGIN_ID, SERVER_NAME } from "../../plugin/src/adapters/codex/install.ts";
import { AppServer } from "../src/appserver.ts";
import { archiveThreads } from "../src/testkit.ts";
import { model } from "./c1-client.ts";
import { root, settings } from "./v20-pilot-tools.ts";

const runName = /^run-[a-zA-Z0-9]{6}$/;
function checkDirectory(dir: string) {
  assert(runName.test(basename(dir)) && dir === join(root, "local", "c3", basename(dir)) &&
    !relative(dir, realpathSync.native(dir)), "Expected an isolated local/c3 run directory");
}

// The MCP catalog can be cached before thread/start returns. Reuse only
// the anonymous actor of one explicitly selected, archived synthetic C1 run.
// Never search conversations or copy any part of an old rollout.
function syntheticActor(home: string) {
  try {
    const run = process.env.CAM_C3_SYNTHETIC_RUN;
    assert(run && runName.test(run));
    const dir = join(root, "local", "c1", run);
    assert(!relative(dir, realpathSync.native(dir)));
    const state = JSON.parse(readFileSync(join(dir, "active.json"), "utf8"));
    const fixture = JSON.parse(readFileSync(join(dir, "fixture.json"), "utf8"));
    const work = join(dir, "project");
    assert(state.active === false && state.grant === true && state.plugin === PLUGIN_ID &&
      state.epoch === fixture.epoch && fixture.mode === "grant" && !relative(work, fixture.work));
    const name = basename(state.rollout);
    assert(/^rollout-[\dT:-]+-[a-f\d-]{36}\.jsonl$/.test(name) && name.endsWith("-" + state.thread + ".jsonl"));
    const file = join(home, "archived_sessions", name);
    const stat = lstatSync(file);
    assert(stat.isFile() && stat.nlink === 1 && !relative(file, realpathSync.native(file)));
    const fd = openSync(file, "r");
    try {
      const header = Buffer.alloc(256 * 1024);
      let n = 0;
      do {
        assert(n < header.length && readSync(fd, header, n, 1, null) === 1);
      } while (header[n++] !== 10);
      const { type, payload: p } = JSON.parse(header.toString("utf8", 0, n));
      assert(type === "session_meta" && p.id === state.thread && isUserThread(p) &&
        p.source === "vscode" && !relative(p.cwd, work));
      assert([p.creator_user_id, p.creator_account_id].every(v =>
        typeof v === "string" && /^[\w.:@-]{1,256}$/.test(v)));
      const profile = lstatSync(home, { bigint: true });
      return createHash("sha256").update(JSON.stringify(["cam/media/v1/codex/actor", home,
        String(profile.dev), String(profile.ino), String(profile.birthtimeNs), p.creator_user_id, p.creator_account_id]))
        .digest("hex");
    } finally { closeSync(fd); }
  } catch { throw Error("CAM_C3_SYNTHETIC_RUN must identify a verified archived C1 grant fixture"); }
}

export function prepareC3(dir: string, port: number) {
  assert(process.platform === "win32" && Number.isInteger(port) && port > 1023 && port <= 65535);
  checkDirectory(dir);
  assert(!readdirSync(dir).length);
  const home = realpathSync.native(codexHome());
  const cli = findCodexCli();
  assert(cli && /codex\.exe$/i.test(cli));
  const version = JSON.parse(readFileSync(join(root, "plugin", ".codex-plugin", "plugin.json"), "utf8")).version;
  const cached = join(home, "plugins", "cache", MARKETPLACE, PLUGIN, version);
  const server = join(cached, "src", "plugin-server.ts");
  const manifest = JSON.parse(readFileSync(join(cached, ".mcp.json"), "utf8")).mcpServers[SERVER_NAME];
  assert(manifest.command === "./scripts/launch" && manifest.args.length === 1 &&
    manifest.args[0] === "./src/plugin-server.ts" && existsSync(server));
  const url = "http://localhost:" + port + "/backend-api/codex";
  const data = join(dir, "data"), launcher = join(dir, "c3-node.cmd");
  mkdirSync(data);
  const { work, options } = settings(dir, home, url, false);
  for (const path of [process.execPath, server, dir]) assert(!/[%"!\r\n]/.test(path));
  writeFileSync(launcher, [
    "@echo off", 'if /i not "%~f1"=="' + server + '" exit /b 64',
    "set CAM_NO_ENGINE=1", "set CAM_AUTO_UPDATE=0", "set CAM_ENGINE_PORT=" + port,
    'set "CAM_DATA_DIR=' + data + '"', '"' + process.execPath + '" "' + server + '"', "",
  ].join("\r\n"), { flag: "wx" });

  // Drop desktop bindings, client overrides and inherited API credentials.
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env)
    .filter(k => /^(CODEX_|CAM_|OPENAI_|NODE_|ANTHROPIC_|GEMINI_|.*_API_KEY$|NO_PROXY$)/i.test(k))
    .map(k => [k, undefined]));
  Object.assign(env, { CODEX_HOME: home, CODEX_MCP_NODE_PATH: launcher, NO_PROXY: "localhost,127.0.0.1" });
  const config = options.filter(s => !/^(model=|model_reasoning_effort=|features\.(plugins|code_mode|shell_tool)|plugins\.codex-attachment-manager@)/.test(s));
  config.push('model="' + model + '"', 'model_reasoning_effort="low"', "features.plugins=true",
    "features.shell_tool=true", "features.code_mode=true", "features.code_mode_only=true",
    "plugins." + PLUGIN_ID + ".enabled=true", "sandbox_workspace_write.network_access=false",
    "sandbox_workspace_write.writable_roots=[]", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
    "sandbox_workspace_write.exclude_slash_tmp=true", 'shell_environment_policy.inherit="core"');
  const ffmpeg = execFileSync("where.exe", ["ffmpeg.exe"], { encoding: "utf8", windowsHide: true }).split(/\r?\n/)[0];
  const bin = mkdtempDisposableSync(join(dir, "bin-"));
  try {
    for (const file of ["ffmpeg.exe", "ffprobe.exe"]) copyFileSync(join(dirname(ffmpeg), file), join(bin.path, file));
    config.push("shell_environment_policy.set.PATH=" + JSON.stringify(bin.path + ";" + process.env.PATH));
    const launch = () => new AppServer(cli, config.flatMap(s => ["-c", s]), env, join(dir, "client.log"));
    return Object.freeze({ home, data, work, server, url, launch, bin });
  } catch (e) { bin.remove(); throw e; }
}

export async function openProject(c: ReturnType<typeof prepareC3>) {
  const dir = dirname(c.work);
  checkDirectory(dir);
  assert(c.work === join(dir, "project") && c.data === join(dir, "data"));
  const fromCache = (file: string) => import(pathToFileURL(join(dirname(c.server), file)).href);
  const { MediaStore } = await fromCache("core/media/store.ts");
  const { codexProject } = await fromCache("adapters/codex/media-scope.ts");
  const project = { host: "codex", actor: syntheticActor(c.home), project: realpathSync.native(c.work) };
  assert(!relative(c.work, project.project) && !relative(c.data, realpathSync.native(c.data)));
  const store = new MediaStore(c.data);
  let app: AppServer | undefined, thread = "", rollout = "", epoch = "", closed = false;
  function verify() {
    const actual = codexProject(c.home, thread);
    assert(actual.actor === project.actor && actual.project === project.project && store.access(actual) === epoch,
      "C3 session owner, project or grant changed");
  }
  function releaseGrant() {
    try { if (epoch) store.revoke(project); }
    finally { store.close(); }
  }
  async function close() {
    if (closed) return;
    closed = true;
    try {
      try { if (rollout && existsSync(rollout)) verify(); }
      finally { releaseGrant(); }
    } finally {
      if (app) {
        try {
          if (thread) assert(!(await archiveThreads(app, [thread])).length, "C3 thread archive failed");
        } finally { await app.stop(); }
      }
    }
  }
  try {
    epoch = store.grant(project);
    app = c.launch();
    await app.initialize({ experimentalApi: true });
    const { config } = await app.request("config/read", { includeLayers: false });
    assert(config.openai_base_url === c.url && config.model_provider === "openai" && config.service_tier === "default");
    assert(Object.values(config.mcp_servers ?? {}).every((s: any) => s.enabled === false) &&
      Object.entries(config.plugins ?? {}).every(([name, s]: [string, any]) => name === PLUGIN_ID || !s.enabled));
    const start = await app.request("thread/start", { cwd: c.work, model, modelProvider: "openai",
      sandbox: "workspace-write", approvalPolicy: "never", ephemeral: false });
    thread = start.thread.id;
    rollout = start.thread.path;
    assert(thread && rollout && !relative(start.thread.cwd, c.work) && start.model === model &&
      start.modelProvider === "openai" && start.reasoningEffort === "low");
    await app.request("thread/name/set", { threadId: thread, name: "[CAM test] C3 synthetic audio" });
    const ready = await app.waitFor(e => e.method === "mcpServer/startupStatus/updated" &&
      String(e.params.name).endsWith(SERVER_NAME) && e.params.status !== "starting", 25_000);
    assert(ready.params.status === "ready", "Installed CAM did not start");
    const list = await app.request("mcpServerStatus/list", { threadId: thread });
    const cam = list.data.find((s: any) => String(s.name).endsWith(SERVER_NAME));
    assert(cam && cam.pluginId === PLUGIN_ID && cam.tools.cam_listen &&
      cam.tools.cam_view_image && cam.tools.cam_read_log, "Installed CAM did not advertise cam_listen");
    if (existsSync(rollout)) verify();
    return { app, thread, rollout, verify, close };
  } catch (e) {
    await close();
    throw e;
  }
}
