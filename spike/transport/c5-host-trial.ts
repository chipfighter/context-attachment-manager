// Child of c5-host.ts. The CLI owns a disposable marketplace and profile.
// The engine sees an append-only mirror with synthetic creator IDs. The
// fixture never edits the real CLI's rollout or fabricates calls or results.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { runCodex } from "../../plugin/src/adapters/codex/codexcli.ts";
import { MARKETPLACE, PLUGIN, PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { codexProject } from "../../plugin/src/adapters/codex/media-scope.ts";
import { MediaStore } from "../../plugin/src/core/media/store.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { AppServer } from "../src/appserver.ts";
import { checkPlugin, model } from "./c1-client.ts";
import { root, settings } from "./v20-pilot-tools.ts";
import { mockPeer } from "./c5-host-peer.ts";

const dir = process.cwd(), home = join(dir, "home"), data = join(dir, "engine");
const cli = process.env.CODEX_CLI_PATH, port = Number(process.env.CAM_ENGINE_PORT);
assert(cli && /^cam-c5-\w{6}$/.test(basename(dir)) && process.env.CODEX_HOME === home &&
  process.env.CAM_DATA_DIR === data && process.env.USERPROFILE === home && process.env.HOME === home &&
  port >= 13600 && port < 13700 && process.argv.slice(2).join(" ") === "--port " + port + " --stay");
const user = "user-c5-offline", account = "acct-c5-offline";
const video = process.env.CAM_VIDEO_TRIAL === "1";
const mirror = join(dir, "mirror");
mkdirSync(mirror);
process.env.CODEX_HOME = mirror;
const provider = await mockPeer(account, model, port);
const url = provider.chat + "/backend-api/codex";
const { engineHealth } = await import("../../plugin/src/engine.ts");
assert.equal((await engineHealth(port, 2000, undefined, data))?.pid, process.pid);

const env = { ...process.env, CODEX_HOME: home, OPENAI_API_KEY: "c5-offline" };
const version = runCodex(cli, ["--version"]).output.match(/codex-cli ([\d.]+)/)?.[1];
assert(version);
const { work, options } = settings(dir, home, url, false);
const config = options.filter(s => !/^(model=|model_reasoning_effort=|features\.(respect_system_proxy|plugins|code_mode|shell_tool)|plugins\.codex-attachment-manager@)/.test(s));
config.push('model="' + model + '"', 'model_reasoning_effort="low"', "features.plugins=true",
  "features.shell_tool=true", "features.code_mode=true", "features.code_mode_only=true",
  'plugins."' + PLUGIN_ID + '".enabled=true', "features.respect_system_proxy=false",
  'windows.sandbox="unelevated"', 'chatgpt_base_url="' + provider.chat + '"', 'cli_auth_credentials_store="file"');
writeFileSync(join(home,"config.toml"), config.join("\n") + "\n", { flag: "wx" });
for (const args of [["plugin","marketplace","add",root],["plugin","add",PLUGIN_ID]]) {
  let result = runCodex(cli, args, env);
  // Windows can briefly lock the newly copied, disposable cache entry.
  for (let n = 1; n <= 2 && !result.ok && /failed to activate plugin cache entry: .*os error 5/.test(result.output); n++) {
    await wait(n * 500);
    result = runCodex(cli, args, env);
  }
  assert(result.ok, result.output.slice(-350));
}
const build = JSON.parse(readFileSync(join(root, "plugin", ".codex-plugin", "plugin.json"), "utf8")).version;
const server = join(home, "plugins", "cache", MARKETPLACE, PLUGIN, build, "src", "plugin-server.ts");
assert(existsSync(server));
const launcher = join(dir, "c5-node.cmd");
for (const path of [process.execPath, server, dir]) assert(!/[%"!\r\n]/.test(path));
writeFileSync(launcher, [
  "@echo off", 'if /i not "%~f1"=="' + server + '" exit /b 64',
  "set CAM_NO_ENGINE=1", "set CAM_AUTO_UPDATE=0", "set CAM_ENGINE_PORT=" + port,
  ...(video ? ["set CAM_VIDEO_TRIAL=1"] : []),
  'set "CAM_DATA_DIR=' + data + '"', '"' + process.execPath + '" "' + server + '"', "",
].join("\r\n"), { flag: "wx" });
const profile = lstatSync(mirror, { bigint: true });
const actor = createHash("sha256").update(JSON.stringify(["cam/media/v1/codex/actor", realpathSync.native(mirror),
  String(profile.dev), String(profile.ino), String(profile.birthtimeNs), user, account])).digest("hex");
const project = { host: "codex" as const, actor, project: realpathSync.native(work) };
const Store = video ? (await import("../../plugin/src/core/media/video-store.ts")).VideoStore : MediaStore;
const store = new Store(data);
store.grant(project);
const app = new AppServer(cli, [], { ...env, CODEX_MCP_NODE_PATH: launcher }, join(dir, "client.log"));
let thread = "";
let timer: NodeJS.Timeout | undefined;
function follow(file: string) {
  const name = relative(home, file);
  assert(/^sessions[\\/]\d{4}[\\/]\d\d[\\/]\d\d[\\/]rollout-[\w-]+\.jsonl$/.test(name));
  const dest = join(mirror, name);
  mkdirSync(dirname(dest), { recursive: true });
  let prior = "";
  timer = setInterval(() => {
    if (!existsSync(file)) return;
    const raw = readFileSync(file, "utf8");
    if (raw === prior || !raw.endsWith("\n")) return;
    assert(raw.startsWith(prior));
    if (!prior) {
      const at = raw.indexOf("\n");
      const header = JSON.parse(raw.slice(0, at));
      assert(header.type === "session_meta" && header.payload.id === thread);
      assert(!header.payload.creator_account_id && !header.payload.creator_user_id);
      Object.assign(header.payload, { creator_user_id: user, creator_account_id: account });
      writeFileSync(dest, JSON.stringify(header) + raw.slice(at), { flag: "wx" });
    } else appendFileSync(dest, raw.slice(prior.length));
    prior = raw;
  }, 5);
}
async function run() {
  await app.initialize({ experimentalApi: true });
  const { config: actual } = await app.request("config/read", { includeLayers: false });
  assert(actual.openai_base_url === url && actual.chatgpt_base_url === provider.chat && actual.model_provider === "openai");
  const started = await app.request("thread/start", { cwd: work, model, modelProvider: "openai",
    approvalPolicy: "never", sandbox: "read-only", ephemeral: false, baseInstructions: "Offline fixture." }, 15000);
  thread = started.thread.id;
  assert(thread && started.thread.cwd === work && started.model === model);
  follow(started.thread.path);
  const at = new Date().toISOString();
  writeSelection({ threadId: thread, unchecked: {}, auto: true, autoAt: at, autoSince: at }, join(data, "selection"));
  const cam = await checkPlugin(app, thread, video ? "stock" : "grant");
  if (video) {
    const { data } = await app.request("mcpServerStatus/list", { threadId: thread });
    assert(data.find((s: any) => s.name === cam.name)?.tools.cam_view_clip);
  }
  const text = video ? "Review take.mp4 after each export, then compare both versions." :
    "Listen to take.wav after each export, then compare both.";
  const { turn } = await app.request("turn/start", { threadId: thread, effort: "low",
    input: [{ type: "text", text, text_elements: [] }] });
  const done = await app.waitFor(n => n.method === "turn/completed" && n.params.turn.id === turn.id, video ? 60000 : 35000);
  if (done.params.turn.status !== "completed") console.error(done.params.turn.error);
  assert.equal(done.params.turn.status, "completed");
  assert.deepEqual(codexProject(mirror, thread), project);
  const log = readFileSync(started.thread.path, "utf8");
  assert(!/input_audio|data:(?:audio|image|video)\//.test(log));
  const rows = log.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const outputs = rows.filter(r => r.type === "response_item" && r.payload.type === "custom_tool_call_output");
  assert.deepEqual(outputs.map(r => r.payload.call_id), ["call_0", "call_1", "call_2"]);
  const marker = video ? /CAM-VIDEO-[a-f\d]{32}/g : /CAM-AUDIO-[a-f\d]{32}/g;
  for (const row of outputs) assert.equal(JSON.stringify(row.payload).match(marker)?.length, 1);
  assert.equal(store.status(project).versions, 2);
  const replies = app.notifications.filter(n => n.method === "item/completed" && n.params.item.type === "agentMessage" &&
    n.params.turnId === turn.id).map(n => n.params.item.text);
  assert.deepEqual(replies, [video ? "CLIP_MATCH" : "WAV_MATCH"]);
  assert(!app.notifications.some(n => n.method === "error" || n.params.willRetry));
  console.log(JSON.stringify({ version, identity: "synthetic", executions: outputs.length, ...provider.report(thread, turn.id) }));
}
try { await run(); }
catch (error) { console.error(error); process.exitCode = 1; }
finally {
  clearInterval(timer);
  store.revoke(project);
  store.close();
  if (thread) await app.request("thread/archive", { threadId: thread }, 5000).catch(() => { process.exitCode = 1; });
  await app.stop(3000);
  process.exit(process.exitCode ?? 0);
}
