// Manual #30 reproduction. Run node spike/src/large-codex-request.ts [--zstd].
// Synthetic screenshots and loopback HTTP only. The peak RSS is for the engine process alone.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, createReadStream, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { createZstdCompress, createZstdDecompress } from "node:zlib";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { line, THREAD, turn } from "./testfixtures.ts";
import { png } from "./testkit.ts";

const compressed = process.argv.includes("--zstd");
const requestBytes = 135_929_414;
const count = 32;
const digest = (url: string) => createHash("sha256").update(url).digest("hex");
const id = (i: number) => `IMG-${String(i).padStart(3, "0")}`;

// Generate one valid, distinct RGB PNG per record. Stream its JSON from the same rollout file
// when sending the request, so the sender needs neither a second file nor a 130 MiB string.
function history(root: string) {
  let state = 0x2545f491;
  const pixel = (): [number, number, number] => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return [state & 255, (state >>> 8) & 255, (state >>> 16) & 255];
  };
  const image = (w: number, h: number) => ({ type: "input_image", image_url: "data:image/png;base64," + png(w, h, pixel).toString("base64") });
  const day = join(root, "codex", "sessions", "2026", "09", "24");
  mkdirSync(day, { recursive: true });
  const file = join(day, `rollout-2026-09-24T10-00-00-${THREAD}.jsonl`);
  const header = line("session_meta", { id: THREAD }) + turn("t1");
  writeFileSync(file, header);
  const ranges: { start: number; end: number }[] = [];
  let offset = Buffer.byteLength(header);
  const add = (item: object) => {
    const prefix = '{"type":"response_item","payload":';
    const payload = Buffer.from(JSON.stringify(item));
    const start = offset + prefix.length;
    ranges.push({ start, end: start + payload.length - 1 });
    appendFileSync(file, prefix);
    appendFileSync(file, payload);
    appendFileSync(file, "}\n");
    offset = start + payload.length + 2;
  };
  add({ type: "message", role: "user", content: [{ type: "input_text", text: "Check the screen" }] });
  let pinned = "";
  for (let i = 1; i <= count; i++) {
    const shot = image(1024, 1024);
    if (i === 1) pinned = digest(shot.image_url);
    add({ type: "function_call", call_id: `shot-${i}`, name: "screenshot", arguments: "{}" });
    add({ type: "function_call_output", call_id: `shot-${i}`, output: [shot] });
  }
  add({ type: "message", role: "assistant", content: [{ type: "output_text", text: "Done" }] });
  const at = "2026-09-24T10:00:00Z";
  writeSelection({ threadId: THREAD, auto: true, autoSince: at, unchecked: {}, pinned: { "function_call_output:shot-1#0": { id: "IMG-001", at } } }, join(root, "selection"));
  const fresh = image(768, 500); // Not recorded yet.
  const prefix = '{"model":"synthetic","input":[';
  const tail = JSON.stringify({ type: "message", role: "user", content: [fresh] }) + "]}";
  const padding = requestBytes - Buffer.byteLength(prefix + tail) - ranges.reduce((n, r) => n + r.end - r.start + 2, 0);
  assert.ok(padding >= 0 && padding < 512 * 1024);
  async function* body() {
    yield prefix;
    for (const range of ranges) {
      yield* createReadStream(file, range);
      yield ",";
    }
    yield tail;
    yield Buffer.alloc(padding, 32);
  }
  return { body, pinned, fresh: digest(fresh.image_url) };
}

