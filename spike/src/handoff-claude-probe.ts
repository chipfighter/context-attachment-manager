// node spike/src/handoff-claude-probe.ts [--source | --clear] [--lang en] [--keep]
// A real Claude CLI session with the checkout's hooks, MCP server and engine. All state is temporary.
// Only the loopback Messages endpoint is scripted. No credentials, account or session id supplied by the user.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { claudeIdentity } from "../../plugin/src/adapters/claude/engine.ts";
import { loadClaudeIndex } from "../../plugin/src/adapters/claude/claude-index.ts";
import { applyHandoff, wirePrompt, type Offer } from "../../plugin/src/adapters/protocols/handoff.ts";
import { isEntryPoint } from "../../plugin/src/core/entry.ts";
import { newRef, receiptKey, verifyReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { nativeSession } from "../../plugin/src/handoff-native.ts";
import { testImages } from "./testkit.ts";
import { Session } from "./claude-session.ts";

type Json = Record<string, any>;
const repo = resolve(import.meta.dirname, "../..");
const tool = "mcp__plugin_codex-attachment-manager_codex_attachment_manager__cam_view_image";
const key = "sk-ant-local-dummy-no-upstream";
const text = (text: string) => ({ type: "text", text });
const blocks = (content: string | Json[]): Json[] => typeof content === "string" ? [text(content)] : content;
// During an active request the last row can still be in flight. Only count complete records.
const records = (file: string): Json[] => readFileSync(file, "utf8").split("\n").slice(0, -1).filter(Boolean).map(line => JSON.parse(line));

function sendMessage(res: ServerResponse, req: Json, block: Json) {
  const use = block.type === "tool_use";
  const message = { id: "msg_" + randomUUID(), type: "message", role: "assistant",
    model: req.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } };
  const stop_reason = use ? "tool_use" : "end_turn";
  if (!req.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ...message, content: [block], stop_reason }));
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const emit = (type: string, data: Json = {}) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
  emit("message_start", { message });
  emit("content_block_start", { index: 0, content_block: use ? { ...block, input: {} } : text("") });
  emit("content_block_delta", { index: 0, delta: use ?
    { type: "input_json_delta", partial_json: JSON.stringify(block.input) } :
    { type: "text_delta", text: block.text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 20 } });
  emit("message_stop");
  res.end();
}

