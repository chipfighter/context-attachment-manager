// One proxy with a loopback-only provider. The three desktop MCPs do not
// share a process, JS state or a store handle with each other or with the SDK.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import type { ProjectAction } from "../../plugin/src/core/project/types.ts";
import { ANTIGRAVITY_GOOGLE_ENDPOINT, registerRoute, routeBaseUrl } from "../../plugin/src/core/routes.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { connectProject } from "../../sdk/src/index.ts";
import { systemEnv } from "../transport/v20-replay-host.ts";
import { image } from "./claude-fixtures.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { agFixture, googleHeaders, googleRoute, profile } from "./visual-antigravity-fixtures.ts";
import type { Client, workspace } from "./visual-fixtures.ts";

type Json = Record<string, any>;
const plugin = join(import.meta.dirname, "../../plugin");
const actions: ProjectAction[] = ["list", "read", "decide", "publish"];
const tool = (action: ProjectAction) => "cam_project_" + action;

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const stopped = once(child, "exit");
  child.kill();
  await stopped;
}

function mcp(cleanup: AsyncDisposableStack, cwd: string, env: NodeJS.ProcessEnv, host: string) {
  const child = spawn(process.execPath, [join(plugin, "src/plugin-server.ts")], {
    windowsHide: true, cwd, stdio: ["pipe", "pipe", "ignore"], env: { ...env, CAM_HOST: host },
  });
  cleanup.defer(() => stop(child));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let id = 0;
  async function rpc(method: string, params: Json) {
    const reply = once(lines, "line", { signal: AbortSignal.timeout(15_000) });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, id: ++id, params }) + "\n");
    const response = JSON.parse((await reply)[0]);
    assert.equal(response.id, id);
    assert.ok(!response.error);
    return response.result as Json;
  }
  return {
    async ready() {
      await rpc("initialize", {});
      const names = (await rpc("tools/list", {})).tools.map((t: Json) => t.name);
      for (const action of actions) assert.ok(names.includes(tool(action)), host);
    },
    call: (action: ProjectAction, args: Json, meta: Json) =>
      rpc("tools/call", { name: tool(action), arguments: args, _meta: meta }),
  };
}

