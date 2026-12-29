// Real proxy listeners, MCP stdio and native App evidence. The upstream and
// App are synthetic. No provider account or App installation is required.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { sessionOfRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { ANTIGRAVITY_GOOGLE_ENDPOINT, registerRoute, routeBaseUrl } from "../../plugin/src/core/routes.ts";
import { projectProxyReady } from "./project-proxy-ready.ts";
import { sample } from "../transport/astra-clips.ts";
import { actions, audioView, file, hash, seed, slot, tool, videoView } from "./project-ag-fixtures.ts";
import { inspectRequest } from "./project-ag-wire.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { agFixture, googleHeaders, googleRoute, profile } from "./visual-antigravity-fixtures.ts";
import { images, workspace } from "./visual-fixtures.ts";

type Json = Record<string, any>;
function request(app: ReturnType<typeof agFixture>) {
  const body = app.json;
  for (const act of actions) body.request.tools[0].functionDeclarations.push({ name: tool(act) });
  return body;
}

test("App probe checks the exact tool, revision and delivered bytes, including a hidden extra attachment", t => {
  const app = agFixture(workspace(t));
  const prompt = "Read the selected cover.", args = { id: "revision" }, name = tool("read");
  const turn = { step: "cover", prompt, calls: [{ name, args }], digest: hash(images[1]) };
  app.ask(prompt);
  assert.equal(inspectRequest(request(app), turn).calls, 0);
  app.call(name, { ...args, toolSummary: "check" }, "ok", images[1]);
  const body = request(app);
  body.model = "gemini-4-hydrogen-tiered-high";
  assert.equal(inspectRequest(body, turn).media, "image/png");
  assert.throws(() => inspectRequest({ ...body, model: "gemini-pro" }, turn), /turn/);
  assert.throws(() => inspectRequest(body, { ...turn, prompt: "other" }), /turn/);
  assert.throws(() => inspectRequest(body, { ...turn, calls: [{ name, args: { id: "other" } }] }), /call/);
  assert.throws(() => inspectRequest(body, { ...turn, digest: hash(images[0]) }), /media/);
  const missing = structuredClone(body);
  delete missing.request.contents.at(-1).parts[0].functionResponse.parts;
  assert.throws(() => inspectRequest(missing, turn), /media/);
  body.request.contents[0].parts.push({ fileData: { fileUri: "other" } });
  assert.throws(() => inspectRequest(body, turn), /file/);
});