async function run(root: string) {
  const expected = history(root);
  const port = await engineTestPort("perf");
  let decoded = 0, sent = 0;
  const chunks: Buffer[] = [];
  const upstream = http.createServer((req, res) => {
    const stream = req.headers["content-encoding"] === "zstd" ? req.pipe(createZstdDecompress()) : req;
    req.on("data", chunk => { sent += chunk.length; });
    stream.on("error", () => res.destroy());
    stream.on("data", chunk => {
      decoded += chunk.length;
      // Bound memory even when an unfixed engine forwards the entire request.
      if (decoded < 10 * 1024 * 1024) chunks.push(chunk);
    });
    stream.on("end", () => res.end("{}"));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const probe = 'process.on("message", () => process.send(process.resourceUsage().maxRSS))';
  const child = fork(new URL("./proxy-http-fixture.ts", import.meta.url), [], {
    execArgv: ["--import", "data:text/javascript," + encodeURIComponent(probe)],
    env: {
      ...process.env, CAM_DATA_DIR: root, CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"),
      LOCALAPPDATA: join(root, "appdata"), CAM_TEST_PROXY_PORT: String(port), CAM_TEST_UPSTREAM_PORT: String(address.port),
      CAM_TEST_UPSTREAM_H2: "0", CAM_MAX_BODY_MIB: "", NO_PROXY: "*", no_proxy: "*",
    },
  });
  const closed = once(child, "close");
  try {
    const deadline = Date.now() + 10_000;
    while ((await engineHealth(port, 300))?.pid !== child.pid) {
      assert.ok(Date.now() < deadline && child.exitCode === null, "engine did not start");
      await sleep(50);
    }
    const req = http.request({
      hostname: "127.0.0.1", port, path: "/backend-api/codex/responses", method: "POST", agent: false,
      headers: {
        "content-type": "application/json", "x-codex-turn-metadata": JSON.stringify({ thread_id: THREAD, turn_id: "t2" }),
        ...(compressed ? { "content-encoding": "zstd" } : { "content-length": requestBytes }),
      },
    });
    req.setTimeout(60_000, () => req.destroy(new Error("proxy timed out")));
    const source = Readable.from(expected.body(), { objectMode: false });
    const compressor = compressed ? createZstdCompress() : null;
    let wireBytes = 0;
    (compressor ?? source).on("data", chunk => { wireBytes += chunk.length; });
    const [[response]] = await Promise.all([once(req, "response"), compressor ? pipeline(source, compressor, req) : pipeline(source, req)]);
    response.resume();
    await once(response, "end");
    const peak = once(child, "message", { signal: AbortSignal.timeout(5000) });
    child.send("peak");
    const peakMiB = Math.round((await peak)[0] / 1024);
    console.log(JSON.stringify({ encoding: compressed ? "zstd" : "identity", status: response.statusCode, requestBytes, wireBytes, upstreamBytes: sent, upstreamDecodedBytes: decoded, enginePeakMiB: peakMiB }));
    assert.equal(response.statusCode, 200);
    assert.equal(compressor?.bytesWritten ?? wireBytes, requestBytes);
    assert.ok(decoded > 0 && decoded < 10 * 1024 * 1024, "earlier screenshots were not removed");
    const { input } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const outputs = input.filter((item: { type: string }) => item.type === "function_call_output");
    assert.equal(outputs.length, count);
    assert.equal(outputs[0].call_id, "shot-1");
    assert.ok(outputs[0].output.some((part: { image_url?: string }) => part.image_url && digest(part.image_url) === expected.pinned));
    assert.equal(input.at(-1).role, "user");
    assert.equal(digest(input.at(-1).content.at(-1).image_url), expected.fresh);
    for (let i = 2; i <= count; i++) {
      const item = outputs[i - 1];
      assert.equal(item.call_id, `shot-${i}`);
      assert.ok(item.output.some((p: { text?: string }) => p.text?.includes(id(i))), `missing placeholder ${id(i)}`);
    }
    const images = input.flatMap((item: { output?: object[]; content?: object[] }) => item.output ?? item.content ?? [])
      .filter((p: { type: string }) => p.type === "input_image").map((p: { image_url: string }) => digest(p.image_url));
    assert.deepEqual(images, [expected.pinned, expected.fresh], "only the pinned and unrecorded images should be sent, byte for byte");
  } finally {
    child.kill();
    await closed;
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
}

const root = mkdtempSync(join(tmpdir(), "cam-large-codex-"));
try { await run(root); }
finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
