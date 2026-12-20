// #33 — zstd bodies observed by a local upstream, without contacting a model.
// Use an inline audio_url as in eval-media-policies.ts. Other audio formats may differ.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { engineTestPort } from "../src/proxy-test-ports.ts";
import { line, turn } from "../src/testfixtures.ts";
import { png } from "../src/testkit.ts";

const count = 24;
let seed = 237;
function rand() {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return seed >>> 0;
}
function makeWave() {
  const rate = 24000, size = 12 * rate * 2;
  const buf = Buffer.alloc(size + 44);
  buf.write("RIFF");
  buf.writeUInt32LE(size + 36, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(2 * rate, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(size, 40);
  for (let i = 0; i < size / 2; i++) {
    buf.writeInt16LE(Math.round(12000 * Math.sin(i * 2 * Math.PI * 440 / rate)) + (rand() % 2048) - 1024, 44 + 2 * i);
  }
  return buf;
}
const audio = { type: "input_audio", audio_url: "data:audio/wav;base64," + makeWave().toString("base64") };
const image = { type: "input_image", image_url: "data:image/png;base64," +
  png(800, 800, () => [rand() & 255, rand() & 255, rand() & 255]).toString("base64") };
const text = (s: string) => ({ type: "input_text", text: s });
const message = (s: string) => ({ type: "message", role: "user", content: [text(s)] });
const response = (obj: object) => line("response_item", obj);
const day = "2026-09-24T10-00-00-";

function fixture(root: string, name: string, img: boolean, wav: boolean) {
  const id = randomUUID();
  const file = join(root, "sessions", "rollout-" + day + id + ".jsonl");
  const input: object[] = [message("Render."), {
    type: "custom_tool_call", name: "exec", call_id: "c1",
    input: (img ? "generatedImage(await tools.image_gen__imagegen({}));" : "") + (wav ? "audio(wav);" : "") + 'text("OK")',
  }, {
    type: "custom_tool_call_output", call_id: "c1", output: [text("OK"), ...img ? [image] : [], ...wav ? [audio] : []],
  }];
  writeFileSync(file, line("session_meta", { id }) + turn("t1") + input.map(response).join(""));
  writeSelection({ threadId: id, auto: true, autoSince: "2026-09-24T10:00:00Z", unchecked: {}, pinned: {} }, join(root, "selection"));
  return { name, id, file, input, img, wav, bytes: 0, times: [] as number[], next: 0 };
}

async function run(root: string) {
  mkdirSync(join(root, "sessions"));
  const arms = [fixture(root, "text", false, false), fixture(root, "image", true, false),
    fixture(root, "audio", false, true), fixture(root, "both", true, true)];
  const port = await engineTestPort("perf");
  const upstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const b of req) chunks.push(b);
    const body = Buffer.concat(chunks);
    assert.equal(req.headers["content-encoding"], "zstd");
    const decoded = JSON.parse(zstdDecompressSync(body).toString());
    const parts = decoded.input.flatMap((i: any) => Array.isArray(i.output) ? i.output : []);
    res.end(JSON.stringify({ bytes: body.length,
      images: parts.filter((p: any) => p.image_url === image.image_url).length,
      audios: parts.filter((p: any) => p.audio_url === audio.audio_url).length }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const addr = upstream.address();
  assert(addr && typeof addr === "object");
  const child = spawn(process.execPath, [join(import.meta.dirname, "../src/proxy-http-fixture.ts")], {
    windowsHide: true, env: { ...process.env, CAM_DATA_DIR: root, CODEX_HOME: root, LOCALAPPDATA: root,
      CLAUDE_CONFIG_DIR: root, NO_PROXY: "*", no_proxy: "*", CAM_TEST_PROXY_PORT: String(port),
      CAM_TEST_UPSTREAM_PORT: String(addr.port), CAM_TEST_UPSTREAM_H2: "0", CAM_TEST_ENGINE_ARGS: "" },
  });
  const closed = once(child, "close");
  try {
    for (let n = 0; (await engineHealth(port, 300, undefined, root))?.pid !== child.pid; n++) {
      assert(n < 100 && child.exitCode === null, "engine unavailable");
      await sleep(100);
    }
    for (let i = 0; i <= count; i++) {
      const next = i === count;
      for (let j = 0; j < arms.length; j++) {
        const a = arms[(j + i) % arms.length];
        const call_id = "stage" + i;
        const more = next ? [message("Continue.")] : i === 0 ? [] : [
          { type: "function_call", name: "read_stage", call_id, arguments: "{}" },
          { type: "function_call_output", call_id, output: "OK" },
        ];
        a.input.push(...more);
        appendFileSync(a.file, (next ? turn("t2") : "") + more.map(response).join(""));
        const body = zstdCompressSync(JSON.stringify({ model: "synthetic", input: a.input }));
        const start = performance.now();
        const res = await fetch("http://127.0.0.1:" + port + "/backend-api/codex/responses", {
          method: "POST", headers: { "content-type": "application/json", "content-encoding": "zstd",
            "x-codex-turn-metadata": JSON.stringify({ thread_id: a.id, turn_id: next ? "t2" : "t1" }) },
          body, signal: AbortSignal.timeout(30000),
        });
        const ms = performance.now() - start;
        assert.equal(res.status, 200);
        const { bytes, images, audios } = await res.json();
        assert.equal(images, Number(a.img && !next), a.name + " images at " + i);
        assert.equal(audios, Number(a.wav), a.name + " audio at " + i);
        if (next) a.next = bytes;
        else { a.bytes += bytes; a.times.push(ms); }
      }
    }
    for (const a of arms) {
      a.times.sort((x,y) => x-y);
      const percentile = (p: number) => Math.round(a.times[Math.ceil(p * count) - 1]);
      console.log(JSON.stringify({ arm: a.name, count, bytes: a.bytes, nextBytes: a.next,
        loopbackP50: percentile(.5), loopbackP95: percentile(.95) }));
    }
  } finally {
    child.kill();
    await closed;
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
}
const temp = mkdtempDisposableSync(join(tmpdir(), "cam-audio-"));
try { await run(temp.path); } finally { temp.remove(); }
