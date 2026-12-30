// Node 24+. Synthetic, forced HTTP/1.1, zstd, one fresh local connection per
// POST. Only the common mock receiver paces body bytes. No real client,
// provider, internet traffic, account, inference or system networking changes.
// Run serially: node scripts/compare-uplink-http.mjs [--smoke] [--rates=10,100,100]
// Each line is ONE measured POST. Match direct/shared to cam/cold and cam/warm
// by (run, mbps, trial). Cold means an empty CAM data cache after startup,
// not a cold OS file cache. Generation, startup and validation are untimed.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, createReadStream, createWriteStream, mkdirSync, mkdtempDisposableSync, statSync } from "node:fs";
import http from "node:http";
import { join, resolve } from "node:path";
import { setImmediate as yieldLoop, setTimeout as sleep } from "node:timers/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdCompress, createZstdDecompress, zstdDecompressSync } from "node:zlib";
import { host, isolatedProxy, launch, listen, source } from "./loopback-http.mjs";

const root = resolve(import.meta.dirname, "..");
const round = n => +n.toFixed(3);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

// Charge each packet against the same absolute clock. Sleeping for a rounded
// duration per read would add thousands of timer errors to fast uploads.
// The receiver accepts at most 64 KiB per read and withholds the last packet
// until its budget elapses even when TCP already buffered the entire request.
const maxPacket = 64 * 1024;
const budgetMs = (bytes, mbps) => bytes * 8 / (mbps * 1000);
async function receive(req, state) {
  let wake;
  const notify = () => wake?.();
  req.on("readable", notify);
  req.on("end", notify);
  req.on("error", notify);
  req.on("close", notify);
  while (!req.readableEnded) {
    if (req.destroyed || req.errored) throw req.errored ?? Error("incomplete mock upload");
    if (!req.readableLength) {
      req.read(0);
      if (!req.readableLength && !req.readableEnded && !req.destroyed)
        await new Promise(resolve => { wake = resolve; });
      wake = undefined;
      continue;
    }
    state.first ??= performance.now();
    const part = req.read(Math.min(req.readableLength, maxPacket));
    assert.ok(part.length > 0 && part.length <= maxPacket);
    const bytes = state.bytes + part.length;
    if (bytes > state.limit) throw Error("mock upload larger than original request");
    const deadline = state.first + budgetMs(bytes, state.mbps);
    for (;;) {
      const left = deadline - performance.now();
      if (left <= 0) break;
      if (left >= 2) await sleep(Math.floor(left) - 1);
      else await yieldLoop();
    }
    state.chunks.push(part);
    state.bytes = bytes;
    state.maxRead = Math.max(state.maxRead, part.length);
  }
  state.done = performance.now();
  assert.ok(req.complete && state.bytes > 0);
  if (req.headers["content-length"] !== undefined)
    assert.equal(state.bytes, Number(req.headers["content-length"]));
  assert.equal(req.headers["content-encoding"], "zstd");
}

async function mockServer(key) {
  let active;
  const server = http.createServer({ highWaterMark: maxPacket, requestTimeout: 0 }, (req, res) => {
    const state = active;
    if (!state || state.started || req.headers["x-trial-key"] !== key ||
        req.method !== "POST" || req.url !== "/responses") return req.destroy();
    state.started = true;
    receive(req, state).then(
      () => res.writeHead(200, { "content-type": "application/json", "connection": "close" }).end("{}"),
      err => { state.error = err; res.destroy(); },
    );
  });
  const port = await listen(server);
  async function post(target, fixture, mbps) {
    assert.ok(!active);
    const { file, length, meta } = fixture;
    const headers = { "x-trial-key": key, "content-type": "application/json", "content-encoding": "zstd",
      "content-length": length, "x-codex-turn-metadata": meta };
    const signal = AbortSignal.timeout(Math.ceil(120_000 + budgetMs(length, mbps) * 2));
    const state = active = { mbps, limit: length, chunks: [], bytes: 0, maxRead: 0 };
    const start = performance.now();
    try {
      const req = http.request({ host, port: target.port, path: target.path, method: "POST",
        headers, agent: false, signal });
      const [[response]] = await Promise.all([
        once(req, "response"), pipeline(createReadStream(file), req),
      ]);
      let reply = "";
      for await (const chunk of response) reply += chunk;
      const end = performance.now();
      assert.equal(response.statusCode, 200);
      assert.equal(reply, "{}");
      const { first, done, chunks, bytes, maxRead } = state;
      const upload = done - first;
      assert.ok(start <= first && done <= end && upload + 1e-6 >= budgetMs(bytes, mbps));
      return { chunks, timing: {
        totalMs: round(end - start), preUploadMs: round(first - start), uploadMs: round(upload),
        postUploadMs: round(end - done), bytes, actualMbps: round(bytes * 8 / (upload * 1000)),
        targetUploadMs: round(budgetMs(bytes, mbps)), maxRead, packets: chunks.length,
      } };
    } catch (error) {
      throw state.error ?? error;
    } finally {
      active = undefined;
    }
  }
  return { server, port, post };
}

