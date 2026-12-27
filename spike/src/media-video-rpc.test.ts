// Synthetic project grants and loopback only. No video or model required.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { audioAnnounced, audioPublisher, audioRpcKey, videoAnnounced } from "../../plugin/src/adapters/codex/audio-announcement.ts";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { callListen, callViewClip, handleAudioRpc, handleVideoRpc, viewClipDeclaration } from "../../plugin/src/audio-rpc.ts";
import { MediaStore } from "../../plugin/src/core/media/store.ts";
import { VideoStore } from "../../plugin/src/core/media/video-store.ts";
import { mediaPrepareMs, type MediaFeedback } from "../../plugin/src/core/media/feedback.ts";

const skip = !["win32", "linux"].includes(process.platform);
const thread = randomUUID();
const meta = { plugin_id: PLUGIN_ID, threadId: thread, itemId: "ctc_test", callId: "nested",
  "x-codex-turn-metadata": { thread_id: thread, session_id: thread, turn_id: randomUUID() } };
const file = "edit/未公开.MP4";
const clips = [{ file }, { file, revision: 2, start: 0.4, end: 0.9, mode: "av", track: 1, offset: 5, limit: 64, cursor:"b".repeat(32) },
  { file: "./silent.mp4", mode: "video" }, { file, mode: "audio", track: 0 }];
const marker = "CAM-VIDEO-" + "a".repeat(32);
const receipt = "Reference only. No video unless frames or audio are attached. " +
  "#1 revision 2 [0.4,0.9)s, 5 frames, track 1, next offset 5. " + marker;

function fixture(t: TestContext) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-video-rpc-"));
  const root = join(dir.path, "data");
  const project = { host: "codex" as const, project: join(dir.path, "project"), actor: "test" };
  mkdirSync(project.project);
  const publisher = audioPublisher(root, "video");
  const saved = process.env.CAM_VIDEO_TRIAL;
  process.env.CAM_VIDEO_TRIAL = "1";
  t.after(() => {
    if (saved === undefined) delete process.env.CAM_VIDEO_TRIAL;
    else process.env.CAM_VIDEO_TRIAL = saved;
    publisher.stop();
    dir.remove();
  });
  return { root, publisher, project };
}

async function serve(t: TestContext, handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return (server.address() as AddressInfo).port;
}

test("video discovery describes ordered local clips, coverage and pinned pagination", () => {
  for (const lang of ["zh","en"] as const) {
    const tool = viewClipDeclaration(lang);
    assert.equal(tool.name, "cam_view_clip");
    assert(tool.annotations.readOnlyHint);
    for (const key of ["PTS", "revision", "offset", "track", "text(result.content[0].text)"])
      assert(tool.description.includes(key));
    const list = tool.inputSchema.properties.clips;
    assert.deepEqual([list.minItems, list.maxItems], [1,4]);
    assert.deepEqual(list.items.required, ["file"]);
    assert.equal(list.items.properties.limit.maximum, 64);
    assert.deepEqual(Object.keys(list.items.properties), ["file","revision","start","end","track","mode","offset","limit","cursor"]);
  }
});

test("the trial, live MP4 grant and separate tool listing are all required", {skip}, t => {
  const { root, project, publisher } = fixture(t);
  assert.equal(publisher.list(), false);
  assert.equal(existsSync(root), false);
  using wav = new MediaStore(root);
  wav.grant(project);
  const audio = audioPublisher(root);
  try {
    assert(audio.list());
    assert(!publisher.list());
    using store = new VideoStore(root);
    assert(!publisher.list());
    store.grant(project);
    assert(!videoAnnounced(root));
    delete process.env.CAM_VIDEO_TRIAL;
    assert(!publisher.list());
    process.env.CAM_VIDEO_TRIAL = "1";
    assert(publisher.list());
    assert(videoAnnounced(root));
    assert.throws(() => audioRpcKey(root, publisher.current()!.id));
    assert.throws(() => audioRpcKey(root, audio.current()!.id, "video"));
    process.env.CAM_VIDEO_TRIAL = "true";
    assert(!videoAnnounced(root));
    assert.equal(publisher.current(), null);
    assert(audioAnnounced(root));
    process.env.CAM_VIDEO_TRIAL = "1";
    assert(!videoAnnounced(root));
    assert(publisher.list());
    wav.revoke("all");
    assert(!audioAnnounced(root));
    assert(videoAnnounced(root));
    renameSync(project.project, project.project + "-old");
    mkdirSync(project.project);
    assert(!videoAnnounced(root));
    assert(!publisher.list());
  } finally { audio.stop(); }
});

