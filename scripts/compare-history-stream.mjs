// Compare pre-encoded full HTTP POSTs against the same evolving synthetic
// transcript. No model, credentials, real sessions or non-loopback sockets.
// node scripts/compare-history-stream.mjs turns positions edge steps [currentImages [toolEdge]] [--fork]
// Optional CAM_TRIAL_BASE names a trusted local checkout for isolated A/B work.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, createReadStream, createWriteStream, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants, createZstdCompress, createZstdDecompress, zstdDecompressSync } from "node:zlib";
import { host, isolatedProxy, launch, listen, source } from "./loopback-http.mjs";
import { budgetMs, receive } from "./uplink-receiver.mjs";

const root = resolve(import.meta.dirname, "..");
const base = resolve(process.env.CAM_TRIAL_BASE || root);
const forked = process.argv.includes("--fork");
const schedule = process.argv.find(arg=>arg.startsWith("--rates="))?.slice(8).split(",").map(Number);
const hash = () => createHash("sha256");
const text = text => ({ type: "input_text", text });
const emit = row => console.log(JSON.stringify(row));
const round = n => +n.toFixed(3);

async function prepare(dir, turns, positions, edge, currentImages, toolEdge) {
  const { encodePngRgba } = await import(source(root, "core/thumbnail.ts"));
  const thread = randomUUID(), turn = randomUUID(), at = new Date().toISOString();
  const codex = join(dir, "codex"), folder = join(codex, "sessions", ...at.slice(0, 10).split("-"));
  mkdirSync(folder, { recursive: true });
  const parent = forked ? randomUUID() : undefined;
  const page = id => join(folder, "rollout-" + at.slice(0, 19).replaceAll(":", "-") + "-" + id + ".jsonl");
  let file = page(parent ?? thread), ordinal = 0;
  const row = (type, payload) => {
    appendFileSync(file, JSON.stringify({ timestamp: at, type, payload }) + "\n");
    ordinal++;
  };
  function begin(turn_id) {
    row("event_msg", { type: "task_started", turn_id });
    row("turn_context", { turn_id, disabled_plugin_ids: [] });
  }
  const png = side => ({ type: "input_image", image_url: "data:image/png;base64," +
    encodePngRgba(side, side, randomBytes(side * side * 4)).toString("base64") });
  const media = Array.from({ length: Math.min(16, positions) }, () => png(edge));
  const current = toolEdge ? [] : Array.from({ length: currentImages }, () => png(128));
  const query = { type: "message", role: "user", id: "last", content: [text("Check the filename"), ...current] };
  const enc = createZstdCompress({ chunkSize: 256 * 1024 });
  const prefix = join(dir, "prefix.zst"), dest = createWriteStream(prefix);
  const raw = hash();
  let decoded = 0;
  const written = pipeline(enc, dest);
  async function feed(value) {
    raw.update(value);
    decoded += Buffer.byteLength(value);
    if (!enc.write(value)) await once(enc, "drain");
  }
  row("session_meta", { id: parent ?? thread, source: "cli", thread_source: "user", timestamp: at });
  await feed('{"model":"offline","input":[');
  let seen = 0;
  for (let i = 1; i <= turns; i++) {
    if (parent && i === 1 + Math.floor(turns/2)) {
      const history_base = {thread_id:parent, end_byte_offset:statSync(file).size, end_ordinal_exclusive:ordinal};
      row("response_item", {type:"message",role:"user",content:[text("outside-cut")]});
      file=page(thread);
      row("session_meta",{id:thread,source:"cli",thread_source:"user",forked_from_id:parent,
        history_base,forked_from_ordinal_exclusive:history_base.end_ordinal_exclusive,timestamp:at});
    }
    const turn_id = randomUUID();
    begin(turn_id);
    const content = [text("Reference " + i)];
    while (seen < Math.floor(positions * i / turns)) content.push(media[seen++ % media.length]);
    const ask = { type: "message", id: "q" + i, role: "user", content };
    const reply = { type: "message", id: "a" + i, role: "assistant", content: [{ type: "output_text", text: "OK " + i }] };
    for (const item of [ask, reply]) {
      row("response_item", item);
      await feed(JSON.stringify(item) + ",");
    }
    row("event_msg", { type: "task_complete", turn_id });
  }
  begin(turn);
  row("response_item", query);
  await feed(JSON.stringify(query));
  // Parallel tool results put every original in its own rollout record.
  // Keep just the expected ordered digests, not a second full media copy.
  const originals = [];
  if (toolEdge) {
    for (let i=0;i<currentImages*2;i++) {
      const call_id = "render" + (i % currentImages);
      const item = i<currentImages ? {type:"function_call",call_id,name:"inspect",arguments:"{}"} :
        {type:"function_call_output",call_id,output:[text("asset "+i),png(toolEdge)]};
      if (item.output) originals.push(hash().update(item.output[1].image_url).digest("hex"));
      row("response_item", item);
      await feed(","+JSON.stringify(item));
    }
  }
  // Flush complete non-final blocks once. Each changing tail is a final
  // raw block in that SAME zstd frame, never a concatenated second frame.
  await new Promise((done, fail) => enc.flush(constants.ZSTD_e_flush, e => e ? fail(e) : done()));
  enc.end();
  await written;
  // A flush can finish before the final write drains. Use the completed
  // file, removing only the confirmed empty last block (no checksum).
  const bytes = statSync(prefix).size - 3;
  assert.ok(bytes > 0);
  const final = [];
  for await (const chunk of createReadStream(prefix,{start:bytes})) final.push(chunk);
  assert.deepEqual(Buffer.concat(final), Buffer.from([1,0,0]));
  const prefixHash=hash();
  for await (const chunk of createReadStream(prefix,{end:bytes-1})) prefixHash.update(chunk);
  const extra = [];
  function next(step) {
    if (step) {
      const call_id = "tool" + step;
      const call = { type: "function_call", call_id, name: "check", arguments: JSON.stringify({ step }) };
      const answer = { type: "function_call_output", call_id, output: "result-" + step + "-" + "a".repeat(7240) };
      for (const item of [call, answer]) { row("response_item", item); extra.push(item); }
    }
    const tail = Buffer.from(extra.map(item => "," + JSON.stringify(item)).join("") + "]}");
    const parts = [];
    for (let i = 0; i < tail.length; i += 128 * 1024) {
      const slice = tail.subarray(i, i + 128 * 1024);
      const h = Buffer.alloc(3);
      h.writeUIntLE(slice.length * 8 + Number(i + slice.length === tail.length), 0, 3);
      parts.push(h, slice);
    }
    const ending = Buffer.concat(parts);
    const send = () => Readable.from((async function* () {
      yield* createReadStream(prefix, { end: bytes - 1, highWaterMark: 128 * 1024 });
      yield ending;
    })());
    return { send, query, extra, originals, decoded: decoded + tail.length, length: bytes + ending.length,
      digest: prefixHash.copy().update(ending).digest("hex"), rawDigest: raw.copy().update(tail).digest("hex") };
  }
  return { thread, codex, at, next, meta: JSON.stringify({ thread_id: thread, turn_id: turn, forked_from_thread_id:parent }) };
}

