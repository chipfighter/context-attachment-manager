// node spike/src/project-claude-probe.ts [--keep]
// Real Claude Code + hooks + MCP + proxy + SDK bridge. Disposable project,
// scripted loopback Messages endpoint and synthetic account, no real login.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { claudeIdentity } from "../../plugin/src/adapters/claude/engine.ts";
import { isEntryPoint } from "../../plugin/src/core/entry.ts";
import { locateNativeSession } from "../../plugin/src/core/handoff/location.ts";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import type { Access, ProjectAction } from "../../plugin/src/core/project/types.ts";
import { connectProject, type ProjectConnection } from "../../sdk/src/project.ts";
import { sample } from "../transport/audio-clips.ts";
import { Session } from "./claude-session.ts";
import { fixture, startFixture } from "./handoff-claude-probe.ts";
import { pdfFile } from "./pdf-fixtures.ts";
import { testImages } from "./testkit.ts";

type Json = Record<string, any>;
const { key, blocks, text, sendMessage, transcript } = fixture;
const repo = resolve(import.meta.dirname, "../..");
const tool = (action: string) => fixture.tool.replace(/cam_view_image$/, "cam_project_" + action);
const tools = ["list", "read", "decide", "publish"].map(tool);
const rows = (file: string): Json[] => readFileSync(file, "utf8").trim().split("\n").map(row => JSON.parse(row));
const access = (): Access => ({ list: ["image", "pdf", "log", "audio", "video"], read: ["image", "pdf", "log", "audio", "video"], publish: ["image"],
  decide: true, expires: Date.now() + 3_600_000 });

// Claude Code saves audio locally and sends a text reference. Resolve only
// a synthetic file in this disposable session's own tool-results directory.
function checkAudio(home: string, session: string, parts: Json[], expected?: Buffer) {
  assert(parts.every(p => p.type === "image" || p.type === "text"));
  const info = JSON.parse(parts[0].text);
  assert.equal(info.audioDelivery, expected ? "client-file" : undefined);
  assert.equal(info.summary.includes("Claude Code saves the WAV as a local attachment."), !!expected);
  assert.equal(info.summary.includes("The reference alone contains no audible audio."), !!expected);
  const notices = parts.filter(p => p.type === "text" && p.text.startsWith("[Audio from plugin:"));
  assert.equal(notices.length, expected ? 1 : 0);
  if (!expected) return;
  const marker = notices[0].text;
  assert(marker.includes("audio/wav") && marker.includes(" saved to "));
  const file = basename(marker);
  assert(/^mcp-plugin_codex-attachment-manager_codex_attachment_manager-blob-[\w-]+\.wav$/.test(file));
  const native = locateNativeSession("claude", session, join(home, "config"));
  const path = join(dirname(native), session, "tool-results", file);
  assert(marker.endsWith(" saved to " + path) && realpathSync.native(path) === path);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1 && stat.size === expected.length);
  assert(readFileSync(path).equals(expected), "The CLI saved different samples");
}

function provider() {
  let error: unknown, reply: Json | undefined;
  const requests: Json[] = [];
  const mock = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url?.split("?")[0] !== "/v1/messages" || req.headers["x-api-key"] !== key) {
      res.writeHead(403).end();
      return;
    }
    try {
      const bytes = [];
      for await (const part of req) bytes.push(part);
      const body = JSON.parse(Buffer.concat(bytes).toString());
      assert.equal(req.socket.localAddress, "127.0.0.1");
      const { sessionId, agentId } = claudeIdentity(req.headers);
      const user = JSON.parse(body.metadata.user_id);
      assert(sessionId && sessionId === user.session_id && !agentId && !user.account_uuid);
      assert.deepEqual(body.tools.map((t: Json) => t.name).sort(), [fixture.tool, ...tools].sort());
      requests.push(body);
      sendMessage(res, body, reply ?? text("OK"));
      reply = undefined;
    } catch (err) {
      error ??= err;
      res.writeHead(400).end("{}");
    }
  });
  async function send(cli: Session, use?: Json) {
    reply = use;
    const from = requests.length;
    const { result } = await cli.send([text(use ? "Run the project operation." : "Ready?")], 60_000);
    if (error) throw error;
    assert(result && result.subtype === "success" && !result.is_error, "CLI session failed");
    assert.equal(requests.length - from, use ? 2 : 1);
    for (const req of requests.slice(from)) assert.equal(JSON.parse(req.metadata.user_id).session_id, result.session_id);
    return result;
  }
  return { mock, requests, send };
}

