// A test-only transport: run the real engine against a plaintext loopback upstream.
// No credentials, real conversations, external TLS connections, or production hooks are used.
import net from "node:net";
import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";
import workers from "node:worker_threads";
import { fileURLToPath } from "node:url";

const upstreamPort = Number(process.env.CAM_TEST_UPSTREAM_PORT);
if (!upstreamPort) throw new Error("missing synthetic upstream port");
// The proxy uses http.request over an already-connected TLS socket. A plain local socket exercises the same HTTP
// lifecycle; only the TLS handshake is replaced, in this isolated child process.
// v0.12: CAM_TEST_UPSTREAM_H2=1, the handshake agrees on HTTP/2 (ALPN "h2"), for an HTTP/2 upstream speaking it in
// the clear; otherwise no protocol is agreed and the engine uses HTTP/1.1, as with a service that offers no HTTP/2.
// A second listener lets a single engine exercise both ALPN offers during recovery.
const http1Port = Number(process.env.CAM_TEST_UPSTREAM_H1_PORT);
// Recovery tests advance the proxy's wall clock between real loopback requests.
if (http1Port && process.send) {
  const now = Date.now;
  let offset = 0;
  Date.now = () => now() + offset;
  process.on("message", (ms: number) => {
    offset += ms;
    process.send!(offset);
  });
}
tls.connect = ((options: tls.ConnectionOptions, callback: () => void) => {
  const http1Only = http1Port && !(Array.isArray(options.ALPNProtocols) && options.ALPNProtocols.includes("h2"));
  const socket = net.connect(http1Only ? http1Port : upstreamPort, "127.0.0.1", () => {
    const delay = Number(process.env.CAM_TEST_CONNECT_DELAY ?? 0);
    if (delay) setTimeout(callback, delay).unref(); else callback();
  });
  if (!http1Only && process.env.CAM_TEST_UPSTREAM_H2 === "1") Object.assign(socket, { alpnProtocol: "h2" });
  return socket;
}) as typeof tls.connect;
const scriptUrl = new URL("../../plugin/src/proxy.ts", import.meta.url);
const script = fileURLToPath(scriptUrl);
// CAM_TEST_ENGINE_ARGS: more of the engine's own flags, e.g. --force-http.
const more = (process.env.CAM_TEST_ENGINE_ARGS ?? "").split(" ").filter(Boolean);
if (more.includes("--test-no-workers")) {
  workers.Worker = new Proxy(workers.Worker, { construct() { throw Error("worker startup failed"); } });
  syncBuiltinESMExports();
  more.splice(more.indexOf("--test-no-workers"), 1);
}
process.argv = [process.execPath, script, "--stay", "--port", process.env.CAM_TEST_PROXY_PORT!, ...more];
await import(scriptUrl.href);