async function compare(args) {
  const [turns, positions, edge, steps, current = 0, toolEdge = 0] = args.map(Number);
  assert.ok([turns, positions, edge, steps, current, toolEdge].every(Number.isSafeInteger));
  if (schedule) assert.ok(schedule.length===steps && schedule.every(n=>Number.isFinite(n) && n>=10 && n<=5000));
  assert.ok(toolEdge >= 0 && toolEdge <= 768 && current * toolEdge ** 2 < 18e6);
  assert.ok((turns > 0 || (turns === 0 && positions === 0 && !forked)) && turns <= 150 &&
    positions >= turns && positions <= 500 && current >= 0 && current <= 64);
  assert.ok(edge >= 32 && edge <= 896 && steps > 0 && steps <= 64 && positions * edge ** 2 < 95e6);
  const scratch = join(root, "local", "history-trial");
  mkdirSync(scratch, { recursive: true });
  using temp = mkdtempDisposableSync(join(scratch, "post-"));
  const f = await prepare(temp.path, turns, positions, edge, current, toolEdge);
  const outputLimit = (toolEdge ? 96 : 16) * 1024 ** 2;
  const key = randomUUID(), children = [], home = join(temp.path, "worker");
  const { writeSelection } = await import(source(base, "core/selection.ts"));
  writeSelection({ threadId: f.thread, auto: true, unchecked: {}, autoSince: f.at }, join(home, "data/selection"));
  let active;
  const mock = http.createServer((req, res) => {
    const state = active;
    if (!state || state.started || req.method !== "POST" || req.url !== "/responses" ||
        req.headers["x-trial-key"] !== key || req.headers["content-encoding"] !== "zstd") return req.destroy();
    state.started = true;
    if (schedule) {
      receive(req,state,chunk=>{
        state.check.update(chunk);
        if (state.cam && state.bytes+chunk.length < outputLimit) state.data.push(chunk);
      }).then(()=>res.writeHead(200,{connection:"close"}).end("{}"),err=>res.destroy(err));
      return;
    }
    req.on("data", chunk => {
      state.bytes += chunk.length;
      state.check.update(chunk);
      if (state.cam && state.bytes < outputLimit) state.data.push(chunk);
    });
    req.on("end", () => {
      state.done = performance.now();
      res.writeHead(200, { connection: "close" }).end("{}");
    });
  });
  try {
    const port = await listen(mock);
    const proxy = await launch(base, home, port, key, children, f.codex);
    const measurements = [];
    for (let step = 0; step < steps; step++) {
      const appended = performance.now();
      const body = f.next(step);
      const appendMs = round(performance.now() - appended);
      if (!step || step === steps - 1) {
        const check = hash();
        await pipeline(body.send(), createZstdDecompress(), async s => { for await (const chunk of s) check.update(chunk); });
        assert.equal(check.digest("hex"), body.rawDigest);
      }
      for (const cam of step % 2 ? [true, false] : [false, true]) {
        const state = active = { bytes: 0, cam, check: hash(), data: [],
          mbps:schedule?.[step], maxRead:0, limit:body.length };
        const { port: dest, path } = cam ? proxy : { port, path: "/responses" };
        const started = performance.now();
        const req = http.request({ host, port: dest, path, method: "POST", agent: false,
          signal: AbortSignal.timeout(120_000+(schedule?Math.ceil(budgetMs(body.length,state.mbps)*2):0)), headers: { "content-type": "application/json",
            "content-length": body.length, "content-encoding": "zstd", "x-codex-turn-metadata": f.meta, "x-trial-key": key } });
        const [[res]] = await Promise.all([once(req, "response"), pipeline(body.send(), req)])
          .catch(error => { throw new Error("Step " + step + " on " + (cam ? "CAM" : "direct") + " failed", { cause:error }); });
        let reply = "";
        for await (const chunk of res) reply += chunk;
        const ended = performance.now();
        active = undefined;
        assert.equal(res.statusCode, 200, "HTTP " + res.statusCode);
        assert.ok(state.done <= ended && reply === "{}");
        if (schedule) assert.ok(state.first>=started && state.done-state.first+1e-6>=budgetMs(state.bytes,state.mbps));
        if (!cam) {
          assert.equal(state.bytes, body.length);
          assert.equal(state.check.digest("hex"), body.digest);
        } else {
          assert.ok(state.bytes < outputLimit);
          const { input } = JSON.parse(zstdDecompressSync(Buffer.concat(state.data)));
          const history = input.filter(i => i.role !== "developer");
          assert.equal(history.length, turns * 2 + 1 + body.extra.length + body.originals.length * 2);
          for (let i = 1; i <= turns; i++) {
            const u = history[2 * i - 2], a = history[2 * i - 1];
            assert.equal(u.id, "q" + i);
            assert.deepEqual(u.content[0], text("Reference " + i));
            assert.equal(a.id, "a" + i);
            assert.deepEqual(a.content, [{ type: "output_text", text: "OK " + i }]);
            const start = Math.floor(positions * (i - 1) / turns);
            assert.equal(u.content.length - 1, Math.floor(positions * i / turns) - start);
            for (const [j, p] of u.content.slice(1).entries()) {
              assert.equal(p.type, "input_text");
              assert.ok(p.text.includes("IMG-" + String(start + j + 1).padStart(3, "0")));
            }
          }
          assert.deepEqual(history[2 * turns].content.filter(p => p.type === "input_image"), body.query.content.slice(1));
          assert.ok(history[2 * turns].content.some(p => p.text === "Check the filename"));
          const start = turns * 2 + 1;
          for (const [i,digest] of body.originals.entries()) {
            const result = history[start + current + i];
            assert.equal(history[start+i].call_id,"render"+i);
            assert.equal(result.call_id,"render"+i);
            assert.ok(result.output.some(p=>p.text==="asset "+(i+current)));
            const images = result.output.filter(p=>p.type==="input_image");
            assert.equal(images.length,1);
            assert.equal(hash().update(images[0].image_url).digest("hex"),digest);
          }
          assert.deepEqual(history.slice(start + body.originals.length * 2), body.extra);
          assert.equal(input.flatMap(i => i.content ?? i.output ?? []).filter(p => p.type === "input_image").length, current);
        }
        measurements.push({ transport: "forced-http-zstd", forked, turns, positions, edge, current, toolEdge, step, cam, decoded: body.decoded, appendMs,
          ...(schedule && {mbps:state.mbps, uploadMs:round(state.done-state.first),
            actualMbps:round(state.bytes*8/((state.done-state.first)*1000)), maxRead:state.maxRead}),
          sent: body.length, received: state.bytes, images: cam ? current : current + positions, verified: true,
          totalMs: round(ended - started), receiptMs: round(state.done - started) });
      }
    }
    // Read diagnostics once, outside the timed exchanges. A failed run
    // must not leave a partial series that looks complete.
    const dir = join(home, "data/proxy");
    const logs = readdirSync(dir).filter(n=>n.endsWith(".jsonl")).flatMap(n =>
      readFileSync(join(dir, n), "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)));
    for (const row of measurements) {
      const entry = row.cam && logs.find(r => r.requestBytes === row.sent && r.preparation);
      emit({ ...row, diagnostic: entry ? { ...entry.preparation, rewriteMs: entry.rewriteMs, proxyMs: entry.ms } : undefined });
    }
  } finally {
    mock.close();
    mock.closeAllConnections();
    for (const stop of children) await stop();
  }
}

if (process.argv[2] === "--proxy" && process.send) await isolatedProxy();
else await compare(process.argv.slice(2).filter(arg=>arg!=="--fork" && !arg.startsWith("--rates=")));
