// Shared by the synthetic HTTP comparisons. Only the parent launches
// dedicated children. The children can connect only to the loopback mock.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const host = "127.0.0.1";
export const source = (base, file) => pathToFileURL(join(base, "plugin/src", file));

// Restrict both CAM listeners, including the legacy listener. The proxy's
// initial self-probe is the only non-mock TCP destination allowed at boot.
// No OS proxy discovery (reg/scutil), updates, plugin service or supervision.
export async function isolatedProxy() {
  process.once("disconnect", () => process.exit(0));
  const { MOCK_PORT, MOCK_KEY, MOCK_ROUTE, MOCK_SRC, CAM_ENGINE_PORT } = process.env;
  const port = Number(CAM_ENGINE_PORT);
  let starting = true, bound = false;
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (options, ...rest) {
    const dest = Array.isArray(options) ? options[0] : options;
    assert.equal(dest.host, host);
    assert.ok(Number(dest.port) === Number(MOCK_PORT) || (starting && Number(dest.port) === port));
    return connect.call(this, options, ...rest);
  };
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, req, reply) {
    if (event === "listening" && this.address().address === host && this.address().port === port + 1) bound = true;
    if (event === "upgrade" || event === "connect") return reply.destroy();
    if (event === "request" && (req.headers["x-trial-key"] !== MOCK_KEY ||
        req.method !== "POST" || req.url !== MOCK_ROUTE)) return req.destroy();
    return emit.apply(this, arguments);
  };
  childProcess.execFile = (...args) => queueMicrotask(() => args.at(-1)(new Error("offline")));
  syncBuiltinESMExports();
  const { routeOf } = await import(source(MOCK_SRC, "proxy-routing.ts"));
  const route = routeOf(MOCK_ROUTE, {});
  assert.equal(route?.host, host);
  assert.equal(route?.protocol, "http:");
  assert.equal(route?.port, Number(MOCK_PORT));
  assert.equal(route?.url, "/responses");
  assert.equal(route?.platform, "codex");
  const { runProxy } = await import(source(MOCK_SRC, "proxy.ts"));
  await runProxy();
  starting = false;
  assert.ok(bound && !process.exitCode, "our proxy must own the provider port");
  process.send("ready");
}

export async function listen(server, port = 0) {
  server.listen(port, host);
  await once(server, "listening");
  return server.address().port;
}

async function freePair() {
  for (let i = 0; i < 10; i++) {
    const first = net.createServer(), second = net.createServer();
    try {
      // A successful port-zero allocation need not allow an explicit
      // rebind on Windows. Probe both members using the actual bind mode.
      const port = await listen(first,process.platform==="win32" ? randomInt(25000,46000) : 0);
      if (port === 65535 || (port >= 17890 && port <= 17892)) continue;
      await listen(second, port + 1);
      return port;
    } catch (e) {
      // On Windows, port+1 can belong to an excluded range even though
      // the OS handed out the first port. Choose another ephemeral pair.
      if (e.code !== "EADDRINUSE" && !(process.platform === "win32" && e.code === "EACCES")) throw e;
    } finally {
      first.close();
      second.close();
    }
  }
  throw Error("no free loopback port pair");
}

export async function launch(base, home, mock, key, children, codex = join(home, "codex"), retry = 0) {
  const port = await freePair();
  const data = join(home, "data");
  const { registerRoute } = await import(source(base, "core/routes.ts"));
  const route = registerRoute({ platform: "codex", baseUrl: `http://${host}:${mock}` }, data);
  const path = `/__cam/routes/${route.id}/responses`;
  const env = {
    SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TMP: home, TEMP: home, TMPDIR: home, CODEX_HOME: codex, CAM_DATA_DIR: data,
    CLAUDE_CONFIG_DIR: join(home, "claude"), GEMINI_HOME: join(home, "gemini"),
    NO_PROXY: "*", CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1", CAM_ENGINE_PORT: String(port),
    MOCK_SRC: base, MOCK_KEY: key, MOCK_PORT: String(mock), MOCK_ROUTE: path,
  };
  const start = performance.now();
  const child = childProcess.fork(process.argv[1], ["--proxy", "--port", String(port), "--stay"], {
    env, cwd: home, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const closed = once(child, "close");
  children.push(async () => { child.kill(); await closed; });
  const ready = once(child, "message", { signal: AbortSignal.timeout(15_000) });
  const [msg] = await Promise.race([ready, closed]);
  if (retry < 3 && msg?.host === host && [port,port+1].includes(msg.port) &&
      ["EADDRINUSE","EACCES"].includes(msg.code)) {
    await children.pop()();
    return launch(base, home, mock, key, children, codex, retry + 1);
  }
  assert.equal(msg, "ready", "isolated loopback proxy failed to start");
  return { port: port + 1, path, startupMs: performance.now() - start };
}
