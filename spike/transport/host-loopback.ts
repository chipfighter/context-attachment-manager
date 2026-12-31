// Loopback request validation and minimal sanitized environment helpers for offline host probes.
import type { IncomingMessage } from "node:http";

export function loopbackRequest(req: IncomingMessage) {
  return req.socket.remoteAddress === "127.0.0.1" && req.socket.localAddress === "127.0.0.1" &&
    req.headers.host === "127.0.0.1:" + req.socket.localPort && !req.headers.origin &&
    (req.url === "/backend-api/codex/responses" || req.url === "/responses");
}

// Never inherit account, host, package manager, proxy or Node settings.
export function systemEnv() {
  return Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => /^(path|pathext|systemroot|windir|comspec|systemdrive|lang)$/i.test(name)));
}
