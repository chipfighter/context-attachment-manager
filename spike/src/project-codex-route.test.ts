// Exercise the real runProxy HTTP and WebSocket listeners, then the signed
// MCP identity RPC. Only the provider and Codex rollout are synthetic.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { Readable, type Duplex } from "node:stream";
import test from "node:test";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { setHandoff } from "../../plugin/src/core/handoff/store.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { codexProjectPanel } from "../../plugin/src/project-host-panel.ts";
import { callProjectTool } from "../../plugin/src/project-tools.ts";
import { systemEnv } from "../transport/v20-replay-host.ts";
import { projectProxyReady } from "./project-proxy-ready.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { images, workspace, type Client } from "./visual-fixtures.ts";

type Json = Record<string, any>;
const host = "127.0.0.1", path = "/backend-api/codex/responses";
const encode = (obj: Json, masked: boolean) => wsFrame(1, Buffer.from(JSON.stringify(obj)), { masked });
const row = (type: string, payload: Json) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + "\n";

// Codex keeps the logical thread in session_meta. Only the filename and
// the next history_base refer to the individual segment.
function segment(c: Client, previous = { id: c.session, file: c.file, ordinal: 0 }) {
  const prefix = readFileSync(previous.file, "utf8");
  const header = JSON.parse(prefix.split("\n", 1)[0]).payload;
  const ordinal = previous.ordinal + prefix.split("\n").length - 1;
  const id = randomUUID(), file = c.file.replace(/\.jsonl$/, "_" + id + ".jsonl");
  writeFileSync(file, row("session_meta", { ...header, session_id: c.session, history_base: {
    thread_id: previous.id, end_byte_offset: Buffer.byteLength(prefix), end_ordinal_exclusive: ordinal,
  } }));
  return { id, file, ordinal };
}

function headers(c: Client, trigger: string, account: string) {
  return { authorization: "Bearer synthetic", "chatgpt-account-id": account, "thread-id": c.session,
    "x-codex-turn-metadata": JSON.stringify({ thread_id: c.session, session_id: c.session, turn_id: c.turn,
      turn_trigger: trigger, agent_path: "/root" }) };
}

// A new frame's turn id is independent of the connection's handshake.
async function connect(port: number, c: Client, account: string) {
  const key = randomBytes(16).toString("base64");
  const req = request({ host, port, path, agent: false, signal: AbortSignal.timeout(10_000), headers: {
    ...headers(c, "composer", account), connection: "Upgrade", upgrade: "websocket",
    "sec-websocket-version": "13", "sec-websocket-key": key,
  } });
  const result = Promise.race([
    once(req, "upgrade").then(([, socket, head]) => ({ socket: socket as Duplex, head: head as Buffer })),
    once(req, "response").then(([res]) => { res.resume(); return res.statusCode as number; }),
  ]);
  req.end();
  const opened = await result;
  if (typeof opened === "number") return opened;
  const { socket, head } = opened;
  const decoder = new WsDecoder({ masked: false, deflate: false, maxBytes: 1024 ** 2 });
  assert(!head.length);
  const timeout = setTimeout(() => socket.destroy(), 10_000);
  socket.once("close", () => clearTimeout(timeout));
  const iterator = socket.iterator();
  return {
    async send(trigger = "composer", warmup = false) {
      const meta = headers(c, trigger, account)["x-codex-turn-metadata"];
      socket.write(encode({ type: "response.create", ...c.json, stream: true, model: "gpt-6.3-astra",
        ...(warmup ? { generate: false, input: [] } : {}),
        client_metadata: { thread_id: c.session, turn_id: c.turn, "x-codex-turn-metadata": meta } }, true));
      for (;;) {
        const next = await iterator.next();
        assert(!next.done, "proxy closed the connection before forwarding the provider reply");
        for (const frame of decoder.push(next.value)) {
          assert.equal(frame.opcode, 1);
          const reply = JSON.parse(frame.data.toString());
          assert.equal(reply.type, "response.completed");
          assert.equal(reply.response.id, "resp_" + c.turn);
          return;
        }
      }
    },
    close() { socket.destroy(); },
  };
}