// Match compare-direct-http's large history. Stream one immutable rollout
// and one pre-encoded request for the entire run, including repeated rates.
async function makeFixture(dir, smoke) {
  const { encodePngRgba } = await import(source(root, "core/thumbnail.ts"));
  const thread = randomUUID(), turn = randomUUID(), at = new Date().toISOString();
  const codex = join(dir, "codex");
  const day = join(codex, "sessions", ...at.slice(0, 10).split("-"));
  mkdirSync(day, { recursive: true });
  const rollout = join(day, "rollout-" + at.slice(0, 19).replaceAll(":", "-") + "-" + thread + ".jsonl");
  const row = (type, payload) => appendFileSync(rollout, JSON.stringify({ timestamp: at, type, payload }) + "\n");
  function begin(turn_id) {
    row("event_msg", { type: "task_started", turn_id });
    row("turn_context", { turn_id, disabled_plugin_ids: [] });
  }
  const query = { type: "message", role: "user", id: "q49", content: [{ type: "input_text", text: "Check the filename" }] };
  const size = smoke ? 32 : 512;
  const data = Array.from({ length: 16 }, () => encodePngRgba(size, size, randomBytes(size * size * 4)).toString("base64"));
  function* body() {
    row("session_meta", { id: thread, source: "cli", thread_source: "user", timestamp: at });
    yield '{"model":"offline","input":[';
    for (let n = 0; n < 48; n++) {
      const turn_id = randomUUID();
      begin(turn_id);
      const message = { type: "message", role: "user", id: "q" + n, content: [
        { type: "input_text", text: "References " + n },
        ...Array.from({ length: 3 }, (_, i) => ({
          type: "input_image", image_url: "data:image/png;base64," + data[(3 * n + i) % data.length],
        })),
      ] };
      const reply = { type: "message", role: "assistant", id: "a" + n, content: [{ type: "output_text", text: "OK " + n }] };
      row("response_item", message);
      row("response_item", reply);
      row("event_msg", { type: "task_complete", turn_id });
      yield JSON.stringify(message) + "," + JSON.stringify(reply) + ",";
    }
    begin(turn);
    row("response_item", query);
    yield JSON.stringify(query) + "]}";
  }
  const original = createHash("sha256"), wire = createHash("sha256");
  let decoded = 0;
  function* chunks() {
    for (const part of body()) {
      original.update(part);
      decoded += Buffer.byteLength(part);
      yield part;
    }
  }
  const file = join(dir, "upload.zst");
  await pipeline(chunks(), createZstdCompress(), createWriteStream(file));
  for await (const chunk of createReadStream(file)) wire.update(chunk);
  return { codex, query, at, thread, file, decoded, length: statSync(file).size,
    wireHash: wire.digest("hex"), rawHash: original.digest("hex"),
    meta: JSON.stringify({ thread_id: thread, turn_id: turn }) };
}

