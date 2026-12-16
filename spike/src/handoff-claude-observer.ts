// Test-only preload. Observe lifecycle messages received by the private engine, without altering them.
import { subscribe } from "node:diagnostics_channel";
import { appendFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";

const log = process.env.CAM_HANDOFF_PROBE_LOG;
if (!log || process.env.CAM_NO_ENGINE !== "1") throw Error("Requires the isolated Claude probe");
subscribe("http.server.request.start", value => {
  const { request, response } = value as { request: IncomingMessage; response: ServerResponse };
  if (request.url?.split("?")[0].endsWith("/v1/messages")) {
    appendFileSync(log, JSON.stringify({ messages: true }) + "\n");
    return;
  }
  if (request.url !== "/__cam/handoff") return;
  let data = "";
  request.on("data", chunk => { data += chunk; });
  response.once("finish", () => appendFileSync(log, JSON.stringify({
    method: request.method, panel: request.headers["x-cam-panel"], status: response.statusCode, body: JSON.parse(data),
  }) + "\n"));
});