test("Codex stdio lists video independently and refuses a cached tool after revoke", {skip}, async t => {
  const { root, project } = fixture(t);
  using store = new VideoStore(root);
  const calls: unknown[] = [];
  const port = await serve(t, (req, res) => handleVideoRpc(req, res, root, async (args, m) => {
    calls.push({ args, m });
    return receipt;
  }));
  const child = spawn(process.execPath, [join(import.meta.dirname, "../../plugin/src/plugin-server.ts")], {
    windowsHide: true, env: { ...process.env, CAM_HOST: "codex", CAM_DATA_DIR: root, CODEX_HOME: root,
      CAM_LANG: "en", CAM_AUTO_UPDATE: "0", CAM_ENGINE_PORT: String(port), CAM_NO_ENGINE: "1" },
  });
  const exit = once(child, "exit");
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let id = 0;
    const rpc = async (method: string, params = {}) => {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
      const reply = await lines.next();
      assert(!reply.done);
      const result = JSON.parse(reply.value);
      assert.equal(result.id, id);
      return result.result;
    };
    const listed = async () => (await rpc("tools/list")).tools.filter((tool: { name: string }) =>
      tool.name === "cam_listen" || tool.name === "cam_view_clip");
    const call = () => rpc("tools/call", { name: "cam_view_clip", arguments: { clips }, _meta: meta });
    await rpc("initialize");
    assert.deepEqual(await listed(), []);
    store.grant(project);
    assert((await call()).isError);
    assert.deepEqual(await listed(), [viewClipDeclaration("en")]);
    assert(videoAnnounced(root));
    assert.deepEqual(await call(), { isError: false, content: [{ type: "text", text: receipt }] });
    store.revoke("all");
    assert((await call()).isError);
    assert.deepEqual(await listed(), []);
    assert.deepEqual(calls, [{ args: { clips }, m: meta }]);
    const log = readFileSync(join(root, "plugin-server.jsonl"), "utf8");
    for (const secret of [root, thread, marker, "未公开", "x-cam-proof"]) assert(!log.includes(secret));
  } finally {
    child.stdin.end();
    await exit;
  }
});

test("reject invalid clips and ambiguous callers before any connection", {skip}, async t => {
  const { root, project, publisher } = fixture(t);
  using store = new VideoStore(root);
  store.grant(project);
  assert(publisher.list());
  let hits = 0;
  const port = await serve(t, (_, res) => { hits++; res.writeHead(403).end(); });
  const denied = async (args: object, claim: object | undefined) => {
    const result = await callViewClip(port, publisher, "zh", args, claim);
    assert(result.isError);
    assert.match(result.content[0].text, /未交付视频/);
  };
  for (const claim of [undefined, {}, { ...meta, parent_thread_id: thread }, { ...meta, plugin_id: "other" }])
    await denied({ clips }, claim);
  for (const args of [{ clips: [] }, { clips: [...clips, clips[0]] }, { clips, threadId: thread }])
    await denied(args, meta);
  for (const invalid of [{}, { version: "AUD-" + "a".repeat(32) }, { file: "../clip.mp4" }, { file: "mix.wav" },
    { file: "C:\\clip.mp4" }, { file: "\\\\host\\clip.mp4" }, { file: "https://invalid/clip.mp4" },
    { file, start: 1, end: 1 }, { file, start: NaN }, { file, end: Infinity }, { file, revision: 1.2 },
    { file, mode: "both" }, { file, mode: "video", track: 1 }, { file, mode: "audio", limit: 1 },
    { file, mode: "audio", revision: 1, offset: 0 }, { file, track: -1 }, { file, track: "1" },
    { file, offset: 0 }, { file, offset: 1 }, { file, revision: 1, offset: -1 }, { file, limit: 65 },
    { file, limit: 0 }, { file, limit: 1.5 }, { file, project: "private" }])
    await denied({ clips: [clips[0], invalid] }, meta);
  const reason = async (clip: object, claim: object = meta) =>
    (await callViewClip(port, publisher, "zh", {clips:[clip]}, claim)).content[0].text;
  assert.match(await reason({file,mode:"audio",limit:1}), /audio.*limit.*offset.*cursor/);
  assert.match(await reason({file,offset:10}), /revision.*offset.*cursor/);
  assert.match(await reason({file,limit:65}), /limit.*64/);
  assert.equal(await reason({file:"../private.mp4"}), await reason({file}, {}));
  assert((await callListen(port, publisher, "en", { clips: [{ file: "mix.wav" }] }, meta)).isError);
  assert.equal(hits, 0);
});