function environment(home: string, url: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["PATH", "PATHEXT", "SystemRoot", "WINDIR", "COMSPEC", "ProgramFiles", "ProgramFiles(x86)"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return { ...env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, TMPDIR: home,
    CAM_DATA_DIR: join(home, "data"), CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CODEX_HOME: join(home, "codex"),
    CLAUDE_CONFIG_DIR: join(home, "config"), ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: key,
    HTTP_PROXY: url, HTTPS_PROXY: url, ALL_PROXY: url, NO_PROXY: "127.0.0.1,localhost",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", ENABLE_TOOL_SEARCH: "false" };
}

function prepare(home: string, port: number, env: NodeJS.ProcessEnv): string {
  const root = join(home, "fixture");
  cpSync(join(repo, "hooks"), join(root, "hooks"), { recursive: true });
  const register = join(root, "hooks", "register.js");
  const mod = readFileSync(register, "utf8");
  assert(mod.includes("const ENGINE_PORT = 17891"));
  writeFileSync(register, mod.replace("const ENGINE_PORT = 17891", "const ENGINE_PORT = " + port));
  const manifest = JSON.parse(readFileSync(join(repo, ".claude-plugin", "plugin.json"), "utf8"));
  const server = manifest.mcpServers.codex_attachment_manager;
  server.command = process.execPath;
  server.args = [join(repo, "plugin/src/plugin-server.ts")];
  Object.assign(server.env, { CAM_DATA_DIR: env.CAM_DATA_DIR, CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CAM_ENGINE_PORT: String(port) });
  mkdirSync(join(root, ".claude-plugin"));
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify(manifest));
  return root;
}

function transcript(home: string, session: string): Json[] {
  assert.match(session, /^[a-f0-9-]{36}$/i);
  const projects = join(home, "config/projects");
  if (!existsSync(projects)) return [];
  const files = readdirSync(projects).map(p => join(projects, p, session + ".jsonl")).filter(existsSync);
  assert(files.length < 2);
  return files.length ? records(files[0]).filter(r => r.type === "user" || r.type === "assistant") : [];
}

const original = () => [testImages.redSquare(), testImages.blueCircle(), testImages.whiteTriangle()].map(data => ({
  type: "image", source: { type: "base64", media_type: "image/png", data: data.toString("base64") },
}));
const sample = {
  zh: {
    choose: "极光工作台审核页的三版草稿。第一版不用了。第二版就这么定。第三版不用了。",
    next: ["继续审核页的设计，核对定稿上的四位码。", "谢谢。"],
    subject: "界面:极光工作台·审核页｜", notes: ["红色方块", "蓝色圆形", "白色三角"], reply: "采用第二版。",
  },
  en: {
    choose: "Here are three drafts of the Aurora review page. Use the second version. Discard the first and third.",
    next: ["Continue with the review page and check the four-digit code on the final version.", "Thanks."],
    subject: "UI:Aurora review page | ", notes: ["red square", "blue circle", "white triangle"], reply: "Version two.",
  },
};

// Replay the captured bodies in memory. The real loopback route is deliberately ineligible.
// Provide a fixture grant for two synthetic images in reverse order, never a real account.
function replay(requests: Json[], key: Buffer, session: string, id: string, ids: string[], prompt: string) {
  const pictures = original().reverse().slice(0, 2).map(b => b.source.data);
  const offer: Offer = {
    prompt, brief: "Synthetic visual handoff",
    take: (marker, call, asked) => {
      const signed = verifyReceipt(marker, key, "claude", session, "", call);
      if (!signed || call !== id || !asked || asked.length !== ids.length ||
          ids.some((ref, i) => ref !== signed[i] || ref !== asked[i])) return null;
      return ids.map((ref, i) => ({ ref, data: pictures[i] }));
    },
  };
  const [first, toolResult, next] = requests.map(r => r.messages);
  assert.deepEqual(wirePrompt("claude", first), { prompt, initial: true, uploads: [] });
  assert.deepEqual(wirePrompt("claude", toolResult), { prompt, initial: false, uploads: [] });
  assert.equal(applyHandoff("claude", first, offer)?.images, 0);
  const patched = applyHandoff("claude", toolResult, offer);
  assert.equal(patched?.images, 2);
  const sent = patched.list.at(-1)!.content[0].content;
  assert.deepEqual(sent.filter((b: Json) => b.type === "image").map((b: Json) => b.source.data), pictures);
  assert.deepEqual(sent.filter((b: Json) => b.type === "text").map((b: Json) => b.text), ids);
  const changed = structuredClone(toolResult);
  changed.at(-2).content[0].input.ids.reverse();
  assert.equal(applyHandoff("claude", changed, offer)?.images, 0);
  assert.equal(applyHandoff("claude", next, offer), null);
  assert(!JSON.stringify(requests).includes('"type":"image"'), "replay mutated the host request");
}

// Shared with the local image-fetch probe. Both clients use disposable homes and loopback only.
export const fixture = { tool, key, text, blocks, sendMessage, transcript };

export async function startFixture(home: string, mock: ReturnType<typeof createServer>, lang: "zh" | "en", enginePreload?: URL) {
  const cwd = join(home, "project");
  mock.on("connect", (_req, socket) => socket.destroy());
  const bound = async (server: typeof mock) => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    return address.port;
  };
  let engine;
  try {
    const env = environment(home, "http://127.0.0.1:" + await bound(mock));
    env.CAM_LANG = lang;
    mkdirSync(cwd);
    mkdirSync(env.CLAUDE_CONFIG_DIR!);
    let port = 0;
    for (let attempt = 0; !port && attempt < 20; attempt++) {
      const choice = randomInt(20000, 40000);
      const servers = [createServer(), createServer()];
      try {
        for (const [index, server] of servers.entries()) {
          server.listen(choice + index, "127.0.0.1");
          await once(server, "listening");
        }
        port = choice;
      } catch (err) { if (!["EADDRINUSE", "EACCES"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err; }
      finally { for (const server of servers) server.close(); }
    }
    assert(port, "no free loopback ports");
    const plugin = prepare(home, port, env);
    const observer = new URL("./handoff-claude-observer.ts", import.meta.url).href;
    const lifecycle = join(home, "hooks.jsonl");
    const preload = enginePreload ? ["--import", enginePreload.href] : [];
    engine = spawn(process.execPath, ["--import", observer, ...preload, join(repo, "plugin/src/proxy.ts"), "--port", String(port), "--stay"],
      { cwd, env: { ...env, CAM_HANDOFF_PROBE_LOG: lifecycle }, windowsHide: true, stdio: ["ignore", "ignore", "inherit"] });
    for (let i = 0; ; i++) {
      assert(engine.exitCode === null && i < 100, "isolated engine failed to start");
      const health = await fetch("http://127.0.0.1:" + port + "/__cam/health", { signal: AbortSignal.timeout(500) }).catch(() => null);
      if (health?.ok) {
        assert.equal((await health.json()).pid, engine.pid);
        break;
      }
      await sleep(100);
    }
    return { env, plugin, cwd, lifecycle, engine };
  } catch (err) {
    if (engine && engine.exitCode === null) engine.kill();
    throw err;
  }
}

type Options = { source?: boolean; clear?: boolean; keep?: boolean; lang?: "en" | "zh" };
export async function probe({ source = false, clear = false, keep = false, lang = "zh" }: Options = {}) {
  assert(!(source && clear), "use --clear with the receiving session");
  const base = keep ? join(repo, "local") : tmpdir();
  mkdirSync(base, { recursive: true });
  const home = realpathSync(mkdtempSync(join(base, "cam-cc-")));
  const id = "toolu_" + randomUUID(), ids = [newRef(), newRef()];
  const copy = sample[lang];
  const prompts = source ? [copy.choose] : copy.next;
  const sourceReply = [...copy.notes.map((note, i) => `[//]: # (cam IMG-00${i + 1} ${copy.subject}${note})`), copy.reply].join("\n");
  const requests: Json[] = [], onDisk: number[] = [], atResult: number[] = [];
  const routes = new Set<string>();
  let error: unknown, sessionId = "", replacement = "";
  const mock = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url?.split("?")[0] !== "/v1/messages" || req.headers["x-api-key"] !== key) {
      res.writeHead(403).end();
      return;
    }
    try {
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
      assert(req.socket.localAddress === "127.0.0.1");
      routes.add("http://127.0.0.1:" + req.socket.localPort + req.url);
      const identity = claudeIdentity(req.headers);
      assert(identity.sessionId);
      sessionId ||= identity.sessionId;
      assert.deepEqual(identity, { sessionId: replacement || sessionId, agentId: null });
      onDisk.push(transcript(home, identity.sessionId).length);
      const meta = JSON.parse(body.metadata.user_id);
      assert.equal(meta.session_id, identity.sessionId);
      assert(!meta.account_uuid, "dummy API key should not supply an account");
      assert.deepEqual(body.tools.map((t: Json) => t.name), [tool]);
      requests.push(body);
      assert(requests.length <= (source ? 1 : clear ? 4 : 3));
      const use = { type: "tool_use", name: tool, id, input: { ids } };
      sendMessage(res, body, source ? text(sourceReply) : requests.length === 1 ? use : text("OK"));
    } catch (err) {
      error ??= err;
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Local fixture mismatch" } }));
    }
  });
  let engine, cli;
  try {
    const started = await startFixture(home, mock, lang);
    engine = started.engine;
    const { env, plugin, lifecycle, cwd } = started;
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--model", "sonnet", "--effort", "low", "--tools", "", ...(clear ? [] : ["--disable-slash-commands"]), "--no-chrome",
      "--permission-mode", "dontAsk", "--permission-prompts", "none", "--system-prompt", "Local fixture.", "--plugin-dir", plugin];
    const log = join(home, "events.jsonl");
    cli = new Session(args, env, cwd, log);
    for (const prompt of prompts) {
      const { result, events } = await cli.send(source ? [text(prompt), ...original()] : [text(prompt)], 45000);
      if (error) throw error;
      assert(result && !result.is_error && result.subtype === "success");
      for (const event of events) if (event.session_id) assert.equal(event.session_id, sessionId);
      assert.deepEqual(result.permission_denials ?? [], []);
      atResult.push(transcript(home, sessionId).length);
    }
    if (clear) {
      const reset = await cli.send([text("/clear")], 45000);
      assert.equal(reset.result?.subtype, "success");
      replacement = reset.result?.session_id;
      assert(replacement && replacement !== sessionId);
      const again = await cli.send([text(prompts[0])], 45000);
      if (error) throw error;
      assert.equal(again.result?.session_id, replacement);
      assert.equal(again.result?.subtype, "success");
    }
    await cli.close();
    assert.equal(requests.length, source ? 1 : clear ? 4 : 3);
    const rows = transcript(home, sessionId).filter(r => !r.isMeta);
    assert.equal(rows.length, source ? 2 : 6);
    for (const r of rows) {
      assert.equal(r.sessionId, sessionId);
      assert.equal(realpathSync(r.cwd), cwd);
      assert.equal(r.isSidechain, false);
    }
    const main = nativeSession("claude", sessionId, env.CLAUDE_CONFIG_DIR!);
    assert(main);
    assert.equal(main.project, cwd);
    assert.deepEqual(main.turns.map(t => t.prompt), prompts);
    assert(main.turns.every(t => t.complete && typeof t.promptId === "string" && /^[0-9a-f-]{36}$/.test(t.promptId)));
    const proxy = join(home, "data/proxy");
    const messages = readdirSync(proxy).flatMap(file => records(join(proxy, file))).filter(r => r.path === "/v1/messages");
    assert.equal(messages.length, requests.length);
    assert(messages.every((r,i) => r.status === 200 && r.claudeSessionId === (i === 3 ? replacement : sessionId)));
    const index = loadClaudeIndex(sessionId, env.CLAUDE_CONFIG_DIR);
    assert.equal(index.images.length, source ? 3 : 0);
    if (source) {
      const images = original().map(b => b.source.data);
      const sent = requests[0].messages.flatMap((m: Json) => blocks(m.content)).filter((b: Json) => b.type === "image");
      assert.deepEqual(sent.map((b: Json) => b.source.data), images);
      assert.deepEqual(main.turns[0].uploads.map(u => u.data()), images);
      assert(main.turns[0].uploads.every(u => !!u.note));
    } else {
      // This route has no real account and no grant. A syntactically valid request gets a signed
      // marker, never a picture. Inspect both the native transcript and the actual outbound history.
      const result = blocks(rows[2].message.content)[0];
      const receipt = blocks(result.content)[0].text;
      assert.deepEqual(result.content, [text(receipt)]);
      assert.equal(result.tool_use_id, id);
      assert(!result.is_error);
      const signingKey = receiptKey(env.CAM_DATA_DIR!);
      assert.deepEqual(verifyReceipt(receipt, signingKey, "claude", sessionId, "", id), ids);
      for (const [i, request] of requests.slice(0, 3).entries()) {
        const messages = request.messages;
        assert(!JSON.stringify(messages).includes('"type":"image"'));
        if (!i) {
          assert(blocks(messages[0].content).some(b => b.text === prompts[0]));
          continue;
        }
        const at = messages.findIndex((m: Json) => m.role === "assistant" && blocks(m.content).some(b => b.id === id));
        assert(at > 0);
        assert.deepEqual(blocks(messages[at].content), [{ type: "tool_use", name: tool, id, input: { ids } }]);
        const output = blocks(messages[at + 1].content)[0];
        assert.equal(output.tool_use_id, id);
        assert.equal(output.type, "tool_result");
        assert(!output.is_error);
        assert.deepEqual(output.content, [text(receipt)]);
      }
      replay(requests, signingKey, sessionId, id, ids, prompts[0]);
      if (clear) {
        const fresh = JSON.stringify(requests[3].messages);
        assert(!fresh.includes(receipt) && ids.every(ref => !fresh.includes(ref)));
      }
    }
    const timeline = records(lifecycle);
    const order = source ? ["prompt", "request", "end"] : ["prompt", "request", "request", "end", "prompt", "request", "end"];
    if (clear) order.push("clear", "clear", "request");
    assert.deepEqual(timeline.map(h => h.messages ? "request" : h.body.event), order);
    const hooks = timeline.filter(h => !h.messages);
    const expected: Json[] = main.turns.flatMap(({ promptId }) => ["prompt", "end"].map(event => ({ event, session: sessionId, promptId })));
    if (clear) expected.push({ event: "clear", session: sessionId }, { event: "clear", session: replacement });
    assert.deepEqual(hooks.map(h => h.body), expected);
    assert(hooks.every(h => h.method === "POST" && h.panel === "1" && h.status >= 200 && h.status < 300));
    return { version: rows[0].version, lang, source, clear, requests: requests.length, onDisk, atResult,
      images: index.images.length, hooks: hooks.length, routes: [...routes], metadataKeys: Object.keys(requests[0].metadata),
      userIdKeys: Object.keys(JSON.parse(requests[0].metadata.user_id)), tool, ...(keep ? { home } : {}) };
  } finally {
    await cli?.close();
    if (engine && engine.exitCode === null) {
      const closed = once(engine, "close");
      engine.kill();
      await closed;
    }
    mock.close();
    mock.closeAllConnections();
    if (!keep) rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}
if (isEntryPoint(import.meta.url)) {
  const lang = process.argv.includes("--lang") ? process.argv[process.argv.indexOf("--lang") + 1] : "zh";
  assert(lang === "zh" || lang === "en");
  console.log(await probe({ lang, source: process.argv.includes("--source"), clear: process.argv.includes("--clear"), keep: process.argv.includes("--keep") }));
}
