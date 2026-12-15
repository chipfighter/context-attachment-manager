// Shared and independent engines with synthetic Codex settings. No upstream requests.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { enableProxy, proxyStatus } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { MARKETPLACE, PLUGIN } from "../../plugin/src/adapters/codex/install.ts";
import { engineHealth, ensureEngine, retireEngine, type Health } from "../../plugin/src/engine.ts";
import { engineTestPort } from "./proxy-test-ports.ts";

const direct = 'model = "synthetic"\n';

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "cam-engine-scope-"));
  const data = join(root, "data");
  const home = join(root, "codex");
  mkdirSync(data);
  mkdirSync(join(home, "plugins", "cache", MARKETPLACE, PLUGIN, "1.0.0"), { recursive: true });
  const config = join(home, "config.toml");
  const wish = join(data, "codex-engine.json");
  const port = await engineTestPort("scope");
  const env = { CAM_ENGINE_START: "child", CAM_DATA_DIR: data, CODEX_HOME: home, CLAUDE_CONFIG_DIR: join(root, "claude"), LOCALAPPDATA: join(root, "appdata") };
  const saved = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  let started: Health | undefined;
  const stop = async () => {
    if (!started) return;
    await retireEngine(port, started, "test");
    for (let i = 0; i < 100; i++) {
      try { process.kill(started.pid, 0); } catch { started = undefined; return; }
      await sleep(30);
    }
    assert.fail("synthetic engine did not retire");
  };
  t.after(async () => {
    try { await stop(); } finally {
      for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  const start = async (client: string) => {
    const result = await ensureEngine({ port, client });
    assert.equal(result.state, "started");
    assert.ok(result.health);
    started = result.health;
    return started;
  };
  return { data, home, config, wish, port, start, stop, read: () => readFileSync(config, "utf8") };
}

test("an independent engine never adopts the Codex proxy, even on a matching health check", async t => {
  const e = await fixture(t);
  const managed = enableProxy(direct, "http://localhost:17891/backend-api/codex").text;
  writeFileSync(e.config, managed);
  const started = await e.start("antigravity");
  assert.equal((await engineHealth(e.port, 1000, "codex", e.data))?.pid, started.pid);
  assert.equal((await ensureEngine({ port: e.port, client: "claude" })).health?.pid, started.pid);
  assert.equal(existsSync(e.wish), false, "a managed block from another installation is not consent");
  assert.equal(e.read(), managed);
});

test("a stale wish cannot reroute Codex until its own client joins the shared engine", async t => {
  const e = await fixture(t);
  writeFileSync(e.config, direct);
  writeFileSync(e.wish, '{"on":true}');
  const started = await e.start("antigravity");
  assert.equal(e.read(), direct);
  process.env.CAM_DATA_DIR = join(e.data, "other");
  assert.equal((await ensureEngine({ port: e.port, client: "codex" })).state, "failed");
  process.env.CAM_DATA_DIR = e.data;
  process.env.CODEX_HOME = join(e.home, "other");
  await ensureEngine({ port: e.port, client: "codex" });
  process.env.CODEX_HOME = e.home;
  assert.equal(e.read(), direct);
  assert.equal(existsSync(join(e.data, "config-backup")), false);
  assert.equal((await ensureEngine({ port: e.port, client: "codex" })).health?.pid, started.pid);
  assert.equal(proxyStatus(e.read()).url, `http://localhost:${e.port}/backend-api/codex`);
});

test("Codex starts maintenance, but the next engine on the same port needs its own registration", async t => {
  const e = await fixture(t);
  writeFileSync(e.config, direct);
  writeFileSync(e.wish, '{"on":true}');
  await e.start("codex");
  assert.equal(proxyStatus(e.read()).enabled, true);
  await e.stop();
  writeFileSync(e.config, direct);
  await e.start("claude");
  await engineHealth(e.port, 1000, "codex", e.data);
  assert.equal(e.read(), direct);
});

for (const client of ["antigravity", "codex"]) {
  test(`plugin removal on idle exit of an engine registered by ${client}`, async t => {
    const e = await fixture(t);
    const managed = enableProxy(direct, `http://localhost:${e.port}/backend-api/codex`).text;
    writeFileSync(e.config, managed);
    writeFileSync(e.wish, '{"on":true}');
    // Run the real exit handler in a disposable process. Simulate the process list and skip idle time.
    const script = `
      import childProcess from "node:child_process";
      import { renameSync } from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { join } from "node:path";
      import { mock } from "node:test";
      import { setImmediate } from "node:timers/promises";
      import { runProxy } from ${JSON.stringify(new URL("../../plugin/src/proxy.ts", import.meta.url).href)};
      import { ensureEngine } from ${JSON.stringify(new URL("../../plugin/src/engine.ts", import.meta.url).href)};
      process.argv.push("--port", "${e.port}");
      mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
      await runProxy();
      const { health } = await ensureEngine({ port: ${e.port}, client: "${client}" });
      if (health?.pid !== process.pid) process.exit(2);
      mock.method(childProcess, "execFile", (_file, _args, _options, done) => done(null, ""));
      syncBuiltinESMExports();
      const remove = () => renameSync(join(process.env.CODEX_HOME, "plugins"), join(process.env.CODEX_HOME, "removed"));
      // For Antigravity exercise several periodic checks. For Codex only the final check sees removal.
      if ("${client}" === "antigravity") remove();
      mock.timers.tick(60_000);
      await setImmediate();
      if ("${client}" === "codex") remove();
      mock.timers.tick(15_000);
      await setImmediate();
      process.exit(3);
    `;
    await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { windowsHide: true, timeout: 15_000 });
    assert.equal(e.read(), client === "codex" ? direct : managed);
    assert.equal(JSON.parse(readFileSync(e.wish, "utf8")).on, client !== "codex");
  });
}
