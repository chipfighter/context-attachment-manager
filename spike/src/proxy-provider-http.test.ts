// Real engine, fake credentials and loopback upstreams only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { image, pngA, pngB, text, transcript } from "./claude-fixtures.ts";
import { assistant, line, red, turn, upload, THREAD } from "./testfixtures.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { engineTestPort } from "./proxy-test-ports.ts";

async function bounded<T>(value: Promise<T>, ms = 8000): Promise<T> {
  let timer: NodeJS.Timeout;
  try { return await Promise.race([value, new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error("synthetic request timed out")), ms); })]); }
  finally { clearTimeout(timer!); }
}
async function engine(t: TestContext, args = "") {
  const root = mkdtempSync(join(tmpdir(), "cam-provider-http-"));
  const seen: { url?: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => { seen.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() }); res.end("{}"); });
  });
  await new Promise<void>(ok => upstream.listen(0, "127.0.0.1", ok));
  const upstreamPort = (upstream.address() as net.AddressInfo).port;
  const port = await engineTestPort("provider");
  t.after(async () => { upstream.closeAllConnections(); await new Promise<void>(ok => upstream.close(() => ok())); });
  const logPath = join(root, "engine.log");
  const fd = openSync(logPath, "a");
  const child = (() => {
    try {
      return spawn(process.execPath, [fileURLToPath(new URL("./proxy-http-fixture.ts", import.meta.url))], {
        env: { ...process.env, CAM_DATA_DIR: root, CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"), LOCALAPPDATA: join(root, "empty-appdata"), CAM_TEST_PROXY_PORT: String(port), CAM_TEST_UPSTREAM_PORT: String(upstreamPort), CAM_TEST_ENGINE_ARGS: args, NO_PROXY: "*", no_proxy: "*" },
        stdio: ["ignore", fd, fd],
      });
    } finally { closeSync(fd); }
  })();
  const exited = once(child, "exit");
  exited.catch(() => {});
  t.after(async () => { child.kill(); await bounded(exited); });
  let health = null;
  const deadline = Date.now() + 8000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    health = await engineHealth(port, 300);
    if (health?.pid === child.pid) break;
    await sleep(30);
  }
  assert.ok(health && health.pid === child.pid, readFileSync(logPath, "utf8"));
  const request = (path: string, headers: Record<string, string> = {}, body?: unknown, overridePort?: number) => bounded(new Promise<{ status: number; body: string }>((ok, fail) => {
    const data = body === undefined ? "" : JSON.stringify(body);
    const req = http.request({ hostname: "127.0.0.1", port: overridePort ?? (path.startsWith("/__cam/routes/") ? port + 1 : port), path, method: body === undefined ? "GET" : "POST", agent: false, headers: { ...(body === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(data)) }), ...headers } }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("error", fail);
      res.on("end", () => ok({ status: res.statusCode!, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", fail); req.end(data);
  }));
  const register = async (platform: string, baseUrl: string) => {
    const result = await request("/__cam/routes", { "x-cam-panel": "1" }, { platform, baseUrl });
    assert.equal(result.status, 200, result.body);
    return new URL(JSON.parse(result.body).baseUrl).pathname;
  };
  return { root, port, upstream, upstreamPort, seen, request, register };
}

test("Claude cache marks follow completed writes on the official registered route only within their account", async t => {
  const e = await engine(t, "--test-no-workers");
  const official = await e.register("claude", "https://api.anthropic.com");
  const relay = await e.register("claude", "https://relay.example");
  const custom = await e.register("claude", "https://api.anthropic.com?beta=true");
  const home = join(e.root, "claude", "projects", "P");
  mkdirSync(home, { recursive: true });
  const mark = (value: string) => text(value, { cache_control: { type: "ephemeral", ttl: "5m" } });
  const user = (...content: any[]) => ({ role: "user", content });
  const answer = { role: "assistant", content: [text("ok")] };
  const intro = "test ".repeat(3500);
  const one = [user(mark(intro))];
  const two = [...one, answer, user(mark("second"))];
  const three = [user(text(intro)), answer, two[2], answer, user(mark("third"))];
  const probe = [user(text(intro), text("changed")), answer, user(image(pngA), text("inspect")),
    { role: "system", content: [mark("end")] }];
  let mode: "json" | "cut" | "sse" | "incomplete" = "json", sent: any[] = [];
  e.upstream.removeAllListeners("request");
  e.upstream.on("request", (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      const request = JSON.parse(Buffer.concat(chunks).toString());
      sent = request.messages;
      const usage = { input_tokens: 100 * sent.length, output_tokens: 5,
        cache_read_input_tokens: 0, cache_creation_input_tokens: 5000 };
      if (mode === "sse" || mode === "incomplete") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (type: string, fields: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
        send("message_start", { message: { type: "message", role: "assistant", usage } });
        send("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 6 } });
        if (mode === "sse") send("message_stop", {});
        res.end();
        return;
      }
      const body = JSON.stringify({ type: "message", role: "assistant", stop_reason: "end_turn", usage });
      res.writeHead(200, { "content-type": "application/json" });
      if (mode === "cut") { res.write(body); setTimeout(() => res.destroy(), 20); }
      else res.end(body);
    });
  });
  let sequence = 0;
  function session(route = official, headers: Record<string, string> = {}) {
    const id = "21111111-2222-4333-8444-" + String(++sequence).padStart(12, "0");
    const tr = transcript();
    tr.prompt([image(pngA), text("inspect")]);
    writeFileSync(join(home, id + ".jsonl"), tr.records.map(r => JSON.stringify(r)).join("\n") + "\n");
    writeSelection({ threadId: id, auto: true, autoSince: "2026-01-01T00:00:00Z", unchecked: {} }, join(e.root, "claude", "selection"));
    return async (messages: any[], via = route, account = "a", extra: Record<string, string> = {}) => {
      const result = await e.request(via + "/v1/messages", { "x-claude-code-session-id": id,
        authorization: "Bearer sk-ant-oat01-synthetic-" + account, ...headers, ...extra }, { model: "claude-offline", messages,
        system: [mark("a"), mark("b")], tools: [{ name: "Read" }], metadata: { user_id: "offline" } });
      assert.equal(result.status, 200);
      if (messages === probe) {
        assert(JSON.stringify(sent).includes(pngA));
        assert(sent[2].content[0].cache_control, "prepared for image omission");
        assert.equal(!!sent.at(-1).content.at(-1).cache_control, !sent[0].content[0].cache_control);
      }
      return !!sent[0].content[0].cache_control;
    };
  }
  const warm = session();
  await warm(one);
  assert.equal(await warm(probe), true, "the earlier block of the changed message is still usable");
  for (const response of ["json", "sse", "incomplete"] as const) {
    const cold = session();
    await cold(one);
    await cold(two);
    mode = response;
    await cold(three);
    mode = "json";
    assert.equal(await cold(probe), response === "incomplete", "only two complete comparable misses preserve the host end");
  }
  for (const other of [session(relay), session(custom), session(official, { "x-api-key": "synthetic" })]) {
    await other(one);
    await other(two);
    await other(three);
    assert.equal(await other(probe), true, "only the verified official login learns on a registered route");
  }
  for (const [route, account] of [[official, "b"], [relay, "a"], ["", "a"]]) {
    const isolated = session();
    await isolated(one);
    assert.equal(await isolated(probe, route, account), false, "no inherited read across routes or accounts");
  }
  for (const [route, account] of [[official, "b"], ["", "a"]]) {
    const isolated = session();
    await isolated(one, route, account);
    await isolated(two);
    await isolated(three);
    assert.equal(await isolated(probe), true, "another account or direct request cannot supply a missing calibration sample");
  }
  const child = session();
  await child(one, official, "a", { "x-claude-code-agent-id": "worker" });
  assert.equal(await child(probe), false, "a subagent cannot supply a main request's prefix");
  const interrupted = session();
  mode = "cut";
  await assert.rejects(interrupted(one), /aborted|reset|premature close/i);
  mode = "json";
  assert.equal(await interrupted(probe), false, "response headers alone do not establish a reusable read");
});

