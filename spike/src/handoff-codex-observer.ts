// Test-only preload for the private MCP copy installed by handoff-codex-probe.ts.
// Observe native call metadata and fingerprint the real reply, without changing it.
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const log = process.env.CAM_HANDOFF_PROBE_LOG;
if (!log || process.env.CAM_NO_ENGINE !== "1") throw Error("Requires the isolated handoff fixture");
type Json = Record<string, any>;
const pending = new Map<unknown, Json>();
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const observe = process.env.CAM_HANDOFF_PROBE_DISCOVERY === "1";
const writeEvent = (event: Json) => appendFileSync(log, JSON.stringify(event)+"\n");
if (observe) writeEvent({event:"env",keys:Object.keys(process.env).filter(k=>/CODEX|THREAD|SESSION|TURN|CLIENT|WORKSPACE/.test(k)).sort(),
  thread:digest(process.env.CODEX_THREAD_ID ?? ""), cwd:digest(process.cwd())});
createInterface({input: process.stdin, crlfDelay: Infinity}).on("line", line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (observe && method!=="tools/call") {
    const meta = params?._meta ?? {};
    const thread = meta.threadId ?? meta.thread_id ?? meta["x-codex-turn-metadata"]?.thread_id ?? "";
    writeEvent({event:method,keys:Object.keys(params ?? {}),meta:Object.keys(meta),thread:digest(thread),
      paramsDigests:JSON.stringify(params ?? {}).match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi)?.map(digest)});
  }
  if (method !== "tools/call" || params.name !== "cam_view_image") return;
  const meta = params._meta ?? {};
  const turn = meta["x-codex-turn-metadata"] ?? {};
  pending.set(id, {
    thread: digest(meta.threadId ?? ""), turn: digest(turn.turn_id ?? ""),
    consistent: [turn.thread_id, meta.sessionId, turn.session_id].every(id=>id===meta.threadId),
    fork: !!turn.forked_from_thread_id, item: meta.itemId, plugin: meta.plugin_id,
  });
});
process.stdin.pause();
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = ((line: string, ...rest: any[]) => {
  const response = JSON.parse(line);
  const request = pending.get(response.id);
  if (request) {
    pending.delete(response.id);
    const content = response.result?.content;
    const marker = !response.result?.isError && content?.length === 1 && content[0].type === "text"
      && /^\[CAM_REF_V1 [^\r\n]+\]$/.test(content[0].text) ? digest(content[0].text) : null;
    appendFileSync(log, JSON.stringify({ ...request, marker }) + "\n");
  }
  return write(line, ...rest);
}) as typeof process.stdout.write;
