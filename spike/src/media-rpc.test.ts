// Synthetic grants, actual MCP stdio and loopback only. No model or real project.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, realpathSync, symlinkSync, utimesSync } from "node:fs";
import { createServer, request, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { audioAnnounced, audioPublisher } from "../../plugin/src/adapters/codex/audio-announcement.ts";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { callListen, handleAudioRpc, listenDeclaration } from "../../plugin/src/audio-rpc.ts";
import { MediaStore } from "../../plugin/src/core/media/store.ts";
import { toolsFor } from "../../plugin/src/mcp-codex.ts";
import { sample } from "../transport/astra-clips.ts";
import { audioFixture } from "./media-relay-fixture.ts";

const skip = !["win32", "linux"].includes(process.platform);
const thread = randomUUID(), turn = randomUUID(), marker = "CAM-AUDIO-" + "e".repeat(32);
const text = marker + " — waiting for audio";
const turnKey = "x-codex-turn-metadata";
const meta = { plugin_id: PLUGIN_ID, threadId: thread, itemId: "ctc_private", callId: "nested",
  [turnKey]: { thread_id: thread, session_id: thread, turn_id: turn } };
const clips = [{ file: "mix/未公开.wav" }, { file: "take.wav", revision: 1, start: 1, end: 2.5 },
  { version: "AUD-" + "a".repeat(32), end: 1 }];

function fixture(t: TestContext) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-audio-rpc-"));
  const root = join(dir.path, "data");
  const project = { host: "codex" as const, project: join(dir.path, "project"), actor: "test" };
  mkdirSync(project.project);
  const store = new MediaStore(root);
  const publisher = audioPublisher(root);
  t.after(() => { publisher.stop(); store.close(); dir.remove(); });
  return { root, store, publisher, grant: () => store.grant(project) };
}
async function serve(t: TestContext, handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return (server.address() as AddressInfo).port;
}

test("project audio authorization appends cam_listen independently of conversation audio", () => {
  for (const lang of ["zh", "en"] as const) {
    assert.equal(toolsFor(lang).length, 11);
    assert.equal(toolsFor(lang).at(-1)?.name, "cam_read_audio");
    const d = listenDeclaration(lang);
    assert.deepEqual(toolsFor(lang, true), [...toolsFor(lang), d]);
    assert.equal(d.name, "cam_listen");
    assert.equal(d.annotations.readOnlyHint, true);
    assert.match(d.description, /text\(result\.content\[0\]\.text\)/);
    const items = d.inputSchema.properties.clips;
    assert.deepEqual([items.minItems, items.maxItems], [1,8]);
    assert.deepEqual(Object.keys(items.items.properties), ["file","revision","version","start","end"]);
  }
});

test("stdio sees a grant on relist, delivers one ordered group and refuses cached calls after revoke", {skip}, async t => {
  const { root, store, grant } = fixture(t);
  const seen: unknown[] = [];
  const port = await serve(t, (req, res) => handleAudioRpc(req, res, root, async (args, m) => {
    seen.push({ args, m });
    return text;
  }));
  const child = spawn(process.execPath, [join(import.meta.dirname, "../../plugin/src/plugin-server.ts")], {
    windowsHide: true, env: { ...process.env, CAM_HOST: "codex", CAM_DATA_DIR: root, CODEX_HOME: root,
      CAM_LANG: "en", CAM_AUTO_UPDATE: "0", CAM_ENGINE_PORT: String(port), CAM_NO_ENGINE: "1" },
  });
  const exit = once(child, "exit");
  const reader = join(root, "selection", "readers", String(child.pid));
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let id = 0;
    const rpc = async (method: string, params = {}) => {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
      const reply=await lines.next();
      assert(!reply.done);
      const result = JSON.parse(reply.value);
      assert.equal(result.id, id);
      return result.result;
    };
    await rpc("initialize");
    assert(!existsSync(reader));
    assert.deepEqual((await rpc("tools/list")).tools, toolsFor("en"));
    assert.equal(readFileSync(reader, "utf8"), "cam_read_log/1\ncam_read_audio/1");
    grant();
    const call = (m: object = meta) => rpc("tools/call", { name: "cam_listen", arguments: {clips}, _meta: m });
    assert.equal((await call()).isError, true);
    assert.equal(audioAnnounced(root), false);
    assert.deepEqual((await rpc("tools/list")).tools.at(-1), listenDeclaration("en"));
    assert.equal(audioAnnounced(root), true);
    assert.deepEqual(await call(), { isError: false, content: [{ type: "text", text }] });
    assert.deepEqual(seen, [{ args: {clips}, m: meta }]);
    const main = { ...meta, agent_path: "/root", [turnKey]: { ...meta[turnKey], turn_trigger: "composer" } };
    assert.equal((await call(main)).isError, false);
    assert.deepEqual(seen.at(-1), { args: {clips}, m: main });
    store.revoke("all");
    assert.equal(audioAnnounced(root), false);
    const refused = await call();
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /No audio/);
    assert.deepEqual((await rpc("tools/list")).tools, toolsFor("en"));
    assert.deepEqual(seen, [{ args: {clips}, m: meta }, { args: {clips}, m: main }]);
    const log = readFileSync(join(root, "plugin-server.jsonl"), "utf8");
    for (const privateText of [root, thread, meta.itemId, marker, "未公开", "x-cam-proof"]) assert(!log.includes(privateText));
  } finally {
    child.stdin.end();
    await exit;
  }
  assert(!existsSync(reader));
  assert.equal(audioAnnounced(root), false);
});