test("project identity follows production Codex HTTP and WebSocket turns", { timeout: 40_000 }, async t => {
  const w = workspace(t);
  const outside = join(w.project, "independent");
  mkdirSync(outside);
  // Create the root headers before the proxy first indexes older session directories.
  const [http, live, wrong, local, paged] = Array.from({ length: 5 }, () => w.client("codex"));
  const endings = ["output", "turn_aborted", "missing base", "branch"].map(end => ({ end, c: w.client("codex") }));
  const collisions = ["none", "item", "outer", "nested"].map(field => ({ field, c: w.client("codex") }));
  const unrelated = w.client("codex", outside);
  const port = await engineTestPort("handoff");
  using store = new ProjectStore(w.root, w.project, true);
  // The older pairwise PNG setting must not be required for a project grant.
  setHandoff(w.root, false);
  const line = "approved-line-" + randomUUID();
  const log = await store.upload("check.log", Readable.from([Buffer.from(line)]));
  store.manage({ op: "share", id: log.id, sharing: { hosts: ["codex"] } });
  const sockets = new Set<Duplex>();
  const upstream = createServer(async (req, res) => {
    for await (const _ of req) { /* consume the forwarded body */ }
    res.writeHead(200, { "content-type": "application/json" }).end('{"object":"response","status":"completed"}');
  });
  upstream.on("upgrade", (req, socket, head) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
    const decoder = new WsDecoder({ masked: true, deflate: false, maxBytes: 1024 ** 2 });
    const read = (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) {
        if (frame.opcode !== 1) continue;
        const body = JSON.parse(frame.data.toString());
        socket.write(encode({ type: "response.completed", response: {
          id: "resp_" + body.client_metadata.turn_id, status: "completed", output: [] } }, false));
      }
    };
    socket.on("data", read);
    read(head);
  });
  upstream.listen(0, host);
  await once(upstream, "listening");
  const addr = upstream.address();
  assert(addr && typeof addr === "object");
  const child = spawn(process.execPath, [join(import.meta.dirname, "proxy-http-fixture.ts")], {
    cwd: w.project, windowsHide: true, stdio: "ignore", env: {
      ...systemEnv(), HOME: w.homes.codex, USERPROFILE: w.homes.codex, LOCALAPPDATA: w.homes.codex,
      CAM_DATA_DIR: w.root, CODEX_HOME: w.homes.codex, CODEX_SQLITE_HOME: w.homes.codex,
      CLAUDE_CONFIG_DIR: w.homes.claude, GEMINI_HOME: join(w.root, "gemini"), CAM_AUTO_UPDATE: "0", NO_PROXY: "*",
      CAM_TEST_PROXY_PORT: String(port), CAM_TEST_UPSTREAM_PORT: String(addr.port),
    },
  });
  const account = w.account.codex;
  const manual = (c: Client) => writeSelection({ threadId: c.session, auto: false, unchecked: {} }, selectionDirOf(w.root));
  const open = (c: Client, who = account) => connect(port, c, who);
  async function post(c: Client, trigger: string, who = account, extra = {}) {
    const response = await fetch("http://" + host + ":" + port + path, {
      method: "POST", headers: { ...headers(c, trigger, who), "content-type": "application/json", ...extra },
      body: JSON.stringify(c.json), signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, "completed");
  }
  type Access = "enroll" | "allow" | "deny";
  const readArgs = { id: log.id, firstLine: 1, lastLine: 1 };
  async function verify(c: Client, state: Access, itemId = "item", callId = "nested") {
    const name = state === "enroll" ? "cam_project_list" : "cam_project_read";
    const args = state === "enroll" ? {} : readArgs;
    const result = await callProjectTool(port, w.root, "codex", name, args, { itemId, callId, plugin_id: PLUGIN_ID,
      threadId: c.session, sessionId: c.session, "x-codex-turn-metadata": { thread_id: c.session,
        session_id: c.session, turn_id: c.turn } });
    const [info, ...parts] = result.content as Json[];
    const message = JSON.parse(info.text);
    assert.equal("isError" in result && !!result.isError, state !== "allow", info.text);
    if (state === "allow") {
      assert.equal(message.id, log.id, info.text);
      assert.deepEqual(parts, [{ type: "text", text: line }]);
    } else {
      assert.equal(message.code, state === "enroll" ? "access" : "identity", info.text);
      assert.equal(parts.length, 0);
    }
    if (state === "enroll") {
      const [pending] = store.state().peers;
      assert(pending?.host === "codex" && info.text.includes(pending.fingerprint));
      store.manage({ op: "access", key: pending.key, access: {
        list: ["log"], read: ["log"], decide: false, publish: [], expires: Date.now() + 60_000,
      } });
    }
    return info.text;
  }
  function exec(c: Client, id: string, call_id: string, enroll = false) {
    const name = enroll ? "cam_project_list" : "cam_project_read";
    return { type: "custom_tool_call", namespace: "functions", name: "exec", id, call_id,
      input: "await tools.mcp__codex_attachment_manager__" + name + "(" + JSON.stringify(enroll ? {} : readArgs) + ")",
      status: "completed", internal_chat_message_metadata_passthrough: { turn_id: c.turn } };
  }
  async function call(c: Client, state: Access) {
    const itemId = randomUUID(), callId = randomUUID();
    c.add(exec(c, itemId, callId, state === "enroll"));
    c.add({ type: "custom_tool_call_output", call_id: callId, output: await verify(c, state, itemId, callId) });
  }

  const other = randomUUID();
  try {
    await projectProxyReady(child,port,w.root);
    http.ask("Request project access.");
    await post(http, "composer");
    await call(http, "enroll");
    http.finish();

    await t.test("HTTP resumes the same project under an approved account", async () => {
      http.ask("Continue reviewing the log.");
      await post(http, "resume_interrupted_task");
      await call(http, "allow");
      http.finish();
    });
    await t.test("HTTP account conflicts cannot be undone in the same turn", async () => {
      http.ask("Test account changes.");
      await post(http, "composer", other);
      await call(http, "deny");
      await post(http, "composer", account);
      await call(http, "deny");
      http.finish();
      http.ask("Check the next main turn.");
      await post(http, "composer");
      await call(http, "allow");
      await post(http, "composer", other);
      await post(http, "composer");
      await call(http, "deny");
      http.finish();
    });
    await t.test("Predictions and subagent headers confer no access", async () => {
      http.ask("Unrelated prediction.");
      await post(http, "composer_predictions");
      await call(http, "deny");
      http.finish();
      http.ask("Subagent header on a main task.");
      await post(http, "composer", account, { "x-openai-subagent": "review" });
      await call(http, "deny");
      http.finish();
    });
    await t.test("WebSocket warmup, main turn, resume and conflicting HTTP fallback", async () => {
      live.ask("Start the socket.");
      const ws = await open(live);
      assert(typeof ws !== "number");
      try {
        await ws.send("composer", true);
        await call(live, "deny");
        await ws.send();
        await call(live, "allow");
        live.finish();
        live.ask("Next turn on the same socket.");
        await call(live, "deny");
        await ws.send("resume_interrupted_task");
        await call(live, "allow");
        await post(live, "composer", other);
        await call(live, "deny");
      } finally { ws.close(); }
    });
    await t.test("WebSocket account must match the native owner", async () => {
      wrong.ask("Wrong account on upgrade.");
      const ws = await open(wrong, other);
      assert(typeof ws !== "number");
      try {
        await ws.send();
        await call(wrong, "deny");
      } finally { ws.close(); }
    });
    await t.test("Manual selection in a different folder retains WebSocket passthrough", async () => {
      manual(unrelated);
      unrelated.ask("Manual selection outside the shared project.");
      const ws = await open(unrelated);
      assert(typeof ws !== "number");
      try { await ws.send(); }
      finally { ws.close(); }
      await call(unrelated, "deny");
    });
    await t.test("Manual selection in the shared project retries via HTTP", async () => {
      manual(local);
      local.ask("Project with manual selection.");
      const socket = await open(local);
      if (typeof socket !== "number") socket.close();
      assert.equal(socket, 426);
      await post(local, "composer");
      await call(local, "allow");
    });
    await t.test("Manual image selection on a continued thread retries via HTTP and reads the shared log", async () => {
      manual(paged);
      paged.ask("核对图片和日志。", [images[0]]);
      const next = segment(paged);
      const socket = await open(paged);
      if (typeof socket !== "number") socket.close();
      assert.equal(socket, 426);
      await post(paged, "composer");
      appendFileSync(next.file, row("response_item", exec(paged, "item", "outer")));
      await verify(paged, "allow");
    });
    for (const { c, end } of endings) {
      await t.test("A continued Code Mode call loses project access on " + end, async () => {
        c.ask("检查项目日志。");
        await post(c, "composer");
        const next = segment(c);
        // Stale data beyond the inherited byte offset cannot cancel the new call.
        const abort = row("event_msg", { type: "turn_aborted", turn_id: c.turn });
        if (end !== "branch") appendFileSync(c.file, abort);
        await verify(c, "deny");
        appendFileSync(next.file, row("inter_agent_communication_metadata", { trigger_turn: false }));
        appendFileSync(next.file, row("response_item", exec(c, "item", "outer")));
        if (end === "branch" || end === "missing base") {
          const launches: string[] = [];
          const panel = async (action: string) => (await codexProjectPanel(w.root, w.homes.codex, { action },
            { threadId: c.session }, async (_root, project) => { launches.push(project); return true; }))._meta.project;
          assert.deepEqual(await panel("status"), { status: "active", name: "project", versions: 1, decisions: 0 });
          assert.deepEqual(await panel("open"), { status: "opened" });
          await verify(c, "allow");
          if (end === "branch") segment(c);
          else segment(c, { ...next, id: randomUUID() });
          for (const action of ["status", "open"]) assert.deepEqual(await panel(action), { status: "unavailable" });
          assert.deepEqual(launches, [w.project]);
        } else {
          await verify(c, "allow");
          const last = segment(c, next);
          const output = await verify(c, "allow");
          appendFileSync(last.file, end === "turn_aborted" ? abort :
            row("response_item", { type: "custom_tool_call_output", call_id: "outer", output }));
        }
        await verify(c, "deny");
      });
    }
    for (const { c, field } of collisions) {
      const title = field === "none" ? "Code Mode accepts fresh IDs after a previous turn" :
        "Code Mode rejects reuse of a previous segment's " + field + " ID";
      await t.test(title, async () => {
        c.ask("Earlier request.");
        const prior = field === "outer" || field === "nested" ? field : "prior";
        c.add(exec(c, field === "item" ? "item" : "earlier", prior));
        c.add({ type: "custom_tool_call_output", call_id: prior, output: "done" });
        c.finish();
        c.ask("Follow up.");
        await post(c, "composer");
        appendFileSync(segment(c).file, row("response_item", exec(c, "item", "outer")));
        await verify(c, field === "none" ? "allow" : "deny");
      });
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill();
      await exit;
    }
    for (const socket of sockets) socket.destroy();
    upstream.closeAllConnections();
    upstream.close();
  }
});