const coreBody = {
  model: "synthetic-vision",
  tools: [{ type: "function", function: { name: "cam_view_image", description: "CAM image references v1" } }],
  messages: [
    { role: "user", content: [{ type: "text", text: "first" }, { type: "image_url", image_url: { url: `data:image/png;base64,${pngA}` } }] },
    { role: "assistant", content: "seen" },
    { role: "user", content: "next" },
  ],
};

test("an engine that retires while reading a request forwards it without creating a core index", async t => {
  const e = await engine(t);
  const route = await e.register("opencode", `http://127.0.0.1:${e.upstreamPort}/v1`);
  const original = JSON.stringify(coreBody);
  const req = http.request({ hostname: "127.0.0.1", port: e.port + 1, path: `${route}/chat/completions`, method: "POST", agent: false, headers: { expect: "100-continue", "content-length": Buffer.byteLength(original) } });
  t.after(() => { req.destroy(); });
  const continued = once(req, "continue");
  const answered = once(req, "response");
  answered.catch(() => {});
  req.flushHeaders();
  await bounded(continued);
  req.write(original.slice(0, 11));
  assert.equal((await e.request("/__cam/retire", {}, {})).status, 200);
  req.end(original.slice(11));
  const [res] = await bounded(answered);
  res.resume();
  assert.equal(res.statusCode, 200);
  assert.equal(e.seen[0].body, original);
  assert.equal(existsSync(join(e.root, "platforms", "opencode")), false);
});

