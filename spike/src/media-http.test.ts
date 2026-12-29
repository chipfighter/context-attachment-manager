// Real local proxy and authenticated listener. The engine child replaces only
// its HTTP writer, and observes which production request reader handled the POST.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempDisposableSync, readFileSync, realpathSync } from "node:fs";
import { request } from "node:http";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import { readManagedBody as readBody } from "../../plugin/src/core/engine/request-body.ts";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import type { sendUpstream as writer } from "../../plugin/src/core/engine/upstream.ts";
import { sample } from "../transport/astra-clips.ts";
import { engineTestPort } from "./proxy-test-ports.ts";

type Json = Record<string, any>;
const endpoint = "/backend-api/codex/responses";
let streamed: boolean | undefined, failOnce = true;
export { BodyTooLarge, requestLimit } from "../../plugin/src/core/engine/request-body.ts";
export const readManagedBody: typeof readBody = async (...args) => {
  const incoming = await readBody(...args);
  streamed = incoming.streamed;
  return incoming;
};

// Return just the synthetic audio and counters to the test over loopback.
export const sendUpstream: typeof writer = async (target, out) => {
  assert.ok(target.host === "chatgpt.com" && target.port === 443 && target.secure);
  assert.ok(out.path === endpoint && out.method === "POST" && out.body);
  assert.equal(Number(out.headers["content-length"]), out.body.length);
  const raw = decodeBody(out.body, out.headers["content-encoding"] as string);
  assert.ok(raw);
  const text = raw.toString();
  const { input, instructions }: { input: Json[]; instructions?: string } = JSON.parse(text);
  if (streamed) assert.equal(instructions?.length, 4 * 1024 ** 2);
  const sounds = input.flatMap(row => row.output ?? []).filter(p => p.type === "input_audio").map(p => p.audio_url);
  assert.equal((text.match(/"input_audio"/g) ?? []).length, sounds.length);
  const result = { streamed, sounds, references: (text.match(/CAM-AUDIO-/g) ?? []).length,
    object: "response", status: sounds.length === 6 ? "incomplete" : "completed",
    hint: input.some(row => row.type === "message" && row.role === "developer" &&
      row.content.some((part: Json) => part.text?.includes("cam_listen"))) };
  streamed = undefined;
  const status = sounds.length && failOnce ? 503 : 200;
  if (status === 503) failOnce = false;
  return { status, headers: { "content-type": "application/json" }, body: Readable.from([Buffer.from(JSON.stringify(result))]),
    proto: "http/1.1", reused: false, retries: Number(sounds.length === 7), connectMs: 0, cancel() {} };
};

async function engine() {
  process.once("disconnect", () => process.exit());
  const proxy = new URL("../../plugin/src/proxy.ts", import.meta.url).href;
  const hooks = new Set(["./core/engine/upstream.ts", "./core/engine/request-body.ts"]);
  registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL !== proxy || !hooks.delete(specifier)) return next(specifier, context);
    return { shortCircuit: true, url: import.meta.url };
  } });
  const { runProxy } = await import(proxy);
  assert.equal(hooks.size, 0, "outbound HTTP writer must be replaced before starting");
  await runProxy();
  process.send!("ready");
}

async function post(port: number, peer: Json, q: Json, chunked = false) {
  const raw = Buffer.from(JSON.stringify(chunked ? { ...q, instructions: "x".repeat(4 * 1024 ** 2) } : q));
  assert.equal(raw.length > 4 * 1024 ** 2, chunked);
  const body = chunked ? raw : zstdCompressSync(raw);
  const meta = { thread_id: peer.session, session_id: peer.session, turn_id: peer.turn,
    ...(chunked ? { turn_trigger: "composer", agent_path: "/root" } : {}) };
  const req = request({ host: "127.0.0.1", port, path: endpoint, method: "POST", agent: false,
    signal: AbortSignal.timeout(20_000), headers: {
      authorization: "Bearer synthetic", "chatgpt-account-id": peer.account,
      "content-type": "application/json", "x-codex-turn-metadata": JSON.stringify(meta),
      ...(chunked ? { "transfer-encoding": "chunked" } : { "content-encoding": "zstd", "content-length": body.length }),
    } });
  const pending = once(req, "response");
  if (chunked) {
    for (let pos = 0; pos < body.length; pos += 65536) {
      if (!req.write(body.subarray(pos, pos + 65536))) await once(req, "drain");
    }
    req.end();
  } else req.end(body);
  const [res] = await pending;
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk);
  const reply = Buffer.concat(chunks).toString();
  assert.ok(reply.startsWith("{"), "proxy status " + res.statusCode + ": " + reply.slice(0, 300));
  const result = JSON.parse(reply);
  assert.equal(result.streamed, chunked, "expected production request reader");
  return { ...result, status: res.statusCode };
}

