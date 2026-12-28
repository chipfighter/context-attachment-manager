// The offline driver can only return a local SSE stream. No transport
// other than the opted-in, metered HTTP callback can reach a provider.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { Readable } from "node:stream";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import type { Outgoing, Answer, Target, sendUpstream as Send } from "../../plugin/src/core/engine/upstream.ts";
export * from "../../plugin/src/core/engine/transport.ts";

type Json = Record<string, any>;
export const account = "offline-review-account", model = "gpt-6.2-sol";
export const connectUpstream = async () => { throw Error("Unexpected transport"); };
let answer: (q: Json, meta: Json, target: Target, out: Outgoing, signal: AbortSignal) => string | undefined | Promise<Answer>;
let seq = 0;
export const sendUpstream: typeof Send = async (target, out, signal) => {
  assert(target.secure && target.host === "chatgpt.com" && target.port === 443);
  assert(out.method === "POST" && out.path === "/backend-api/codex/responses" && out.body);
  const live = process.argv[2] === "--online";
  if (!live) assert(out.headers.authorization === "Bearer offline-review" && out.headers["chatgpt-account-id"] === account);
  const q = JSON.parse(decodeBody(out.body, out.headers["content-encoding"] as string | undefined)!.toString());
  assert(q.model === model && q.stream && q.reasoning?.effort === "low" && !q.previous_response_id &&
    (!q.service_tier || q.service_tier === "default"));
  const code = answer(q, JSON.parse(String(out.headers["x-codex-turn-metadata"])), target, out, signal);
  assert(live === (code instanceof Promise));
  if (code instanceof Promise) return code;
  const n = ++seq;
  const item = code ? { type: "custom_tool_call", name: "exec", namespace: "functions", status: "completed",
    id: "ctc_" + n, call_id: "call_" + n, input: code }
    : { type: "message", role: "assistant", status: "completed", id: "msg_" + n,
      content: [{ type: "output_text", text: "OK", annotations: [] }] };
  const response = { id: "resp_" + n, model, status: "in_progress", output: [] };
  const events = [
    { type: "response.created", response },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { ...response, status: "completed", output: [item],
      usage: { input_tokens: 1000, output_tokens: 10, total_tokens: 1010, input_tokens_details: { cached_tokens: 0 } } } },
  ];
  const body = Readable.from(events.map(e => Buffer.from("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n")));
  return { status: 200, headers: { "content-type": "text/event-stream" }, body, proto: "http/1.1", reused: false,
    connectMs: 0, retries: 0, cancel: () => body.destroy() };
};

export async function engine(respond: typeof answer) {
  answer = respond;
  const proxy = new URL("../../plugin/src/proxy.ts", import.meta.url).href;
  const pending = new Set(["./core/engine/upstream.ts", "./core/engine/transport.ts"]);
  registerHooks({ resolve(name, context, next) {
    if (context.parentURL !== proxy || !pending.delete(name)) return next(name, context);
    return { shortCircuit: true, url: import.meta.url };
  } });
  const { runProxy } = await import(proxy);
  assert(!pending.size, "Missing simulated transport");
  await runProxy();
}