test("invalid arguments, non-main claims and expired listings never reach the engine", {skip}, async t => {
  const { root, grant, publisher } = fixture(t);
  grant();
  assert(publisher.list());
  let hits = 0;
  const port = await serve(t, (_req, res) => { hits++; res.writeHead(403).end(); });
  const denied = async (args: object, m: object | undefined) => {
    const result = await callListen(port, publisher, "zh", args, m);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /无法试听/);
  };
  for (const m of [undefined, {}, {threadId:thread}, {...meta, plugin_id: "wrong"},
    {...meta, parent_thread_id:thread}, {...meta, callId:null}, {...meta, sessionId:randomUUID()},
    {...meta, agent_path:"/root/child"}, {...meta, turn_trigger:"composer_predictions"},
    {...meta, [turnKey]: {...meta[turnKey], history_base:{thread_id:thread}}},
    {...meta, [turnKey]: {...meta[turnKey], agent_id: "child"}}, {...meta, extra:"x".repeat(65536)}])
    await denied({clips}, m);
  for (const args of [{clips, threadId:thread}, {clips:[]}, {clips:Array(9).fill(clips[0])},
    ...[{}, { file: "a.mp3" }, { file:"../outside.wav" }, {file:"C:\\test.wav"},
      {...clips[0],wav:"private"}, {...clips[1], revision:0}, {...clips[2],...clips[0]},
      {...clips[2],start:2}, {...clips[0],end:null}].map(c => ({clips:[c]}))]) await denied(args, meta);
  const reason = async (clip: object, claim: object = meta) =>
    (await callListen(port, publisher, "zh", {clips:[clip]}, claim)).content[0].text;
  const generic = await reason(clips[0], {});
  assert.equal(await reason({file:"../private.wav"}), generic);
  assert.equal(await reason({...clips[0],start:2,end:1}, {}), generic);
  assert.match(await reason({...clips[0],start:2,end:1}), /start < end/);
  assert.match(await reason({...clips[0],revision:0}), /revision.*1/);
  const conflict = await reason({...clips[0],...clips[2]});
  assert.match(conflict, /file.*revision.*version/);
  assert(!conflict.includes("未公开") && !conflict.includes(clips[2].version!));
  const {id} = publisher.current()!;
  const old = new Date(Date.now() - 120_000);
  utimesSync(join(root,"state","media","v1","listeners",id), old, old);
  assert.equal(audioAnnounced(root), false);
  await denied({clips}, meta);
  assert.equal(await reason({...clips[0],start:2,end:1}), generic);
  assert.equal(hits, 0);
});

test("WAV range feedback requires an active turn, a verified source and a nonempty sample interval", {skip}, async () => {
  using dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-audio-feedback-"));
  using f = audioFixture(dir.path);
  const turn = f.begin("Listen to mix.wav.");
  assert((await turn.edit()).commit());
  const file = "mix.wav";
  f.save(Buffer.from(sample().data, "base64"));
  assert.equal(await turn.call([{file:"missing.wav",end:9999}]).listen(), null);
  assert.equal(await turn.call([{file,revision:99,end:9999}]).listen(), null);
  for (const end of [9999,1e-9]) {
    assert.deepEqual(await turn.call([{file,end}]).listen(), {feedback:"audioRange"});
  }
  assert.equal(f.status().versions, 0);
  await turn.call([{file}]).finish();
  assert.equal(f.status().versions, 1);
  f.revoke();
  assert.equal(await turn.call([{file,end:9999}]).listen(), null);
});

