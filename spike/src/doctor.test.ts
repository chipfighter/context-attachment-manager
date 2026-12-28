// Only synthetic Codex files and a loopback listener. No client, provider or real data directory.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { BEGIN, enableNoProxy, enableProxy } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { registerRoute, routeBaseUrl } from "../../plugin/src/core/routes.ts";
import { doctor } from "../../plugin/src/doctor.ts";
import { dataDirId, ENGINE_SERVICE, versionOf } from "../../plugin/src/engine.ts";

async function fixture(t: TestContext, mode: "direct" | "cli" = "direct") {
  const root = mkdtempSync(join(tmpdir(), "cam-doctor-private-"));
  const before = process.env;
  const fixtureEnv = { ...before, CODEX_HOME: root, CAM_DATA_DIR: join(root, "data"), CAM_LANG: "en" };
  if (mode === "direct") process.env = fixtureEnv;
  const health = { ok: true, service: ENGINE_SERVICE, pid: 1234, port: 0, dataDirId: dataDirId(fixtureEnv.CAM_DATA_DIR), version: versionOf(), via: "private-proxy" };
  const reply = { status: 200 };
  const server = createServer((req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.url, "/__cam/health");
    assert.equal(req.headers["x-cam-client"], undefined);
    assert.equal(req.headers.authorization, undefined);
    res.statusCode = reply.status;
    if (reply.status === 302) res.setHeader("location", "/private-redirect");
    res.end(JSON.stringify(health));
  });
  t.after(() => {
    server.close();
    if (mode === "direct") process.env = before;
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  health.port = port;
  const config = join(root, "config.toml");
  const endpoint = `http://localhost:${port}/backend-api/codex`;
  return { root, config, port, endpoint, health, reply, fixtureEnv };
}

test("doctor detects a routing listener instead of the engine's primary port", async (t) => {
  const { port, health } = await fixture(t);
  health.port = port - 1;
  const result = await doctor(port, "zh");
  assert.match(result, /端口与本次诊断不符/);
  assert.doesNotMatch(result, /正在运行/);
});

test("doctor CLI reports a disabled plugin with a remaining proxy without exposing values or changing files", async (t) => {
  const { root, config, port, endpoint, health, fixtureEnv } = await fixture(t, "cli");
  health.version = "private-untrusted-version";
  const text = enableProxy(`[plugins."${PLUGIN_ID}"]\nenabled = false # private-note\n`, endpoint).text;
  const env = enableNoProxy("TOKEN=private-key\n", "private-name").text;
  writeFileSync(config, text);
  writeFileSync(join(root, ".env"), env);
  const cli = join(import.meta.dirname, "../../plugin/src/cam.ts");
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [cli, "doctor", "--port", String(port)], { env: fixtureEnv });
  assert.equal(stderr, "");
  assert.match(stdout, /unknown version/);
  assert.match(stdout, /disables the CAM plugin/);
  assert.match(stdout, /cam uninstall/);
  assert.doesNotMatch(stdout, /private|https?:|1234|TOKEN/);
  assert.deepEqual(readdirSync(root).sort(), [".env", "config.toml"]);
  assert.equal(readFileSync(config, "utf8"), text);
  assert.equal(readFileSync(join(root, ".env"), "utf8"), env);
});

test("doctor checks signed routes locally, uses the separate routing port and detects stale versions", async (t) => {
  const { config, port, endpoint, health } = await fixture(t);
  const provider = 'openai_base_url = "https://private.invalid/v1"\n';
  const text = enableProxy(provider + `[plugins."${PLUGIN_ID}"]\nenabled = true\n`, endpoint,
    (baseUrl) => routeBaseUrl(port, registerRoute({ platform: "codex", baseUrl }).id)).text;
  writeFileSync(config, text);
  const result = await doctor(port, "zh");
  assert.match(result, /已配置 CAM 本机代理/);
  assert.doesNotMatch(result, /private|https?:|cam uninstall|配置不完整/);
  writeFileSync(config, text.replaceAll(`localhost:${port + 1}`, `localhost:${port}`));
  assert.match(await doctor(port, "en"), /proxy port differs/);
  writeFileSync(config, text.replaceAll(/routes\/[a-f0-9]{32}/g, "routes/" + "0".repeat(32)));
  health.version = "0.0.1";
  const broken = await doctor(port, "en");
  assert.match(broken, /invalid local route/);
  assert.match(broken, /different versions/);
  assert.doesNotMatch(broken, /private|https?:|00000000/);
  health.version = "1.2.3-preview.4";
  assert.match(await doctor(port, "en"), /1\.2\.3-preview\.4/);
  health.version += "-private";
  assert.doesNotMatch(await doctor(port, "en"), /private/);
});

test("doctor distinguishes unmanaged settings, orphan NO_PROXY, malformed configuration and directory conflicts", async (t) => {
  const { root, config, port, endpoint, health } = await fixture(t);
  health.dataDirId = "private-id";
  writeFileSync(config, `openai_base_url = "${endpoint}"\n`);
  const report = await doctor(port, "en");
  assert.match(report, /different data directory/);
  assert.match(report, /without its management markers/);
  assert.doesNotMatch(report, /cam uninstall|private|https?:/);
  writeFileSync(config, 'openai_base_url = "https://private.invalid"\n');
  writeFileSync(join(root, ".env"), enableNoProxy("", "private").text);
  assert.match(await doctor(port, "en"), /NO_PROXY/);
  for (const invalid of ['secret = "private', BEGIN + "\n# private"]) {
    writeFileSync(config, invalid);
    const result = await doctor(port, "zh");
    assert.match(result, /无法读取或解析/);
    assert.doesNotMatch(result, /private|secret|cam uninstall/);
  }
  assert.match(await doctor(65535, "en"), /Invalid engine port/);
});

test("doctor leaves a busy port alone and never follows redirects or assumes a Codex installation", async (t) => {
  const { root, port, reply } = await fixture(t);
  reply.status = 503;
  assert.match(await doctor(port, "en"), /starting or busy/);
  reply.status = 302;
  const report = await doctor(port, "en");
  assert.match(report, /unexpected response/);
  assert.match(report, /No CAM plugin entry/);
  assert.doesNotMatch(report, /private|cam uninstall|reinstall/);
  assert.deepEqual(readdirSync(root), []);
});
