// Opt-in subscription guard. The CLI owns the login and the real thread
// lifecycle. Neither credentials nor user configuration are copied.
import assert from "node:assert/strict";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { decodeBody, encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { sendUpstream, type Outgoing, type Target } from "../../plugin/src/core/engine/upstream.ts";
import { AppServer } from "./appserver.ts";
import { model } from "./review-codex-probe-peer.ts";
import { privateText } from "./review-codex-probe-wire.ts";

type Json = Record<string, any>;
const server = "codex_attachment_manager";
const optedIn = () => process.argv[2] === "--online" && process.platform === "win32" && !!process.env.CAM_REVIEW_PROFILE;

async function quota(app: AppServer) {
  const { account } = await app.request("account/read", { refreshToken: false });
  assert(account?.type === "chatgpt" && ["plus", "pro", "prolite", "promax"].includes(account.planType));
  const limits = await app.request("account/rateLimits/read", {});
  const bucket = limits.rateLimits, c = bucket?.credits;
  assert(limits.ordinaryUsageAllowed === true && c?.hasCredits === false && c.unlimited === false &&
    (c.balance == null || /^0(\.0+)?$/.test(c.balance)), "Requires included usage only");
  const buckets = [bucket, ...Object.values(limits.rateLimitsByLimitId ?? {})
    .filter((v: any) => v?.normalModelSlug === model || v?.limitId === model)] as Json[];
  assert(buckets.every(b => b?.primary && [b.primary, b.secondary].filter(Boolean)
    .every(w => Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent < 90) &&
    !b.rateLimitReachedType && !b.spendControlReached), "Insufficient quota");
  return limits.accountId;
}

export async function isolate(start: () => AppServer, options: string[]) {
  assert(optedIn());
  // Disable the merged registry for this process before creating any threads.
  const app = start();
  try {
    await app.initialize({ experimentalApi: true });
    const { config } = await app.request("config/read", { includeLayers: false });
    for (const kind of ["mcp_servers", "plugins"]) {
      for (const name of Object.keys(config[kind] ?? {})) {
        if (kind === "mcp_servers" && name === server) continue;
        assert(/^[\w@-]+$/.test(name));
        options.push(kind + "." + JSON.stringify(name) + ".enabled=false");
      }
    }
  } finally { await app.stop(3000); }
}

export async function subscription(app: AppServer, url: string, report: (row: Json) => void) {
  assert(optedIn());
  const { config } = await app.request("config/read", { includeLayers: false });
  assert(config.openai_base_url === url && config.model_provider === "openai" &&
    config.chatgpt_base_url === "https://chatgpt.com" && config.forced_login_method === "chatgpt" &&
    config.model === model && config.model_reasoning_effort === "low" && config.service_tier === "default" &&
    config.web_search === "disabled" && !config.model_instructions_file && !config.developer_instructions);
  assert(Object.values(config.plugins ?? {}).every((s: any) => s.enabled === false));
  assert(Object.entries(config.mcp_servers ?? {}).every(([name, s]) => name === server || (s as Json).enabled === false));
  const own = config.mcp_servers?.[server];
  assert(own?.command === process.execPath && own?.args?.length === 1 &&
    own.args[0] === join(import.meta.dirname, "../../plugin/src/plugin-server.ts") &&
    own.env?.CODEX_HOME === process.env.CODEX_HOME && own.env?.CAM_DATA_DIR === process.env.CAM_DATA_DIR);
  const { data } = await app.request("model/list", { modelProvider: "openai", includeHidden: false, limit: 100 });
  assert(data.some((m: Json) => m.model === model && m.inputModalities.includes("image") &&
    m.supportedReasoningEfforts.some((o: Json) => o.reasoningEffort === "low")));
  let account = await quota(app), busy = false, stopped = false;
  const usage = { requests: 0, input: 0, cached: 0, output: 0 };
  report({ subscriptionOnly: true, model, effort: "low", maxRequests: 14, input: 150000, output: 4000 });
  return async (target: Target, out: Outgoing, signal: AbortSignal, raw: Buffer, meta: Json) => {
    assert(!busy && !stopped && optedIn());
    busy = true;
    let stage = "scope";
    try {
      const h = out.headers, id = h["chatgpt-account-id"];
      assert(target.host === "chatgpt.com" && target.port === 443 && target.secure &&
        out.method === "POST" && out.path === "/backend-api/codex/responses" && h.host === target.host &&
        !h["x-api-key"] && /^Bearer (?!sk-)\S+$/.test(String(h.authorization)) &&
        typeof id === "string" && id && (!account || account === id));
      account = id;
      assert(!meta.parent_thread_id && !meta.forked_from_thread_id && meta.thread_id && meta.turn_id);
      stage = "quota";
      const current = await quota(app);
      // Reserve the size of the entire next wire payload plus protocol
      // overhead before dispatch. Never use a previous cache hit as credit.
      assert((!current || current === account) && usage.requests < 14 &&
        usage.input + raw.length + 2048 <= 150000 && usage.output < 4000);
      const body = encodeBody(raw, h["content-encoding"] as string | undefined);
      const headers = { ...h, "content-length": String(body.length), "x-codex-turn-metadata":
        JSON.stringify({ thread_id: meta.thread_id, session_id: meta.thread_id, turn_id: meta.turn_id }) };
      for (const [name, value] of Object.entries(headers)) {
        if (name !== "authorization") assert(!privateText.test(String(value)) && !/%(?:2f|5c)/i.test(String(value)));
      }
      stage = "subscription";
      report({ dispatch: ++usage.requests });
      const result = await sendUpstream(target, { ...out, body, headers }, AbortSignal.any([signal, AbortSignal.timeout(65000)]));
      const reply = await buffer(result.body);
      if (result.status !== 200) report({ status: result.status });
      assert(result.status === 200 && !result.retries);
      stage = "usage";
      const sse = decodeBody(reply, result.headers["content-encoding"] as string | undefined)!.toString();
      const line = sse.split(/\r?\n/).find(s => s.startsWith("data:") && s.includes('"response.completed"'));
      const response = line && JSON.parse(line.slice(5)).response, u = response?.usage;
      assert(response?.model === model && Number.isSafeInteger(u?.input_tokens) && Number.isSafeInteger(u.output_tokens));
      usage.input += u.input_tokens;
      usage.output += u.output_tokens;
      usage.cached += u.input_tokens_details?.cached_tokens ?? 0;
      report({ usage });
      for (const item of response.output) {
        if (item.type.endsWith("_call")) assert((item.type === "custom_tool_call" && item.name === "exec") ||
          (item.type === "function_call" && item.name === "wait"));
      }
      return { ...result, body: Readable.from([reply]) };
    } catch {
      stopped = true;
      report({ stop: stage, usage });
      throw Error("Subscription probe stopped");
    } finally { busy = false; }
  };
}