test("App project goes from pending to a fresh-session read, publish and revocation over MCP", { timeout: 60_000 }, async t => {
  const cleanup = new DisposableStack();
  t.after(() => cleanup.dispose());
  const w = workspace({ after: fn => cleanup.defer(fn) }), first = agFixture(w);
  const store = cleanup.use(new ProjectStore(w.root, w.project, true));
  const av = process.platform === "win32" && process.env.CAM_TEST_ASTRA_VOICE === "1" && process.env.CAM_TEST_VIDEO === "1";
  const wav = Buffer.from(sample().data, "base64");
  const f = await seed(store, w.project, av ? join(w.root, "fixtures") : undefined, wav);
  // An independent PCM reference for [0, 3) of the four-second offline WAV.
  const three = Buffer.from(wav.subarray(0, 44 + 3 * 48_000));
  three.writeUInt32LE(three.length - 8, 4);
  three.writeUInt32LE(three.length - 44, 40);
  const expectedAudio = f.media?.audioHash ?? hash(three.toString("base64"));
  let sent: Json;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = decodeBody(Buffer.concat(chunks), req.headers["content-encoding"]);
    sent = JSON.parse(bytes!.toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(req.url === "/v1internal:loadCodeAssist" ? profile() : "{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const port = await engineTestPort("agHandoff"), address = server.address();
  assert.ok(address && typeof address !== "string");
  const env = { ...process.env, CAM_DATA_DIR: w.root, GEMINI_HOME: first.home, CODEX_HOME: w.homes.codex,
    CLAUDE_CONFIG_DIR: w.homes.claude, CAM_ENGINE_PORT: String(port), CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0",
    CAM_LANG: "en", NO_PROXY: "*", no_proxy: "*" };
  const engine = spawn(process.execPath, [join(import.meta.dirname, "proxy-http-fixture.ts")], {
    windowsHide: true, stdio: "ignore", env: { ...env, CAM_TEST_PROXY_PORT: String(port), CAM_TEST_UPSTREAM_PORT: String(address.port) }
  });
  const mcp = spawn(process.execPath, [join(import.meta.dirname, "../../plugin/src/plugin-server.ts")], {
    windowsHide: true, stdio: ["pipe", "pipe", "ignore"], env: { ...env, CAM_HOST: "antigravity" }
  });
  try {
    await projectProxyReady(engine,port,w.root);
    const route = registerRoute({ platform: "antigravity", baseUrl: ANTIGRAVITY_GOOGLE_ENDPOINT }, w.root);
    const base = routeBaseUrl(port, route.id).replace("localhost", "127.0.0.1");
    async function post(path: string, body: Json) {
      const response = await fetch(base + path, { method: "POST", body: JSON.stringify(body),
        headers: { ...googleHeaders, "content-type": "application/json" }, signal: AbortSignal.timeout(10_000) });
      assert.equal(response.status, 200);
      await response.text();
      return sent;
    }
    const replies = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
    let id = 0;
    async function rpc(method: string, params: Json): Promise<Json> {
      mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
      const reply = JSON.parse((await replies.next()).value!);
      assert.equal(reply.id, id);
      assert.ok(!reply.error);
      return reply.result;
    }
    const tools = (await rpc("tools/list", {})).tools.map((x: Json) => x.name);
    for (const action of actions) assert.ok(tools.includes("cam_project_" + action));
    let app = first;
    const invoke = (action: typeof actions[number], args: Json, root = app.session) => rpc("tools/call", {
      name: "cam_project_" + action, arguments: args, _meta: { "antigravity.google/conversation_id": app.session,
        "antigravity.google/root_conversation_id": root }
    });
    app.ask("List project assets.");
    await post(googleRoute.url, request(app));
    assert.equal((await invoke("list", {})).isError, true);
    await post("/v1internal:loadCodeAssist", {});
    await post(googleRoute.url, request(app));
    assert.equal((await invoke("list", {}, randomUUID())).isError, true);
    assert.equal(store.state().peers.length, 0);
    const pending = await invoke("list", {});
    assert.equal(pending.isError, true);
    assert.equal(JSON.parse(pending.content[0].text).code, "access");
    assert.ok(!pending.content[0].text.includes(f.first.id));
    const revoke = f.grant();
    const ok = async (action: typeof actions[number], args: Json, expected?: string) => {
      const result = await invoke(action, args);
      assert.ok(!result.isError, result.content[0].text);
      const [text, binary] = result.content;
      if (expected) assert.equal(hash(binary.data), expected);
      app.call(tool(action), args, text.text, binary?.type === "image" ? binary.data : undefined);
      await post(googleRoute.url, request(app));
      return JSON.parse(text.text);
    };
    app.call(tool("list"), {}, pending.content[0].text);
    app.finish();
    app.ask("Use the second cover.");
    await post(googleRoute.url, request(app));
    const catalog = await ok("list", {});
    assert.equal(catalog.decisions[0].id, f.first.id);
    const choice = await ok("decide", { slot, id: f.second.id, base: catalog.decisions[0].revision });
    assert.equal(choice.revision, 2);
    app.finish();
    app = agFixture(w);
    app.ask("Read the selected cover and publish the new proof.");
    await post(googleRoute.url, request(app));
    const selected = (await ok("list", {})).decisions[0];
    assert.equal(selected.by, "antigravity");
    assert.equal(selected.id, f.second.id);
    await ok("read", { id: selected.id }, f.imageHash);
    if (process.platform === "darwin") {
      // The App can consume owner uploads without inbox publication.
      const denied = await invoke("publish", { file });
      assert.equal(denied.isError, true);
      assert.equal(JSON.parse(denied.content[0].text).code, "access");
    } else {
      const published = await ok("publish", { file });
      assert.equal(published.source, "antigravity");
      await ok("read", { id: published.id }, f.proofHash);
    }
    if (f.video && f.media) {
      await ok("read", { id: f.video.id, ...videoView }, f.media.videoHash);
    }
    app.finish();

    // App 2.43.1 sees the MCP text but drops audio. Reproduce the exact
    // request envelope, including the App's extra summary and signed call.
    const clip = { id: f.audio!.id, ...audioView }, prompt = "Listen to the first three seconds.";
    const name = tool("read");
    async function audioTurn() {
      app = agFixture(w);
      app.ask(prompt);
      await post(googleRoute.url, request(app));
      const result = await invoke("read", clip);
      assert.ok(!result.isError);
      const [text, audio] = result.content;
      assert.equal(audio.type, "audio");
      assert.equal(hash(audio.data), expectedAudio);
      const pending = JSON.parse(text.text);
      assert.equal(pending.audioDelivery, "pending");
      assert.match(pending.projectAudio, /^[a-f0-9]{32}\.[a-f0-9]{64}$/);
      app.call(name, { ...clip, toolSummary: "Listen" }, text.text);
      return request(app);
    }
    const last = (json: Json) => json.request.contents.at(-1).parts[0].functionResponse;
    const sounds = (json: Json) => (JSON.stringify(json).match(/"audio\/wav"/g) ?? []).length;
    const wire = await audioTurn();
    assert.equal(sounds(wire), 0);
    const out = await post(googleRoute.url, wire);
    const response = last(out);
    assert.equal(sounds(out), 1);
    assert.equal(inspectRequest(out, { step: "audio", prompt, calls: [{ name, args: clip }], digest: expectedAudio }).media, "audio/wav");
    assert.equal(response.parts[0].inlineData.mimeType, "audio/wav");
    assert.equal(hash(response.parts[0].inlineData.data), expectedAudio);
    const delivered = JSON.parse(response.response.output);
    assert.equal(delivered.id, clip.id);
    assert.equal(delivered.audioDelivery, "attached");
    assert.ok(!("projectAudio" in delivered));

    // Losing the image index must not let a successful native media
    // omission enable a pending project audio attachment.
    const mixed = await audioTurn();
    const prior = "Review the old recording.";
    mixed.request.tools[0].functionDeclarations.push({ name: "read_file" });
    mixed.request.contents.unshift(
      { role: "user", parts: [{ text: prior }] },
      { role: "model", parts: [{ functionCall: { name: "read_file", args: { Path: "/fixture/old.mp3" } } }] },
      { role: "model", parts: [{ functionResponse: { name: "read_file", response: { output: "Read." },
        parts: [{ inlineData: { mimeType: "audio/mpeg", data: "AQID" } }] } }] },
      { role: "model", parts: [{ text: "Done." }] });
    assert.equal(sounds(await post(googleRoute.url, mixed)), 1);
    const key = sessionOfRequest("antigravity", null, prior);
    const index = join(w.root, "platforms", "antigravity", "sessions", `${key}.json`);
    const saved = readFileSync(index);
    writeFileSync(index, "broken index");
    const partial = await post(googleRoute.url, mixed);
    assert.deepEqual(partial.request.contents[2].parts[0].functionResponse.parts, []);
    assert.deepEqual(last(partial), last(mixed));
    assert.equal(sounds(partial), 0);
    writeFileSync(index, saved);
    assert.equal(sounds(await post(googleRoute.url, mixed)), 1);

    // Reusing the receipt under another session, modifying the requested
    // interval, or signing the tool result must not attach any audio.
    app = agFixture(w);
    app.ask(prompt);
    await post(googleRoute.url, request(app));
    app.call(name, { ...clip, toolSummary: "Listen" }, last(wire).response.output);
    assert.equal(sounds(await post(googleRoute.url, request(app))), 0);
    const changed = await audioTurn();
    changed.request.contents.at(-2).parts[0].functionCall.args.end = 2;
    assert.equal(sounds(await post(googleRoute.url, changed)), 0);
    const signed = await audioTurn();
    signed.request.contents.at(-1).parts[0].thoughtSignature = "signed";
    assert.equal(sounds(await post(googleRoute.url, signed)), 0);
    const native = await audioTurn();
    last(native).parts = [{ inlineData: { mimeType: "audio/wav", data: wav.toString("base64") } }];
    const untouched = await post(googleRoute.url, native);
    assert.equal(sounds(untouched), 1);
    assert.deepEqual(last(untouched).parts, last(native).parts);
    const revoked = await audioTurn();
    revoke();
    assert.equal(sounds(await post(googleRoute.url, revoked)), 0);
    const denied = await invoke("read", { id: selected.id });
    assert.equal(denied.isError, true);
    assert.equal(JSON.parse(denied.content[0].text).code, "access");
    assert.equal(denied.content.length, 1);
    assert.equal(denied.content[0].type, "text");
  } finally {
    for (const child of [mcp, engine]) if (child.exitCode === null && !child.signalCode) {
      const done = once(child, "exit");
      child.kill();
      await done;
    }
  }
});