function checkReplacements(raw, query) {
  const { model, input } = JSON.parse(raw);
  assert.equal(model, "offline");
  assert.deepEqual(input.at(-1), query);
  assert.ok(!input.some(item => item.content?.some(part => part.type === "input_image")));
  const history = input.slice(0, -1).filter(item => item.role !== "developer");
  assert.equal(history.length, 96);
  for (let n = 0; n < 48; n++) {
    const user = history[2 * n], reply = history[2 * n + 1];
    assert.equal(user.id, "q" + n);
    assert.equal(user.role, "user");
    assert.deepEqual(user.content[0], { type: "input_text", text: "References " + n });
    assert.equal(user.content.length, 4);
    for (const part of user.content.slice(1)) {
      assert.equal(part.type, "input_text");
      assert.match(part.text, /^\[(?:图片|Image) IMG-\d{3,} .*?(?:已省略|omitted)/);
    }
    assert.equal(reply.id, "a" + n);
    assert.equal(reply.role, "assistant");
    assert.deepEqual(reply.content, [{ type: "output_text", text: "OK " + n }]);
  }
}

// Verify outside the clock. Stream the large direct body during verification
// to avoid holding an extra decoded ~202 MB in the harness between samples.
async function verify(route, fixture, chunks, bytes) {
  const hash = createHash("sha256");
  for (const part of chunks) hash.update(part);
  const wireSha256 = hash.digest("hex");
  if (route === "direct") {
    assert.equal(bytes, fixture.length);
    assert.equal(wireSha256, fixture.wireHash);
    const decoded = createHash("sha256");
    let decodedAfter = 0;
    await pipeline(Readable.from(chunks), createZstdDecompress(), async stream => {
      for await (const part of stream) {
        decodedAfter += part.length;
        decoded.update(part);
      }
    });
    const decodedSha256 = decoded.digest("hex");
    assert.equal(decodedAfter, fixture.decoded);
    assert.equal(decodedSha256, fixture.rawHash);
    return { wireSha256, decodedSha256, decodedAfter, deliveredImages: 144 };
  }
  const raw = zstdDecompressSync(Buffer.concat(chunks, bytes));
  checkReplacements(raw, fixture.query);
  const decodedSha256 = digest(raw);
  fixture.camHash ??= decodedSha256;
  assert.equal(decodedSha256, fixture.camHash, "CAM decoded body changed between requests");
  return { wireSha256, decodedSha256, decodedAfter: raw.length, deliveredImages: 0 };
}

async function run() {
  const args = process.argv.slice(2);
  const smoke = args.includes("--smoke");
  const chosen = args.find(arg => arg.startsWith("--rates="));
  const rates = chosen ? chosen.slice(8).split(",").map(Number) : smoke ? [10] : [10, 20, 50, 100, 200, 500, 1000];
  if (args.length !== Number(smoke) + Number(Boolean(chosen)) ||
      !rates.every(rate => Number.isFinite(rate) && rate >= 1 && rate <= 10000))
    throw Error("Usage: node scripts/compare-uplink-http.mjs [--smoke] [--rates=10,20,100,100]");
  const scratch = join(root, "local/uplink");
  mkdirSync(scratch, { recursive: true });
  using temp = mkdtempDisposableSync(join(scratch, "http-"));
  const fixture = await makeFixture(temp.path, smoke);
  const { writeSelection } = await import(source(root, "core/selection.ts"));
  const key = randomUUID(), run = randomUUID(), trials = new Map();
  const mock = await mockServer(key);
  try {
    for (const [index, mbps] of rates.entries()) {
      const trial = (trials.get(mbps) ?? 0) + 1;
      trials.set(mbps, trial);
      const directFirst = index % 2 === 0;
      const sample = async (target, route, phase) => {
        const { timing, chunks } = await mock.post(target, fixture, mbps);
        const checked = await verify(route, fixture, chunks, timing.bytes);
        const row = {
          scenario: "http-full", run, smoke, node: process.version, route, phase, mbps, trial,
          path: "forced-http/1.1-zstd", directFirst, directSharedAcrossPhases: true,
          historyImages: 144, currentImages: 0, decodedBefore: fixture.decoded, encodedBefore: fixture.length,
          inputSha256: fixture.rawHash, startupMs: phase === "cold" ? round(target.startupMs) : undefined,
          ...timing, ...checked,
        };
        await new Promise((resolve, reject) => process.stdout.write(JSON.stringify(row) + "\n",
          err => err ? reject(err) : resolve()));
      };
      const direct = () => sample({ port: mock.port, path: "/responses" }, "direct", "shared");
      if (directFirst) await direct();
      const home = join(temp.path, "cam-" + index), children = [];
      writeSelection({ threadId: fixture.thread, unchecked: {}, auto: true, autoSince: fixture.at },
        join(home, "data/selection"));
      try {
        const cam = await launch(root, home, mock.port, key, children, fixture.codex);
        await sample(cam, "cam", "cold");
        await sample(cam, "cam", "warm");
      } finally {
        for (const stop of children) await stop();
      }
      if (!directFirst) await direct();
    }
  } finally {
    mock.server.close();
    mock.server.closeAllConnections();
  }
}

if (process.argv[2] === "--proxy" && process.send) await isolatedProxy();
else await run();