test("video feedback is authenticated, localized and bounded by the video worker deadline plus handshake", {skip}, async t => {
  const { root, project, publisher } = fixture(t);
  using store = new VideoStore(root);
  store.grant(project);
  assert(publisher.list());
  let feedback: MediaFeedback = "noAudio";
  const port = await serve(t, (req, res) => handleVideoRpc(req, res, root, async () => ({feedback})));
  const invoke = (lang: "zh" | "en" = "en") => callViewClip(port, publisher, lang, {clips}, meta);
  const timeout = t.mock.method(AbortSignal, "timeout");
  const messages = {
    noAudio: /mode=video.*omit track/, selectTrack: /audio stream index/, videoRange: /start and end/,
    videoPage: /Lower limit/, videoCursor: /revision, offset and cursor/,
  };
  for (const code of Object.keys(messages) as (keyof typeof messages)[]) {
    feedback = code;
    const error = await invoke();
    assert(error.isError);
    assert.match(error.content[0].text, messages[code]);
    assert.doesNotMatch(error.content[0].text, /CAM-VIDEO-|未公开|\.mp4/i);
  }
  assert.equal(timeout.mock.calls[0].arguments[0], mediaPrepareMs.video + 5000);
  feedback = "noAudio";
  assert.match((await invoke("zh")).content[0].text, /没有音轨.*mode=video/);
  feedback = "audioRange";
  assert.deepEqual(await invoke(), await callViewClip(port, publisher, "en", {clips}, {}));
  feedback = "duplicate";
  assert.equal((await invoke()).isError, false);
});

test("even identical keys cannot authenticate an audio hello as video or vice versa", {skip}, async t => {
  const { root, project, publisher } = fixture(t);
  using video = new VideoStore(root);
  using wav = new MediaStore(root);
  video.grant(project);
  wav.grant(project);
  const audio = audioPublisher(root);
  try {
    assert(audio.list() && publisher.list());
    const path = join(root, "state", "media", "v1");
    for (const [source, target, id] of [["listeners","video-listeners",audio.current()!.id],
      ["video-listeners","listeners",publisher.current()!.id]]) {
      copyFileSync(join(path, source, id), join(path, target, id));
      assert.deepEqual(audioRpcKey(root, id), audioRpcKey(root, id, "video"));
    }
    const bodies: number[] = [];
    const port = await serve(t, (req, res) => {
      bodies.push(Number(req.headers["content-length"]));
      const toVideo = req.url === "/__cam/listen";
      req.url = toVideo ? "/__cam/view-clip" : "/__cam/listen";
      return (toVideo ? handleVideoRpc : handleAudioRpc)(req, res, root, async () => null);
    });
    assert((await callViewClip(port, publisher, "en", { clips }, meta)).isError);
    assert((await callListen(port, audio, "en", { clips: [{ file: "mix.wav" }] }, meta)).isError);
    assert.deepEqual(bodies, [0,0]);
  } finally { audio.stop(); }
});

test("disabling the trial during the handshake stops the request before any filenames leave", {skip}, async t => {
  const { root, project, publisher } = fixture(t);
  using store = new VideoStore(root);
  store.grant(project);
  assert(publisher.list());
  const bodies: number[] = [];
  const port = await serve(t, (req, res) => {
    bodies.push(Number(req.headers["content-length"]));
    res.once("finish", () => { delete process.env.CAM_VIDEO_TRIAL; });
    return handleVideoRpc(req, res, root, async () => receipt);
  });
  assert((await callViewClip(port, publisher, "en", { clips }, meta)).isError);
  assert.deepEqual(bodies, [0]);
  assert(!videoAnnounced(root));
});

test("video RPC preserves order, refuses unsafe receipts and rechecks authorization on return", {skip}, async t => {
  const { root, project, publisher } = fixture(t);
  using store = new VideoStore(root);
  store.grant(project);
  assert(publisher.list());
  let output: string | null = receipt, revoke = false;
  const calls: unknown[] = [];
  const port = await serve(t, (req, res) => handleVideoRpc(req, res, root, async (args, m) => {
    calls.push({ args, m });
    if (revoke) store.revoke("all");
    return output;
  }));
  const invoke = () => callViewClip(port, publisher, "en", { clips }, meta);
  assert.deepEqual(await invoke(), { isError: false, content: [{ type: "text", text: receipt }] });
  assert.deepEqual(calls, [{ args: { clips }, m: meta }]);
  output = receipt.replace("0.4", "1e-7");
  assert.equal((await invoke()).content[0].text, output);
  for (output of [null, receipt + marker, receipt.replace("CAM-VIDEO-", "CAM-AUDIO-"), receipt + " private.mp4",
    receipt + " " + root, receipt + " /tmp", receipt + "\n", receipt + " x".repeat(2048)]) {
    const result = await invoke();
    assert(result.isError);
    assert(!JSON.stringify(result).includes(marker));
  }
  output = receipt;
  revoke = true;
  assert((await invoke()).isError);
  assert(!videoAnnounced(root));
  const count = calls.length;
  assert((await invoke()).isError);
  assert.equal(calls.length, count);
});