test("health identifies the data directory and a retire aimed at another engine leaves this one running", async t => {
  const e = await engine(t);
  const health = await e.request("/__cam/health");
  const data = JSON.parse(health.body);
  assert.match(data.dataDirId, /^[0-9a-f]{24}$/);
  assert.equal(data.dataDir, undefined);
  assert.equal((await e.request("/__cam/retire", { "x-cam-expected-pid": String(data.pid + 1) }, {})).status, 409);
  assert.equal((await e.request("/__cam/retire", { "x-cam-data-dir-id": "0".repeat(24) }, {})).status, 409);
  assert.equal((await e.request("/__cam/health")).status, 200);
});

test("the replacement forwards original core bodies until the previous process exits", async t => {
  const previous = spawn(process.execPath, ["-e", "setInterval(() => {}, 60_000)"], { stdio: "ignore" });
  const exited = once(previous, "exit");
  t.after(() => { previous.kill(); });
  const e = await engine(t, `--wait-pid ${previous.pid}`);
  const route = await e.register("opencode", `http://127.0.0.1:${e.upstreamPort}/v1`);
  const path = `${route}/chat/completions`;
  assert.equal((await e.request(path, {}, coreBody)).status, 200);
  assert.equal(e.seen[0].body, JSON.stringify(coreBody));
  assert.equal(existsSync(join(e.root, "platforms", "opencode")), false);
  previous.kill();
  await bounded(exited);
  assert.equal((await e.request(path, {}, coreBody)).status, 200);
  assert.match(e.seen[1].body, /IMG-001-[0-9A-F]{24}/);
});

test("two registered providers retain destinations, credentials and native bodies over HTTP", async t => {
  const e = await engine(t);
  const codex = await e.register("codex", `http://127.0.0.1:${e.upstreamPort}/gateway/v1?tenant=one`);
  const claude = await e.register("claude", "https://claude-relay.example:9443/anthropic");
  const cbody = { input: [], model: "synthetic-vision" };
  const abody = { messages: [{ role: "user", content: "synthetic" }], model: "synthetic-vision" };
  assert.equal((await e.request(`${codex}/responses?beta=1`, { authorization: "Bearer synthetic-codex", "x-api-key": "synthetic-relay" }, cbody)).status, 200);
  assert.equal((await e.request(`${claude}/v1/messages`, { authorization: "Bearer synthetic-claude", "x-api-key": "synthetic-anthropic", "anthropic-version": "2023-06-01" }, abody)).status, 200);
  assert.equal(e.seen[0].url, "/gateway/v1/responses?tenant=one&beta=1");
  assert.equal(e.seen[0].headers.host, `127.0.0.1:${e.upstreamPort}`);
  assert.equal(e.seen[0].headers["x-api-key"], "synthetic-relay");
  assert.deepEqual(JSON.parse(e.seen[0].body), cbody);
  assert.equal(e.seen[1].url, "/anthropic/v1/messages");
  assert.equal(e.seen[1].headers.host, "claude-relay.example:9443");
  assert.equal(e.seen[1].headers.authorization, "Bearer synthetic-claude");
  assert.deepEqual(JSON.parse(e.seen[1].body), abody);
  assert.equal((await e.request(`${claude}/future-endpoint`, { "x-api-key": "synthetic-anthropic" })).status, 200);
  assert.equal(e.seen.at(-1)?.headers.host, "claude-relay.example:9443");
});

test("unknown, contradictory and recursive routes are refused without forwarding credentials", async t => {
  const e = await engine(t);
  const codex = await e.register("codex", `http://127.0.0.1:${e.upstreamPort}/v1`);
  const claude = await e.register("claude", "https://claude-relay.example");
  assert.equal((await e.request("/unknown", { "x-api-key": "synthetic", "chatgpt-account-id": "mixed" })).status, 421);
  assert.equal((await e.request(`/__cam/routes/${"0".repeat(32)}/v1/messages`, { authorization: "Bearer synthetic" })).status, 421);
  assert.equal((await e.request(`${codex}/responses`, { "x-claude-code-session-id": "synthetic" })).status, 421);
  assert.equal((await e.request(`${claude}/v1/messages`, { "chatgpt-account-id": "synthetic" })).status, 421);
  assert.equal((await e.request("/__cam/routes", { "x-cam-panel": "1" }, { platform: "claude", baseUrl: `http://localhost:${e.port}` })).status, 400);
  assert.equal((await e.request("/__cam/routes", { origin: "https://evil.example", "x-cam-panel": "1" }, { platform: "claude", baseUrl: "https://relay.example" })).status, 403);
  assert.equal((await e.request("/__cam/routes", {}, { platform: "claude", baseUrl: "https://relay.example" })).status, 403);
  assert.equal((await e.request(`${codex}/responses`, { authorization: "Bearer synthetic" }, undefined, e.port)).status, 421, "registered requests cannot use a port shared with old engines");
  assert.equal((await e.request("/backend-api/codex/responses", { authorization: "Bearer synthetic" }, undefined, e.port + 1)).status, 421, "legacy requests cannot enter a registered route");
  assert.equal(e.seen.length, 0);
});

