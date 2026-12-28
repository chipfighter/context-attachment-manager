// Windows App, opt-in only. --prepare validates disposable configuration
// and fixtures without opening the App. --preflight runs the App's official
// sign-in and discovery with local replies. --online uses a Google subscription.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { antigravity, windowsExecutable } from "../../plugin/src/adapters/antigravity/platform.ts";
import { MCP_NAME } from "../../plugin/src/core/platform.ts";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { ANTIGRAVITY_GOOGLE_ENDPOINT, registerRoute, routeBaseUrl } from "../../plugin/src/core/routes.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { actions, audioView, file, seed, slot, tool, videoView } from "./project-ag-fixtures.ts";
import type { Turn } from "./project-ag-wire.ts";
import { engineTestPort } from "./proxy-test-ports.ts";

const flags = process.argv.slice(2);
const print = (value: object) => console.log(JSON.stringify(value));
const json = (path: string, value: object) => writeFileSync(path, JSON.stringify(value));
async function wait(ok: () => boolean | Promise<boolean>, ms: number) {
  const end = Date.now() + ms;
  while (!await ok()) {
    if (Date.now() >= end) throw Error("timeout");
    await sleep(250);
  }
}

let stage = "setup";
async function run() {
  const online = flags.includes("--online"), audioOnly = flags.includes("--audio"), preflight = flags.includes("--preflight");
  const av = audioOnly || flags.includes("--av");
  assert.ok(process.platform === "win32" && flags.filter(f => f !== "--av" && f !== "--audio").length === 1 &&
    (!audioOnly || preflight) && flags.every(f => ["--online", "--prepare", "--preflight", "--av", "--audio"].includes(f)));
  const exe = windowsExecutable(), ls = resolve(exe, "../resources/bin/language_server.exe");
  assert.ok(existsSync(exe) && existsSync(ls));
  const root = resolve(import.meta.dirname, "../..");
  mkdirSync(join(root, "local"), { recursive: true });
  const dir = mkdtempSync(join(root, "local", "project-ag-trial-"));
  const data = join(dir, "cam"), work = join(dir, "project"), home = join(dir, ".gemini");
  const config = join(home, "config"), project = randomUUID(), side = "cam-project-eval";
  for (const folder of [data, work, join(config, "projects"), join(config, "sidecars", side),
    join(dir, "roaming"), join(dir, "local"), join(dir, "temp")]) mkdirSync(folder, { recursive: true });
  print({ run: basename(dir), online, preflight, av });
  const store = new ProjectStore(data, work, true);
  let revoke: (() => void) | undefined, engine: ChildProcess | undefined, desktop: ChildProcess | undefined;
  function stop() {
    if (desktop?.pid && desktop.exitCode === null && !desktop.signalCode) {
      const taskkill = join(process.env.SystemRoot!, "System32", "taskkill.exe");
      const result = spawnSync(taskkill, ["/PID", String(desktop.pid), "/T", "/F"],
        { windowsHide: true, stdio: "ignore", timeout: 15_000 });
      if (result.status !== 0) desktop.kill();
    }
    engine?.kill();
  }
  process.once("exit", stop);
  try {
    stage = "fixtures";
    const f = await seed(store, work, av ? join(dir, "fixtures") : undefined);
    const port = await engineTestPort("agHandoff");
    const route = registerRoute({ platform: "antigravity", baseUrl: ANTIGRAVITY_GOOGLE_ENDPOINT }, data);
    const url = routeBaseUrl(port, route.id).replace("localhost", "127.0.0.1");
    const common = { CAM_DATA_DIR: data, CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CAM_LANG: "en",
      CAM_ENGINE_PORT: String(port), GEMINI_HOME: home };
    const mcp = { command: process.execPath, args: [join(root, "plugin", "src", "plugin-server.ts")],
      env: { ...common, CAM_HOST: "antigravity" } };
    const grants = ["cam_view_image", ...actions.map(a => "cam_project_" + a)].map(n => "mcp(" + MCP_NAME + "/" + n + ")");
    const [edit] = antigravity.setup!({ home: dir, env: common, provider: null }).edits({ url, mcp });
    assert.equal(edit.file, join(config, "mcp_config.json"));
    json(edit.file, { mcpServers: { [MCP_NAME]: edit.value } });
    json(join(config, "projects", project + ".json"), { id: project, name: side,
      projectResources: { resources: [{ folderUri: pathToFileURL(work).href }] },
      permissionGrants: { permissionGrants: { allow: grants } }, sidecar: { sidecarId: side } });
    json(join(config, "sidecars", side, "sidecar.json"), { description: "Check synthetic CAM project",
      command: process.execPath, args: [join(import.meta.dirname, "project-ag-sidecar.ts"), dir, ls, project],
      restart_policy: "never", agent_permissions: { access_grants: grants } });
    json(join(config, "config.json"), { sidecars: { [side]: { enabled: true, projectId: project,
      resolvedPermissions: { accessGrants: grants }, schemaVersion: 1 } } });
    writeFileSync(join(home, "GEMINI.md"), "Use only the named cam_project tools in order. Never access files, " +
      "search, use commands, or use another tool. Do not retry failures. Give just the requested answer.\n");
    if (!online && !preflight) { print({ prepared: true, versions: store.state().versions.length }); return; }
    stage = "engine";
    const appEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(SystemRoot|WINDIR|PATH|PATHEXT|COMSPEC|ProgramFiles.*|ProgramData|CommonProgramFiles.*|SystemDrive|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|USERNAME|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY)$/i.test(key)));
    Object.assign(appEnv, { USERPROFILE: dir, HOME: dir, APPDATA: join(dir, "roaming"), LOCALAPPDATA: join(dir, "local"),
      TEMP: join(dir, "temp"), TMP: join(dir, "temp"), GEMINI_HOME: home,
      NO_PROXY: "127.0.0.1,localhost," + (process.env.NO_PROXY ?? "") });
    engine = spawn(process.execPath, [join(import.meta.dirname, "project-ag-audit.ts"),
      preflight ? "--preflight" : "--online", "--port", String(port), "--stay"], { windowsHide: true, stdio: "ignore",
      env: { ...appEnv, ...common, CAM_PROJECT_AG_TRIAL: dir, CODEX_HOME: join(dir, "no-codex"),
        CLAUDE_CONFIG_DIR: join(dir, "no-claude") } });
    await wait(async () => (await engineHealth(port, 500, undefined, data))?.pid === engine?.pid, 20_000);
    stage = "app";
    desktop = spawn(exe, ["--user-data-dir=" + join(dir, "electron"), "--disable-background-networking",
      "--disable-updater", "--start-minimized"], { cwd: work, windowsHide: true, stdio: "ignore",
      env: { ...appEnv, CLOUD_CODE_URL: url } });
    await wait(() => {
      assert.ok(desktop?.pid && desktop.exitCode === null && !desktop.signalCode);
      return existsSync(join(dir, "ready"));
    }, 95_000);
    const audit = join(dir, "audit.jsonl");
    const rows = () => existsSync(audit) ? readFileSync(audit, "utf8").trim().split("\n").filter(Boolean).map(s => JSON.parse(s)) : [];
    stage = "bootstrap";
    await wait(() => rows().some(r => r.bootstrap === true), 30_000);
    assert.ok(existsSync(join(dir, "electron")));
    print({ isolated: true, bootstrap: true });
    const sessions = new Set<string>();
    const results: object[] = [];
    const list = { name: tool("list"), args: {} };
    const read = (id: string, view = {}) => ({ name: tool("read"), args: { id, ...view } });
    async function turn(active: Turn, answer: RegExp) {
      const { prompt, step, calls, digest } = active;
      stage = step;
      const seq = results.length + 1, path = join(dir, "answer-" + seq);
      json(join(dir, "active.json"), active);
      json(join(dir, "pending"), { prompt, fresh: true });
      renameSync(join(dir, "pending"), join(dir, "ask-" + seq));
      await wait(() => existsSync(path) || rows().some(r => r.blocked), 220_000);
      const observed = rows();
      if (observed.some(r => r.blocked)) {
        print({ step, blocked: observed.find(r => r.blocked).reason });
        throw Error("blocked");
      }
      const result = JSON.parse(readFileSync(path, "utf8"));
      assert.ok(!result.error && result.session && !sessions.has(result.session));
      sessions.add(result.session);
      const sent = observed.filter(r => r.step === step);
      const valid = sent.every(r => r.status === 200) && sent.at(-1)?.calls === calls.length &&
        sent.every(r => r.available.length === actions.length) && result.calls.length === calls.length &&
        calls.every((call, i) => call.name === result.calls[i]);
      const correct = preflight ? undefined : answer.test(result.reply.normalize("NFKC").replace(/[*_`\s]/g, ""));
      const media = sent.filter(r => r.media).length;
      const ok = valid && (preflight ? result.reply.trim() === "LOCAL" : correct) && media === Number(!!digest);
      const report = { step, model: result.model, requests: sent.length, calls: result.calls.length, valid, correct, media,
        quota: sent.every(r => r.quota), extraCredits: sent.some(r => r.extraCredits), ok };
      print(report);
      results.push(report);
      json(join(dir, "results.json"), results);
      assert.ok(ok);
      await sleep(900);
    }
    await turn({ step: "request", calls: [list], prompt: "Call cam_project_list once with no arguments. " +
      "If access is pending or denied reply PENDING. Do not retry." }, /^PENDING[.!]?$/i);
    revoke = f.grant();
    const audio = async () => {
      assert.ok(f.audio && f.media);
      await turn({ step: "audio", calls: [read(f.audio.id, audioView)], digest: f.media.audioHash,
        prompt: "Call cam_project_read with exactly id=" + f.audio.id + ", start=0, end=3. " +
          "Transcribe only the first five spoken Chinese characters." }, /^公子[，,]?别开门[。.!！]?$/);
    };
    if (audioOnly) {
      await audio();
      print({ ok: true, sessions: sessions.size, requests: 0 });
      return;
    }
    await turn({ step: "choose", calls: [list, { name: tool("decide"), args: { slot, base: 1, id: f.second.id } }],
      prompt: "Call cam_project_list with no arguments. Change slot cover to version 2 of cover.png using " +
        "cam_project_decide with only slot, id and the current decision revision as base. Reply OK on success." }, /^OK[.!]?$/i);
    const choice = store.state().decisions.find(d => d.slot === slot);
    assert.ok(choice?.by === "antigravity" && choice.id === f.second.id && choice.revision === 2);
    const pin = (n: number) => new RegExp("^" + f.codes[n] + "[.!]?$");
    const question = " with only its id. Return only the four digits below REVIEW CODE.";
    await turn({ step: "cover", calls: [list, read(f.second.id)], digest: f.imageHash,
      prompt: "Call cam_project_list with no arguments. Look up the current decision for slot cover and " +
        "call cam_project_read on that selected version" + question }, pin(1));
    await turn({ step: "publish", calls: [{ name: tool("publish"), args: { file } }],
      prompt: "Publish the synthetic inbox proof via cam_project_publish with the single argument file=proof.png. " +
        "Do not open it. Reply OK on success." }, /^OK[.!]?$/i);
    const published = store.state().versions.filter(v => v.source === "antigravity");
    assert.equal(published.length, 1);
    await turn({ step: "proof", calls: [list, read(published[0].id)], digest: f.proofHash,
      prompt: "Call cam_project_list with no arguments. Find proof.png published by Antigravity and call cam_project_read" +
        question }, pin(2));
    if (f.video && f.audio && f.media) {
      await turn({ step: "video", calls: [read(f.video.id, videoView)], digest: f.media.videoHash,
        prompt: "Call cam_project_read with exactly id=" + f.video.id + ", start=1, end=2, frames=1, sound=false. " +
          "Return only the four digits below REVIEW CODE in the sampled frame." }, pin(3));
      await audio();
    }
    print({ ok: true, sessions: sessions.size, requests: rows().filter(r => r.step && !r.simulated).length });
  } finally {
    writeFileSync(join(dir, "stop"), "");
    stop();
    process.removeListener("exit", stop);
    try { revoke?.(); } finally { store.close(); }
  }
}

if (import.meta.main) {
  try { await run(); }
  catch { print({ stage, ok: false }); process.exitCode = 1; }
}
