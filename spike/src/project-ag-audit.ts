// Opt-in App test only. Log aggregate evidence, never headers or payloads.
import { appendFileSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { sendUpstream as send, type Answer, type Outgoing, type Target } from "../../plugin/src/core/engine/upstream.ts";
import { inspectRequest, type Turn } from "./project-ag-wire.ts";

const dir = process.env.CAM_PROJECT_AG_TRIAL!;
if (!dir || process.env.GEMINI_HOME !== join(dir, ".gemini") || process.env.CAM_DATA_DIR !== join(dir, "cam"))
  throw Error("isolated App required");
const proxy = new URL("../../plugin/src/proxy.ts", import.meta.url).href;
const preflight = process.argv.includes("--preflight");
let installed = false;
registerHooks({ resolve(name, context, next) {
  if (context.parentURL !== proxy || name !== "./core/engine/upstream.ts") return next(name, context);
  installed = true;
  return { shortCircuit: true, url: import.meta.url };
} });

const profileOps = new Set(["loadCodeAssist", "fetchAvailableModels", "fetchUserInfo", "listExperiments",
  "retrieveUserQuota", "fetchAdminControls"]);
const log = (line: object) => appendFileSync(join(dir, "audit.jsonl"), JSON.stringify(line) + "\n");
function blocked(): Answer {
  const body = Readable.from([Buffer.from("{}")]);
  return { status: 403, headers: { "content-type": "application/json" }, body, proto: "http/1.1",
    reused: false, connectMs: 0, retries: 0, cancel: () => body.destroy() };
}
// Observe only model availability. Leave login, profile data and tokens to
// the App and the production proxy. Keep no model registry or quota numbers.
const available = new Set<string>();
function availability(result: Answer) {
  const chunks: Buffer[] = [];
  let size = 0;
  const observer = new Transform({
    transform(data: Buffer, _, done) {
      if ((size += data.length) <= 2 * 1024 ** 2) chunks.push(data);
      done(null, data);
    },
    flush(done) {
      try {
        const bytes = decodeBody(Buffer.concat(chunks), result.headers["content-encoding"] as string, 2 * 1024 ** 2);
        const models = JSON.parse(bytes!.toString()).models;
        available.clear();
        for (const id of Object.keys(models)) {
          const fraction = models[id]?.quotaInfo?.remainingFraction;
          if (typeof fraction === "number" && fraction >= 0.5 && fraction <= 1) available.add(id);
        }
      } catch { available.clear(); }
      done();
    }
  });
  result.body.on("error", error => observer.destroy(error));
  return { ...result, body: result.body.pipe(observer) };
}

// Scripted responses for the real App. No model request leaves this process.
function scripted(active: Turn, index: number, model: string, stream: boolean): Answer {
  const call = active.calls[index];
  const part = call ? { functionCall: { ...call, args: { ...call.args, toolSummary: "Check synthetic CAM project" } } }
    : { text: "LOCAL" };
  const data = JSON.stringify({ response: { modelVersion: model, candidates: [
    { index: 0, content: { role: "model", parts: [part] }, finishReason: "STOP" }
  ] } });
  const body = Readable.from([Buffer.from(stream ? "data: " + data + "\n\n" : data)]);
  return { status: 200, headers: { "content-type": stream ? "text/event-stream" : "application/json" },
    body, proto: "http/1.1", reused: false, connectMs: 0, retries: 0, cancel: () => body.destroy() };
}
let requests = 0;
export async function sendUpstream(target: Target, out: Outgoing, signal: AbortSignal): Promise<Answer> {
  if (!target.secure || target.port !== 443 || target.host !== "daily-cloudcode-pa.googleapis.com") return blocked();
  const op = /^\/v1internal:(\w+)(?:\?|$)/.exec(out.path)?.[1] ?? "";
  if (profileOps.has(op)) {
    const result = await send(target, out, signal);
    if (op === "loadCodeAssist") log({ bootstrap: result.status === 200 });
    return op === "fetchAvailableModels" && result.status === 200 ? availability(result) : result;
  }
  if (op !== "streamGenerateContent" && op !== "generateContent") return blocked();
  let record;
  try {
    if (!out.body || ++requests > 20) throw Error("budget");
    const bytes = decodeBody(out.body, out.headers["content-encoding"] as string);
    const active: Turn = JSON.parse(readFileSync(join(dir, "active.json"), "utf8"));
    const body = JSON.parse(bytes!.toString("utf8"));
    const inspected = inspectRequest(body, active);
    const quota = available.has(inspected.model);
    const extraCredits = !!(body.enabledCreditTypes?.length || body.request.enabledCreditTypes?.length);
    record = { ...inspected, quota, extraCredits };
    if (preflight) {
      log({ ...record, status: 200, simulated: true });
      // Give the App's native writer the time it normally gets while a
      // tool response is being generated. Do not alter the App's evidence.
      await sleep(650);
      return scripted(active, inspected.calls, inspected.model, op === "streamGenerateContent");
    }
    if (!quota || extraCredits) throw Error("budget");
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    log({ blocked: true, reason: /^(turn|missing-fetch|declarations|count|call|file|media|budget)$/.test(code) ? code : "request" });
    return blocked();
  }
  const result = await send(target, out, signal);
  log({ ...record, status: result.status });
  return result;
}

async function start() {
  const { runProxy } = await import("../../plugin/src/proxy.ts");
  if (!installed || preflight === process.argv.includes("--online")) throw Error("test observer required");
  await runProxy();
}
if (import.meta.main) void start();