test("audio RPC only translates known signed status codes and never exposes exception details", {skip}, async t => {
  const { root, grant, publisher, store } = fixture(t);
  grant();
  assert(publisher.list());
  let status = "audioRange";
  const port = await serve(t, (req, res) => handleAudioRpc(req, res, root, async () => {
    if (status === "throw") throw Error("audioRange");
    if (status === "revoke") { store.revoke("all"); return {feedback:"audioRange"}; }
    return {feedback:status, private:root} as any;
  }));
  const invoke = (lang: "zh" | "en" = "en") => callListen(port, publisher, lang, {clips}, meta);
  const invalid = await invoke();
  assert(invalid.isError);
  assert.match(invalid.content[0].text, /omit start and end/);
  assert(!JSON.stringify(invalid).includes(root));
  status = "duplicate";
  const duplicate = await invoke("zh");
  assert.equal(duplicate.isError, false);
  assert.match(duplicate.content[0].text, /已多次交付.*未重复附加/);
  assert.doesNotMatch(duplicate.content[0].text, /CAM-AUDIO-/);
  const denied = await callListen(port, publisher, "en", {clips}, {});
  for (status of ["throw", "noAudio", "toString", root, "revoke"]) assert.deepEqual(await invoke(), denied);
});

test("publishing does not follow a redirected private key directory", {skip}, t => {
  const { root, grant, publisher } = fixture(t);
  grant();
  const target = join(root, "other");
  mkdirSync(target);
  try { symlinkSync(target, join(root,"state","media","v1","listeners"), process.platform === "win32" ? "junction" : "dir"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    return t.skip("Creating directory links is disabled here");
  }
  assert.equal(publisher.list(), false);
  assert.equal(audioAnnounced(root), false);
  assert.deepEqual(readdirSync(target), []);
});

test("RPC rejects a false engine, browser origin, bad proof, replay and unusable receipts", {skip}, async t => {
  const { root, grant, publisher, store } = fixture(t);
  grant();
  assert(publisher.list());
  const invoke = (port: number) => callListen(port, publisher, "en", {clips}, meta);
  let sent = 0;
  const fake = await serve(t, (req, res) => {
    sent += Number(req.headers["content-length"]);
    res.writeHead(200, {"content-length":32, "x-cam-proof":"a".repeat(64)}).end("b".repeat(32));
  });
  assert((await invoke(fake)).isError);
  assert.equal(sent, 0);
  let mode = "ok", calls = 0;
  const captured: { headers: Record<string,any>; data: Buffer[] }[] = [];
  const port = await serve(t, (req, res) => {
    const entry = {headers:{...req.headers}, data:[] as Buffer[]};
    captured.push(entry);
    req.on("data", c => entry.data.push(c));
    if (mode === "origin") req.headers.origin = "http://" + req.headers.host;
    if (mode === "signature" && Number(req.headers["content-length"])) req.headers["x-cam-proof"] = "0".repeat(64);
    if (mode === "expired") req.headers["x-cam-hello"] = "1000000000000-" + "0".repeat(32);
    return handleAudioRpc(req, res, root, async () => {
      calls++;
      if (mode === "exception") throw Error("private " + root);
      if (mode === "empty") return null;
      if (mode === "duplicate") return marker + " " + marker;
      if (mode === "path") return marker + " " + root;
      if (mode === "oversized") return text.repeat(100);
      return text;
    });
  });
  assert.equal((await invoke(port)).content[0].text, text);
  const replay = captured[1];
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const q = request({ host:"127.0.0.1", port, path:"/__cam/listen", method:"POST",
      headers:replay.headers }, res => { res.resume(); resolve(res.statusCode); });
    q.on("error", reject);
    q.end(Buffer.concat(replay.data));
  });
  assert.equal(status, 403);
  for (mode of ["origin","signature","expired","exception","empty","duplicate","oversized","path"]) {
    const result = await invoke(port);
    assert.equal(result.isError, true, mode);
    assert(!JSON.stringify(result).includes(root));
  }
  assert.equal(calls, 6);
  const hung = await serve(t, () => {});
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", () => timeout(100));
  assert((await invoke(hung)).isError);
  t.mock.restoreAll();
  const revoked = await serve(t, (req, res) => handleAudioRpc(req, res, root, async () => {
    store.revoke("all");
    return text;
  }));
  assert((await invoke(revoked)).isError);
  assert.equal(audioAnnounced(root), false);
});