export async function clients(cleanup: AsyncDisposableStack, w: ReturnType<typeof workspace>) {
  const app = agFixture(w), code = w.client("codex"), first = w.client("claude");
  let forwarded: Json = {};
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    forwarded = JSON.parse(decodeBody(Buffer.concat(chunks), req.headers["content-encoding"])!.toString());
    res.writeHead(200, { "content-type": "application/json" });
    res.end(req.url === "/v1internal:loadCodeAssist" ? profile() : "{}");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  cleanup.defer(() => { provider.close(); provider.closeAllConnections(); });
  const address = provider.address(), port = await engineTestPort("handoff");
  assert.ok(address && typeof address === "object");
  const env = {
    ...systemEnv(), HOME: w.homes.codex, USERPROFILE: w.homes.codex, LOCALAPPDATA: w.root,
    TMPDIR: w.root, TEMP: w.root, TMP: w.root, CAM_DATA_DIR: w.root, CAM_ENGINE_PORT: String(port),
    CODEX_HOME: w.homes.codex, CODEX_SQLITE_HOME: w.homes.codex, CLAUDE_CONFIG_DIR: w.homes.claude,
    GEMINI_HOME: app.home, CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CAM_LANG: "en", NO_PROXY: "*",
  };
  const proxy = spawn(process.execPath, [join(import.meta.dirname, "proxy-http-fixture.ts")], {
    windowsHide: true, stdio: "ignore", cwd: w.project,
    env: { ...env, CAM_TEST_UPSTREAM_PORT: String(address.port), CAM_TEST_PROXY_PORT: String(port) },
  });
  cleanup.defer(() => stop(proxy));
  const cx = mcp(cleanup, w.project, env, "codex"), ag = mcp(cleanup, w.project, env, "antigravity");
  const cc = mcp(cleanup, w.project, { ...env, CLAUDE_CODE_SESSION_ID: first.session }, "claude");
  await Promise.all([cx.ready(), ag.ready(), cc.ready()]);
  for (let n = 0; (await engineHealth(port, 500, undefined, w.root))?.pid !== proxy.pid; n++) {
    assert.ok(n < 90 && proxy.exitCode === null, "local proxy unavailable");
    await sleep(100);
  }
  const previous = process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR = w.root;
  const sdk = await connectProject({ camRoot: plugin, project: w.project, app: "review", tenant: "studio",
    session: randomUUID(), secret: randomBytes(32) }).finally(() => {
      if (previous === undefined) delete process.env.CAM_DATA_DIR;
      else process.env.CAM_DATA_DIR = previous;
    });
  cleanup.defer(() => sdk.close());

  const base = "http://127.0.0.1:" + port;
  const route = (platform: "claude" | "antigravity", baseUrl: string) =>
    routeBaseUrl(port, registerRoute({ platform, baseUrl }, w.root).id).replace("localhost", "127.0.0.1");
  const google = route("antigravity", ANTIGRAVITY_GOOGLE_ENDPOINT);
  const anthropic = route("claude", "https://api.anthropic.com") + "/v1/messages";
  const panel = { "x-cam-panel": "1" };
  async function post(url: string, body: Json, headers: Record<string, string>) {
    // Registered providers use the proxy's adjacent routing listener.
    assert.ok([base, "http://127.0.0.1:" + (port + 1)].includes(new URL(url).origin));
    const result = await fetch(url, { method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(10_000) });
    await result.text();
    assert.ok(result.ok, url + " returned " + result.status);
  }

  const claim = () => ({ thread_id: code.session, session_id: code.session, turn_id: code.turn,
    turn_trigger: "composer", agent_path: "/root" });
  const sendCode = () => post(base + "/backend-api/codex/responses", code.json, { authorization: "Bearer synthetic",
    "chatgpt-account-id": w.account.codex, "thread-id": code.session, "x-codex-turn-metadata": JSON.stringify(claim()) });
  const codex = {
    async ask(prompt: string) { code.ask(prompt); await sendCode(); },
    finish: code.finish,
    async call(action: ProjectAction, args: Json = {}) {
      const call = randomUUID(), item = randomUUID();
      code.add({ type: "custom_tool_call", name: "exec", namespace: "functions", id: item, call_id: call,
        input: "await tools.mcp__codex_attachment_manager__" + tool(action) + "(" + JSON.stringify(args) + ")",
        status: "completed", internal_chat_message_metadata_passthrough: { turn_id: code.turn } });
      const result = await cx.call(action, args, { threadId: code.session, sessionId: code.session, itemId: item,
        callId: randomUUID(), plugin_id: PLUGIN_ID, "x-codex-turn-metadata": claim() });
      const output = result.content.map((p: Json) => p.type === "image"
        ? { type: "input_image", image_url: "data:image/png;base64," + p.data }
        : { type: "input_text", text: p.text });
      code.add({ type: "custom_tool_call_output", call_id: call, output });
      await sendCode();
      const sent = forwarded.input.filter((p: Json) => p.type === "custom_tool_call_output" && p.call_id === call);
      assert.equal(sent.length, 1);
      const picture = (p: Json) => p.type === "input_image";
      assert.deepEqual(sent[0].output.filter(picture), output.filter(picture));
      return result;
    },
  };
  const appName = (action: ProjectAction) => "mcp_context-attachment-manager_" + tool(action);
  const sendApp = () => {
    const body = app.json;
    for (const action of actions) body.request.tools[0].functionDeclarations.push({ name: appName(action) });
    return post(google + googleRoute.url, body, googleHeaders);
  };
  await post(google + "/v1internal:loadCodeAssist", {}, googleHeaders);
  const gemini = {
    async ask(prompt: string) { app.ask(prompt); await sendApp(); },
    async call(action: ProjectAction, args: Json = {}) {
      const result = await ag.call(action, args, { "antigravity.google/conversation_id": app.session,
        "antigravity.google/root_conversation_id": app.session });
      app.call(appName(action), args, result.content[0].text, result.content[1]?.data);
      await sendApp();
      const sent = forwarded.request.contents.at(-1).parts[0].functionResponse;
      assert.equal(sent.name, appName(action));
      assert.equal(sent.response.output, result.content[0].text);
      return result;
    },
  };

  function claude(c: Client) {
    const event = (event: string) => post(base + "/__cam/handoff", { event, session: c.session, promptId: c.turn }, panel);
    const send = () => post(anthropic, c.json, { authorization: "Bearer sk-ant-oat01-synthetic",
      "x-claude-code-session-id": c.session, "anthropic-version": "2023-06-01" });
    return {
      async ask(prompt: string) { c.ask(prompt); await event("prompt"); await send(); },
      async finish() { c.finish(); await event("end"); },
      async call(action: ProjectAction, args: Json = {}) {
        const id = "toolu_" + randomUUID();
        await post(base + "/__cam/claude/fetch", { op: "project", owner: first.session, session: c.session,
          call: id, prompt: c.turn, tool: tool(action), args }, panel);
        const result = await cc.call(action, args, { "claudecode/toolUseId": id });
        const name = "mcp__plugin_codex-attachment-manager_codex_attachment_manager__" + tool(action);
        c.add({ role: "assistant", content: [{ type: "tool_use", id, name, input: args }], stop_reason: "tool_use" });
        const content = result.content.map((p: Json) => p.type === "image" ? image(p.data) : p);
        c.add({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] });
        await send();
        // CAM adds an image label. Compare the response metadata and all
        // media in the provider request, independent of localized labels.
        assert.deepEqual(forwarded.messages.at(-1).content[0].content[0], content[0]);
        const pictures: Json[] = [];
        JSON.stringify(forwarded.messages, (_, block) => {
          if (block?.type === "image") pictures.push(block);
          return block;
        });
        assert.deepEqual(pictures, content.filter((p: Json) => p.type === "image"));
        return result;
      },
    };
  }
  return { codex, gemini, sdk, first: claude(first), freshClaude: () => claude(w.client("claude")) };
}
