// Loopback only. The fixture replaces the outbound TLS handshake in the child.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdtempDisposableSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { toolsFor } from "../../plugin/src/mcp-codex.ts";
import { line, red, startThread, THREAD, turn } from "./testfixtures.ts";
import { engineTestPort } from "./proxy-test-ports.ts";

type Item = Record<string, any>;
const endpoint = "/backend-api/codex/responses";
const text = (text: string) => ({ type: "input_text", text });
const exec = (call_id: string, input: string) => ({ type: "custom_tool_call", namespace: "functions",
  name: "exec", id: "ctc_" + call_id, call_id, input, status: "completed" });
const result = (call_id: string, ...output: Item[]) => ({ type: "custom_tool_call_output",
  id: "cto_" + call_id, call_id, output: [text("Script completed"), ...output] });

// Deterministic mono PCM16 with enough entropy to measure the compressed upload too.
function sound(seconds: number, seed: number) {
  const wav = Buffer.alloc(44 + 48000 * seconds);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 44; i < wav.length; i += 2) {
    seed = Math.imul(seed, 1664525) + 1013904223;
    wav.writeUInt16LE(seed >>> 16, i);
  }
  return { type: "input_audio", audio_url: "data:audio/wav;base64," + wav.toString("base64") };
}

test("streamed zstd HTTP keeps the first native WAV on retry and folds only replayable audio", { timeout: 60_000 }, async t => {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-native-audio-"));
  const root = temp.path, port = await engineTestPort("media");
  const tool = toolsFor("en").find(t => t.name === "cam_read_audio");
  assert.ok(tool);
  const reader = { type: "function", name: tool.name, parameters: tool.inputSchema };
  const turn_id = "turn_audio", account = "offline-account";
  const file = startThread(join(root, "sessions"), THREAD, { source: "cli", cwd: root,
    creator_account_id: account, creator_user_id: "offline-user", session_id: THREAD });
  const autoSince = "2026-01-01T00:00:00Z";
  writeSelection({ threadId: THREAD, auto: true, unchecked: {}, autoSince, autoAt: autoSince }, join(root, "selection"));
  appendFileSync(file, turn(turn_id) + line("turn_context", { turn_id, cwd: root, disabled_plugin_ids: [] }));
  const input: Item[] = [];
  function record(...items: Item[]) {
    input.push(...items);
    appendFileSync(file, items.map(i => line("response_item", i)).join(""));
  }
  const old = sound(72, 1), latest = [sound(2, 2), sound(2, 3)];
  record({ type: "message", role: "user", content: [text("Compare these takes.")],
    internal_chat_message_metadata_passthrough: { turn_id } },
    exec("first", "audio(a)"), result("first", old, text("take A")));
  const compare = exec("compare", "audio(b); audio(c)");
  const picture = exec("picture", "image(chart)");
  const requests: Buffer[] = [];
  let status = 200, output: Item[] = [];
  const upstream = createServer(async (req, res) => {
    assert.equal(req.url, endpoint);
    assert.equal(req.headers["content-encoding"], "zstd");
    const bytes = await buffer(req);
    assert.equal(Number(req.headers["content-length"]), bytes.length);
    requests.push(bytes);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(status === 200 ? { object: "response", status: "completed", output } : { error: "retry" }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  assert.ok(address && typeof address !== "string");
  const child = spawn(process.execPath, [join(import.meta.dirname, "proxy-http-fixture.ts")], {
    cwd: root, windowsHide: true, stdio: ["ignore", "ignore", "inherit"], env: {
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: root, HOME: root, USERPROFILE: root,
      LOCALAPPDATA: root, APPDATA: root, TMP: root, TEMP: root, TMPDIR: root, NO_PROXY: "*",
      CAM_DATA_DIR: root, CODEX_HOME: root, CODEX_SQLITE_HOME: root, CLAUDE_CONFIG_DIR: root, GEMINI_HOME: root,
      CAM_AUTO_UPDATE: "0", CAM_UPSTREAM_H2: "0", CAM_TEST_PROXY_PORT: String(port),
      CAM_TEST_UPSTREAM_PORT: String(address.port),
    },
  });
  const closed = once(child, "close");
  async function post(options: Item = {}, turn_trigger?: string) {
    const archived = readFileSync(file);
    const raw = Buffer.from(JSON.stringify({ model: "gpt-6.3-astra", input, tools: [reader], tool_choice: "auto", ...options }));
    assert.ok(raw.length > 4 * 1024 ** 2, "exercise the streaming request reader");
    const body = zstdCompressSync(raw);
    const response = await fetch("http://127.0.0.1:" + port + endpoint, {
      method: "POST", body, signal: AbortSignal.timeout(15_000), headers: {
        authorization: "Bearer synthetic", "chatgpt-account-id": account,
        "content-type": "application/json", "content-encoding": "zstd",
        "x-codex-turn-metadata": JSON.stringify({ thread_id: THREAD, session_id: THREAD, turn_id, turn_trigger }),
      },
    });
    assert.equal(response.status, status);
    const reply = await response.json() as { output: Item[] };
    assert.ok(readFileSync(file).equals(archived), "the proxy modified the original rollout");
    assert.equal(requests.length, 1);
    const wire = requests.shift()!, decoded = zstdDecompressSync(wire);
    return { raw, body, wire, decoded, reply };
  }
  try {
    const deadline = Date.now() + 12_000;
    while ((await engineHealth(port, 500, undefined, root))?.pid !== child.pid) {
      assert.ok(child.exitCode === null && Date.now() < deadline, "loopback proxy unavailable");
      await sleep(60);
    }
    status = 503;
    const failed = await post();
    assert.ok(failed.decoded.equals(failed.raw), "the first attempt must deliver the full WAV");
    status = 200;
    output = [compare];
    const retry = await post();
    assert.ok(retry.wire.equals(failed.wire), "retry changed the upstream request");
    record(...retry.reply.output, result("compare", ...latest));
    output = [picture];
    const replay = await post();
    t.diagnostic(`replay bytes (client → upstream) JSON ${replay.raw.length} → ${replay.decoded.length}, zstd ${replay.body.length} → ${replay.wire.length}`);
    assert.ok(replay.body.length - replay.wire.length > 3 * 1024 ** 2, "old PCM still on the wire");
    assert.ok(!replay.decoded.includes(old.audio_url));
    const sent: Item[] = JSON.parse(replay.decoded.toString()).input;
    const marker = sent[2].output[1];
    assert.equal(marker.type, "input_text");
    assert.match(marker.text, /AUD-/);
    const expected = input.with(2, result("first", marker, text("take A")));
    assert.ok(JSON.stringify(sent) === JSON.stringify(expected), "only the earlier audio part may change");

    for (const trigger of ["resume_interrupted_task", "edit_user_message"]) {
      const resumed = await post({}, trigger);
      assert.ok(resumed.decoded.equals(replay.decoded), trigger + " should not re-upload old audio");
    }
    const prediction = await post({}, "composer_predictions");
    assert.ok(prediction.decoded.equals(prediction.raw), "a prediction cannot borrow the main task's reader");

    for (const options of [{ tools: [] }, { tool_choice: "none" }]) {
      const full = await post(options);
      assert.ok(full.decoded.equals(full.raw), "an unavailable reader must keep both groups intact");
    }
    const image = { type: "input_image", image_url: "data:image/png;base64," + red.toString("base64") };
    record(...replay.reply.output, result("picture", image));
    output = [exec("solo", "audio(d)")];
    const mixed = await post();
    assert.ok(mixed.decoded.includes(image.image_url) && !mixed.decoded.includes(old.audio_url));

    await t.test("alternating replays send each short WAV once at its newest position", async () => {
      const solo = [sound(2, 4)];
      record(...mixed.reply.output, result("solo", ...solo));
      output = [exec("notes", "text(notes)")];
      const initial = await post();
      record(...initial.reply.output, result("notes", text("Compare the short takes again.")));

      // The wrapper need not reveal which tool supplied these exact WAVs.
      const replays = [latest, solo, latest, solo].map((clips, i) =>
        ({ clips, call: exec("again" + i, `play(takes[${i % 2}])`) }));
      const originals = [...latest, ...solo];
      output = [replays[0].call];
      let response = await post();
      for (const [i, { call, clips }] of replays.entries()) {
        record(...response.reply.output, result(call.call_id, ...clips));
        output = replays[i + 1] ? [replays[i + 1].call] : [];
        response = await post();
        assert.ok(!response.decoded.includes(old.audio_url), "the long WAV returned");
        const items: Item[] = JSON.parse(response.decoded.toString()).input;
        const heard = items.flatMap(item => (item.output ?? item.content ?? [])
          .filter((part: Item) => part.type === "input_audio")
          .map((part: Item) => [item.call_id, originals.findIndex(wav => wav.audio_url === part.audio_url)]));
        const expected = replays.slice(0, i + 1).slice(-2).flatMap(({ call, clips }) =>
          clips.map(wav => [call.call_id, originals.indexOf(wav)]));
        assert.deepEqual(heard, expected, "audio on replay " + (i + 1));
      }
      assert.ok((await post()).wire.equals(response.wire), "retry changed the replay request");
      status = 413;
      assert.ok((await post()).wire.equals(response.wire));
      status = 200;
      const reduced = await post();
      assert.ok(reduced.decoded.includes(solo[0].audio_url), "lost the newest replay after a 413");
      assert.ok(latest.every(wav => !reduced.decoded.includes(wav.audio_url)), "failed to release earlier replays");
      const after: Item[] = JSON.parse(reduced.decoded.toString()).input;
      const pair = after.find(item => item.call_id === "again2" && item.output)!.output.slice(1);
      assert.equal(pair.length, 2);
      for (const marker of pair) {
        assert.match(marker.text, /此前已附，本次未附|previously attached, not attached now/);
        assert.doesNotMatch(marker.text, /回听|避免|replay|avoid/i);
      }
    });
  } finally {
    child.kill();
    await closed;
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});