async function exercise() {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-http-audio-"));
  const dir = temp.path, port = await engineTestPort("media");
  const { audioFixture } = await import("./media-relay-fixture.ts");
  using f = audioFixture(dir, port);
  const wav = sample().data;
  f.save(Buffer.from(wav, "base64"));
  const child = fork(import.meta.filename, ["--mock-audio-engine", "--port", String(port), "--stay", "--force-http"], {
    cwd: dir, execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"], env: {
      SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: dir, TMP: dir,
      HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, CAM_AUTO_UPDATE: "0",
      CAM_DATA_DIR: join(dir, "state"), CODEX_HOME: join(dir, "home"), CLAUDE_CONFIG_DIR: join(dir, "claude"),
      CAM_AUDIO_WINDOW: "batch",
      GEMINI_HOME: join(dir, "gemini"), HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1",
    },
  });
  const exited = once(child, "exit");
  try {
    const [message] = await Promise.race([once(child, "message", { signal: AbortSignal.timeout(15_000) }), exited]);
    assert.equal(message, "ready");
    const { engineHealth } = await import("../../plugin/src/engine.ts");
    assert.equal((await engineHealth(port, 2000, undefined, join(dir, "state")))?.pid, child.pid);
    const first = f.begin("Listen to mix.wav.");
    const initial = await post(port, first.peer, f.request());
    assert.ok(initial.status === 200 && initial.hint && !initial.sounds.length);
    await first.call([{ file: "mix.wav" }]).finish();
    const original = f.request();
    const archived = readFileSync(f.path);
    for (const [chunked, status] of [[false, 503], [false, 200], [true, 200]] as const) {
      const result = await post(port, first.peer, original, chunked);
      assert.equal(result.status, status);
      assert.equal(result.references, 0);
      assert.equal(result.sounds.length, 1);
      assert.ok(result.sounds[0] === "data:audio/wav;base64," + wav, "exact WAV bytes, including retries");
      if (status === 503) f.save(Buffer.from("overwritten since the first attempt"));
    }
    assert.ok(readFileSync(f.path).equals(archived));
    assert.equal(f.status().versions, 1);
    // Six gets an incomplete 200. Its group stays unconfirmed, so the
    // seventh still fits without rotation. Eight may then leave five
    // references, even though the original on disk is no longer a WAV.
    const clip = { file: "mix.wav", revision: 1, start: 0, end: 0.02 };
    for (let n = 2; n <= 8; n++) {
      // Exercise the transport window with different sample ranges.
      await first.call(n === 8 ? [clip, { ...clip, end: 0.04 }] : [{ ...clip, start: (n - 2) / 1000 }]).finish();
      const sent = await post(port, first.peer, f.request(), n % 2 === 0);
      assert.deepEqual([sent.status, sent.sounds.length, sent.references], n < 8 ? [200, n, 0] : [200, 4, 5]);
      if (n === 8) {
        const retry = await post(port, first.peer, f.request());
        assert.deepEqual(retry.sounds, sent.sounds);
        assert.equal(retry.references, 5);
      }
    }
    first.end();
    for (const prompt of ["Only change the captions.", ""]) {
      const text = f.begin(prompt);
      const follow = await post(port, text.peer, f.request());
      assert.ok(follow.status === 200 && !follow.hint && !follow.sounds.length && follow.references === 8);
      text.end();
    }
    const next = f.begin("Replay mix.wav.");
    assert.ok((await post(port, next.peer, f.request(), true)).hint);
    await next.call([{ file: "mix.wav", revision: 1 }]).finish();
    f.revoke();
    for (const chunked of [false, true]) {
      const denied = await post(port, next.peer, f.request(), chunked);
      assert.ok(denied.status === 200 && !denied.hint && !denied.sounds.length && denied.references === 9);
    }
    assert.doesNotMatch(readFileSync(f.path, "utf8"), /input_audio|data:audio/);
  } finally {
    if (child.connected) child.disconnect();
    await exited;
  }
}

if (process.send && process.argv.includes("--mock-audio-engine")) {
  engine().catch(error => { console.error(error); process.exit(1); });
} else {
  test("runProxy delivers the same WAV on buffered zstd and streamed chunked HTTP, never after revocation",
    { skip: !["win32", "linux"].includes(process.platform), timeout: 90_000 }, exercise);
}
