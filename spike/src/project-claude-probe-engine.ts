// Isolated engine preload. Give the synthetic loopback provider the same
// account evidence as a signed-in request, without changing the CLI's bytes.
import assert from "node:assert/strict";
import { subscribe } from "node:diagnostics_channel";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { registerHooks } from "node:module";
import { basename, join } from "node:path";
import { CLAUDE_HOST } from "../../plugin/src/adapters/claude/engine.ts";
import { sendUpstream as forward } from "../../plugin/src/core/engine/upstream.ts";
import { locateNativeSession } from "../../plugin/src/core/handoff/location.ts";
import { handoffPeer as verify } from "../../plugin/src/handoff-scope.ts";
export { projectPeer } from "../../plugin/src/handoff-scope.ts";
import { ProjectIdentities as Identities } from "../../plugin/src/project-identity.ts";

const home = process.env.HOME!, base = new URL(process.env.ANTHROPIC_BASE_URL!);
assert(/^project-claude-/.test(basename(home)) && process.env.CAM_NO_ENGINE === "1" &&
  process.env.CLAUDE_CONFIG_DIR === join(home, "config") && process.env.CAM_DATA_DIR === join(home, "data") &&
  process.env.ANTHROPIC_API_KEY === "sk-ant-local-dummy-no-upstream" && !process.env.ANTHROPIC_AUTH_TOKEN &&
  base.protocol === "http:" && base.hostname === "127.0.0.1" && base.port);
const accountFile = join(home, "owner.json");
let account: { accountUuid: string; organizationUuid: string } | undefined;
const mirror = join(home, "mirror");
mkdirSync(join(mirror, "projects", "fixture"), { recursive: true });
let sessionId = "";
const proxy = new URL("../../plugin/src/proxy.ts", import.meta.url).href;
const intercept = new Set(["./handoff-scope.ts", "./project-identity.ts", "./core/engine/upstream.ts"]);
registerHooks({ resolve(name, context, next) {
  return context.parentURL === proxy && intercept.has(name) ? { shortCircuit: true, url: import.meta.url } : next(name, context);
} });

export const handoffPeer: typeof verify = (route, headers, ws) => {
  assert(!ws && route.platform === "claude" && route.protocol === base.protocol && route.host === base.hostname &&
    route.port === Number(base.port) && !headers.authorization && headers["x-api-key"] === process.env.ANTHROPIC_API_KEY);
  if (!existsSync(accountFile)) return verify(route, headers, ws);
  account ??= JSON.parse(readFileSync(accountFile, "utf8"));
  return verify({ ...route, protocol: "https:", host: CLAUDE_HOST, port: 443 },
    { ...headers, "x-api-key": undefined, authorization: "Bearer sk-ant-oat01-synthetic" });
};
export class ProjectIdentities extends Identities {
  constructor(...[homes, ...options]: ConstructorParameters<typeof Identities>) {
    super({ ...homes, claude: mirror }, ...options);
  }
  override observe(...[peer, json]: Parameters<Identities["observe"]>) {
    if (peer?.host !== "claude") return super.observe(peer, json);
    const user = JSON.parse(json.metadata.user_id);
    assert(account && !user.account_uuid && user.session_id === peer.session);
    sessionId = peer.session;
    const user_id = JSON.stringify({ ...user, account_uuid: account.accountUuid });
    super.observe(peer, { ...json, metadata: { ...json.metadata, user_id } });
  }
}
export const sendUpstream: typeof forward = (target, out, signal) => {
  assert(!target.secure && !target.via && target.host === base.hostname && target.port === Number(base.port));
  return forward(target, out, signal);
};

// Capture what the engine actually receives from PreToolUse and from MCP.
subscribe("http.server.request.start", value => {
  const { request, response } = value as { request: IncomingMessage; response: ServerResponse };
  if (!["/__cam/claude/fetch", "/__cam/project-identity"].includes(request.url!)) return;
  if (account && request.url === "/__cam/project-identity" && !request.headers["x-cam-hello"]) {
    // Mirror the actual CLI transcript at call time. Add only the account
    // record missing in API-key mode, leaving every native row untouched.
    const source = locateNativeSession("claude", sessionId, process.env.CLAUDE_CONFIG_DIR!);
    const target = join(mirror, "projects", "fixture", sessionId + ".jsonl");
    const first = JSON.stringify({ type: "session-owner", sessionId, ...account });
    let previous = existsSync(target) ? readFileSync(target, "utf8") : "";
    const copy = () => {
      const raw = readFileSync(source, "utf8");
      assert(!raw.includes('"type":"session-owner"'));
      const next = first + "\n" + raw.slice(0, raw.lastIndexOf("\n") + 1);
      assert(next.startsWith(previous));
      if (next !== previous) appendFileSync(target, next.slice(previous.length));
      previous = next;
    };
    // The CLI can still be flushing the current prompt during the RPC.
    copy();
    const timer = setInterval(copy, 15);
    response.once("close", () => clearInterval(timer));
  }
  const parts: Buffer[] = [];
  request.on("data", part => parts.push(part));
  response.once("finish", () => {
    if (!parts.length) return;
    const { op, owner, session, call, prompt, tool, args, name, meta } = JSON.parse(Buffer.concat(parts).toString());
    appendFileSync(join(home, "calls.jsonl"), JSON.stringify({
      op: op ?? "rpc", status: response.statusCode, owner, session, call: call ?? meta?.["claudecode/toolUseId"],
      prompt, tool: tool ?? name, args,
    }) + "\n");
  });
});