export async function probe(keep = false) {
  const base = join(repo, "local");
  mkdirSync(base, { recursive: true });
  const home = realpathSync(mkdtempSync(join(base, "project-claude-")));
  const { mock, requests, send } = provider();
  const previous = process.env.CAM_DATA_DIR;
  let engine, store: ProjectStore | undefined, sdk: ProjectConnection | undefined, cli: Session | undefined;
  try {
    const preload = new URL("./project-claude-probe-engine.ts", import.meta.url);
    const started = await startFixture(home, mock, "en", preload);
    engine = started.engine;
    const { env, cwd, plugin } = started;
    const root = env.CAM_DATA_DIR!;
    const inbox = join(cwd, "CAM-Inbox"), other = join(home, "unrelated");
    mkdirSync(inbox);
    mkdirSync(other);
    const foreign = new ProjectStore(root, other, true);
    const secret = testImages.whiteTriangle();
    let outside;
    try {
      outside = await foreign.upload("foreign.png", Readable.from([secret]));
      foreign.manage({ op: "share", id: outside.id, sharing: { hosts: ["claude"] } });
    } finally { foreign.close(); }
    store = new ProjectStore(root, cwd, true);
    store.manage({ op: "inbox", enabled: true });
    process.env.CAM_DATA_DIR = root;
    sdk = await connectProject({ camRoot: repo, project: cwd, app: "studio", tenant: "local",
      session: randomUUID(), secret: randomBytes(32) });
    const source = sdk.turn(randomUUID());
    await assert.rejects(source.list(), { code: "access" });
    const studio = store.state().peers.find(p => p.host === "sdk");
    assert(studio && !studio.access && studio.fingerprint === sdk.fingerprint);
    store.manage({ op: "access", key: studio.key, access: access() });
    const first = testImages.blueCircle(), second = testImages.redSquare();
    const file = "design.png", slot = "cover";
    writeFileSync(join(inbox, file), first);
    const original = await source.publish({ file, title: "Blue" });
    await source.decide({ slot, id: original.id, base: 0 });
    const pdf = pdfFile({ pages: 3, scanned: [2] });
    const page = execFileSync("pdftoppm", ["-f", "2", "-l", "2", "-singlefile", "-scale-to", "1536", "-png", "-"],
      { input: pdf, timeout: 10_000, windowsHide: true });
    const proof = await store.upload("proof.pdf", Readable.from([pdf]));
    store.manage({ op: "share", id: proof.id, sharing: { hosts: ["claude"], limit: { page: 2 } } });
    const hidden = randomUUID(), line = "code-" + randomUUID();
    const log = await store.upload("status.log", Readable.from([Buffer.from(hidden + "\n" + line + "\n" + hidden)]));
    store.manage({ op: "share", id: log.id, sharing: { hosts: ["claude"], limit: { firstLine: 2, lastLine: 2 } } });
    const tone = Buffer.from(sample().data, "base64");
    const audio = await store.upload("tone.wav", Readable.from([tone]));
    execFileSync("ffmpeg", ["-v", "error", "-nostdin",
      ...["red", "blue"].flatMap(c => ["-f", "lavfi", "-i", "color=" + c + ":s=320x180:r=10:d=2"]),
      "-f", "wav", "-i", "pipe:0", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-map", "2:a",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "alac", "clip.mp4"],
    { cwd: home, input: tone, timeout: 15_000, windowsHide: true });
    const video = await store.upload("clip.mp4", Readable.from([readFileSync(join(home, "clip.mp4"))]));
    for (const { id } of [audio, video]) {
      store.manage({ op: "share", id, sharing: { hosts: ["claude"], limit: { start: 0, end: 4 } } });
    }
    // Replace the input before Claude reads it. The snapshot must still be blue.
    writeFileSync(join(inbox, file), second);

    let session = "", count = 0;
    async function start(allow: boolean, project = cwd) {
      await cli?.close();
      cli = new Session(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--model", "sonnet", "--effort", "low", "--tools", "", "--setting-sources", "user", "--disable-slash-commands", "--no-chrome",
        "--permission-mode", "dontAsk", "--permission-prompts", "none", "--system-prompt", "Local fixture.",
        ...(allow ? ["--allowedTools", ...tools] : []), "--plugin-dir", plugin], env, project, join(home, "events.jsonl"));
      session = (await send(cli)).session_id;
      const native = transcript(home, session);
      assert(native.length && native.every(row => realpathSync(row.cwd) === project));
    }
    async function call(action: ProjectAction, input: Json, expected: "ok" | "denied" | "host" | "unsigned" = "ok") {
      const id = "toolu_" + randomUUID(), name = tool(action);
      const result = await send(cli!, { type: "tool_use", name, input, id });
      assert.equal(result.session_id, session);
      assert.equal(result.permission_denials?.length ?? 0, expected === "host" ? 1 : 0);
      const list = requests.at(-1)!.messages.flatMap((m: Json) => blocks(m.content)) as Json[];
      assert.deepEqual(list.find(b => b.type === "tool_use" && b.id === id)?.input, input);
      const output = list.find(b => b.type === "tool_result" && b.tool_use_id === id);
      assert(output);
      const parts = blocks(output.content);
      assert.equal(!!output.is_error, expected !== "ok", action + ": " + parts[0].text);
      const trace = rows(join(home, "calls.jsonl")).filter(entry => entry.call === id);
      const binding = trace.find(entry => entry.op === "project");
      const row = transcript(home, session).findLast(row => row.type === "user" && row.promptId && !row.toolUseResult);
      assert(binding && binding.session === session && binding.prompt === row?.promptId && binding.status === 200);
      assert.deepEqual(binding.args, input);
      const rpc = trace.filter(entry => entry.op === "rpc");
      assert.deepEqual(rpc, expected === "host" ? [] : [{ op: "rpc", status: expected === "unsigned" ? 403 : 200, owner: session, call: id,
        tool: "cam_project_" + action, args: input }]);
      count++;
      if (expected !== "ok") {
        assert(parts.every(part => part.type === "text"));
        assert(!JSON.stringify(parts).includes(original.title));
        return { parts, data: undefined };
      }
      return { data: JSON.parse(parts[0].text), parts };
    }

    await start(false);
    await call("list", {}, "host");
    assert(!store.state().peers.some(p => p.host === "claude"));
    await start(true);
    await call("list", {}, "unsigned");
    assert(!store.state().peers.some(p => p.host === "claude"));
    writeFileSync(join(home, "owner.json"), JSON.stringify({ accountUuid: randomUUID(), organizationUuid: randomUUID() }));
    const pending = await call("list", {}, "denied");
    const actor = store.state().peers.find(p => p.host === "claude");
    assert(actor && !actor.access && pending.parts[0].text.includes(actor.fingerprint));
    store.manage({ op: "access", key: actor.key, access: access() });
    const listed = (await call("list", {})).data;
    assert.deepEqual(listed.versions.map((v: Json) => v.id).sort(), [original.id, proof.id, log.id, audio.id, video.id].sort());
    assert.equal(listed.decisions[0].by, "sdk");
    const voice = await call("read", { id: audio.id, start: 0, end: 4 });
    checkAudio(home, session, voice.parts, tone);
    const movie = { start: 0, end: 4, frames: 2, sound: false };
    const frames = (await store.preview(video.id, movie)).parts;
    assert(frames.length === 2 && frames[0].type === "image" && frames[1].type === "image" &&
      frames[0].data !== frames[1].data);
    for (const sound of [false, true]) {
      const { parts } = await call("read", { id: video.id, ...movie, sound });
      assert.deepEqual(parts.filter(b => b.type === "image").map(b => b.source.data), [frames[0].data, frames[1].data]);
      checkAudio(home, session, parts, sound ? tone : undefined);
    }
    await call("read", { id: outside.id }, "denied");
    const read = await call("read", { id: original.id });
    assert.equal(read.data.id, original.id);
    assert.deepEqual(read.parts.filter(b => b.type === "image").map(b => b.source.data), [first.toString("base64")]);
    await call("read", { id: proof.id, page: 1 }, "denied");
    const proofPage = await call("read", { id: proof.id, page: 2 });
    assert.deepEqual(proofPage.parts.filter(b => b.type === "image").map(b => b.source.data), [page.toString("base64")]);
    await call("read", { id: log.id, firstLine: 1, lastLine: 2 }, "denied");
    assert.equal((await call("read", { id: log.id, firstLine: 2, lastLine: 2 })).parts[1].text.trim(), line);
    const published = (await call("publish", { file, asset: original.asset, title: "Red" })).data;
    assert(published.source === "claude" && published.version === 2 && published.asset === original.asset);
    const choice = { slot, id: published.id, base: listed.decisions[0].revision };
    const decision = (await call("decide", choice)).data;
    assert(decision.id === published.id && decision.by === "claude" && decision.revision === 2);
    await call("decide", { ...choice, id: original.id }, "denied");
    const receiver = sdk.turn(randomUUID());
    assert.deepEqual((await receiver.list()).decisions, [decision]);
    assert.deepEqual(Buffer.concat(await Array.fromAsync(receiver.original(published.id))), second);
    const at = requests.length;
    await start(true, other);
    await call("list", {}, "denied");
    await call("read", { id: outside.id }, "denied");
    await start(true);
    assert.deepEqual((await call("list", {})).data.decisions, [decision]);
    store.manage({ op: "access", key: actor.key, access: null });
    await call("read", { id: original.id }, "denied");
    await call("list", {}, "denied");
    assert(!JSON.stringify(requests.slice(at)).includes(first.toString("base64")));
    assert(!JSON.stringify(requests).includes(secret.toString("base64")));
    assert(!JSON.stringify(requests).includes(hidden));
    assert(!JSON.stringify(requests).includes(pdf.toString("base64")));
    assert(!JSON.stringify(requests).includes(tone.toString("base64")));
    return { version: transcript(home, session)[0].version, tools: tools.length, calls: count,
      requests: requests.length, sdkRoundTrip: true, localWavs: 2, audioBlocksSent: 0, ...(keep && { home }) };
  } finally {
    if (previous === undefined) delete process.env.CAM_DATA_DIR;
    else process.env.CAM_DATA_DIR = previous;
    await cli?.close();
    await sdk?.close();
    store?.close();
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
if (isEntryPoint(import.meta.url)) console.log(await probe(process.argv.includes("--keep")));