test("registered Codex WebSocket upgrades preserve their destination without carrying internal headers", async t => {
  const e = await engine(t);
  const codex = await e.register("codex", `http://127.0.0.1:${e.upstreamPort}/v1`);
  const seen = new Promise<http.IncomingMessage>(ok => e.upstream.once("upgrade", (req, socket) => { socket.on("error", () => {}); socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n"); ok(req); }));
  const socket = net.connect(e.port + 1, "127.0.0.1");
  socket.on("error", () => {}); t.after(() => socket.destroy());
  socket.write([`GET ${codex}/responses HTTP/1.1`, `Host: 127.0.0.1:${e.port}`, "Authorization: Bearer synthetic-key", "X-Cam-Panel: 1", "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "", ""].join("\r\n"));
  const got = await bounded(seen);
  assert.equal(got.url, "/v1/responses");
  assert.equal(got.headers.host, `127.0.0.1:${e.upstreamPort}`);
  assert.equal(got.headers.authorization, "Bearer synthetic-key");
  assert.equal(got.headers["x-cam-panel"], undefined);
});

test("both custom providers still rewrite unchecked images using their native protocol", async t => {
  const e = await engine(t);
  const codex = await e.register("codex", `http://127.0.0.1:${e.upstreamPort}/gateway/v1`);
  const claude = await e.register("claude", "https://claude-relay.example/anthropic");
  const session = "11111111-2222-4333-8444-555555555555";
  const cdir = join(e.root, "codex", "sessions", "2026", "09", "24");
  mkdirSync(cdir, { recursive: true });
  const message = JSON.parse(upload("msg_1", "t1", [["a.png", red]])).payload;
  writeFileSync(join(cdir, `rollout-2026-09-24T10-00-00-${THREAD}.jsonl`), line("session_meta", { id: THREAD }) + turn("t1") + line("response_item", message) + assistant("synthetic", "t1"));
  writeSelection({ threadId: THREAD, unchecked: { "msg_1#0": { id: "IMG-001", at: "2026-09-24T10:00:00Z" } }, auto: false }, join(e.root, "selection"));
  assert.equal((await e.request(`${codex}/responses`, { authorization: "Bearer synthetic-codex", "x-codex-turn-metadata": JSON.stringify({ thread_id: THREAD, turn_id: "t2" }) }, { model: "synthetic", input: [message] })).status, 200);
  assert.doesNotMatch(e.seen[0].body, new RegExp(red.toString("base64").slice(30, 80)));
  assert.match(e.seen[0].body, /IMG-001/);
  assert.equal(e.seen[0].url, "/gateway/v1/responses");
  const history = transcript();
  const first = history.prompt([image(pngA), image(pngB), text("synthetic")]);
  history.assistant(text("synthetic"));
  const adir = join(e.root, "claude", "projects", "synthetic");
  mkdirSync(adir, { recursive: true });
  writeFileSync(join(adir, `${session}.jsonl`), history.records.map(value => JSON.stringify(value)).join("\n") + "\n");
  writeSelection({ threadId: session, unchecked: { [`${first}#0`]: { id: "IMG-001", at: "2026-09-24T10:00:00Z" } }, auto: false }, join(e.root, "claude", "selection"));
  const body = { model: "synthetic", messages: [{ role: "user", content: [image(pngA), image(pngB), text("synthetic")] }, { role: "assistant", content: [text("synthetic")] }, { role: "user", content: [text("next")] }] };
  assert.equal((await e.request(`${claude}/v1/messages`, { "x-claude-code-session-id": session, "x-api-key": "synthetic" }, body)).status, 200);
  assert.ok(!e.seen[1].body.includes(pngA));
  assert.ok(e.seen[1].body.includes(pngB));
  assert.match(e.seen[1].body, /IMG-001/);
  assert.equal(e.seen[1].url, "/anthropic/v1/messages");
  const logs = readdirSync(join(e.root, "proxy")).map(name => readFileSync(join(e.root, "proxy", name), "utf8")).join("");
  assert.ok(!logs.includes("synthetic-codex") && !logs.includes(pngA));
});
