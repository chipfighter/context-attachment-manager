// Synthetic HTTP/1.1 loopback only. This measures pre-encoded POST -> end
// of a fixed mock reply, not an AI client, model, cache, quota or internet.
// Run with Node 24+ and a trusted baseline containing plugin/src.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, copyFileSync, createReadStream, createWriteStream, mkdirSync, mkdtempDisposableSync, statSync } from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { createZstdCompress, zstdCompressSync, zstdDecompressSync } from "node:zlib";

const host = "127.0.0.1";
const root = resolve(import.meta.dirname, "..");
const source = (base, file) => pathToFileURL(join(base, "plugin/src", file));
const round = n => +n.toFixed(3);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const [baseline, option, ...extra] = process.argv.slice(2);

// Restrict both CAM listeners, including the legacy listener. The proxy's
// initial self-probe is the only non-mock TCP destination allowed at boot.
// No OS proxy discovery (reg/scutil), updates, plugin service or supervision.
async function isolatedProxy() {
  process.once("disconnect", () => process.exit(0));
  const { MOCK_PORT, MOCK_KEY, MOCK_ROUTE, MOCK_SRC, CAM_ENGINE_PORT } = process.env;
  const port = Number(CAM_ENGINE_PORT);
  let starting = true, bound = false;
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (options, ...rest) {
    const dest = Array.isArray(options) ? options[0] : options;
    assert.equal(dest.host, host);
    assert.ok(Number(dest.port) === Number(MOCK_PORT) || (starting && Number(dest.port) === port));
    return connect.call(this, options, ...rest);
  };
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, req, reply) {
    if (event === "listening" && this.address().address === host && this.address().port === port + 1) bound = true;
    if (event === "upgrade" || event === "connect") return reply.destroy();
    if (event === "request" && (req.headers["x-trial-key"] !== MOCK_KEY ||
        req.method !== "POST" || req.url !== MOCK_ROUTE)) return req.destroy();
    return emit.apply(this, arguments);
  };
  childProcess.execFile = (...args) => queueMicrotask(() => args.at(-1)(new Error("offline")));
  syncBuiltinESMExports();
  const { routeOf } = await import(source(MOCK_SRC, "proxy-routing.ts"));
  const route = routeOf(MOCK_ROUTE, {});
  assert.equal(route?.host, host);
  assert.equal(route?.protocol, "http:");
  assert.equal(route?.port, Number(MOCK_PORT));
  assert.equal(route?.url, "/responses");
  assert.equal(route?.platform, "codex");
  const { runProxy } = await import(source(MOCK_SRC, "proxy.ts"));
  await runProxy();
  starting = false;
  assert.ok(bound && !process.exitCode, "our proxy must own the provider port");
  process.send("ready");
}

async function listen(server, port = 0) {
  server.listen(port, host);
  await once(server, "listening");
  return server.address().port;
}

async function freePair() {
  for (let i = 0; i < 10; i++) {
    const first = net.createServer(), second = net.createServer();
    try {
      // A successful port-zero allocation need not allow an explicit
      // rebind on Windows. Probe both members using the actual bind mode.
      const port = await listen(first,process.platform==="win32" ? randomInt(25000,46000) : 0);
      if (port === 65535 || (port >= 17890 && port <= 17892)) continue;
      await listen(second, port + 1);
      return port;
    } catch (e) {
      // On Windows, port+1 can belong to an excluded range even though
      // the OS handed out the first port. Choose another ephemeral pair.
      if (e.code !== "EADDRINUSE" && !(process.platform === "win32" && e.code === "EACCES")) throw e;
    } finally {
      first.close();
      second.close();
    }
  }
  throw Error("no free loopback port pair");
}

async function launch(base, home, mock, key, children, retry=0) {
  const port = await freePair();
  const data = join(home, "data");
  const { registerRoute } = await import(source(base, "core/routes.ts"));
  const route = registerRoute({ platform: "codex", baseUrl: `http://${host}:${mock}` }, data);
  const path = `/__cam/routes/${route.id}/responses`;
  const env = {
    SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TMP: home, TEMP: home, TMPDIR: home, CODEX_HOME: join(home, "codex"), CAM_DATA_DIR: data,
    CLAUDE_CONFIG_DIR: join(home, "claude"), GEMINI_HOME: join(home, "gemini"),
    NO_PROXY: "*", CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1", CAM_ENGINE_PORT: String(port),
    MOCK_SRC: base, MOCK_KEY: key, MOCK_PORT: String(mock), MOCK_ROUTE: path,
  };
  const start = performance.now();
  const child = childProcess.fork(import.meta.filename, ["--proxy", "--port", String(port), "--stay"], {
    env, cwd: home, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const closed = once(child, "close");
  children.push(async () => { child.kill(); await closed; });
  const ready = once(child, "message", { signal: AbortSignal.timeout(15_000) });
  const [msg] = await Promise.race([ready, closed]);
  if (retry < 3 && msg?.host === host && [port,port+1].includes(msg.port) &&
      ["EADDRINUSE","EACCES"].includes(msg.code)) {
    await children.pop()();
    return launch(base,home,mock,key,children,retry+1);
  }
  assert.equal(msg, "ready", "isolated loopback proxy failed to start");
  return { port: port + 1, path, startupMs: performance.now() - start };
}

// A single in-flight request. Accumulate chunks at the mock, but concatenate,
// decompress, hash and check their contents only after the client timer stops.
async function mockServer(key) {
  let captured;
  const server = http.createServer((req, res) => {
    if (req.headers["x-trial-key"] !== key || req.url !== "/responses" ||
        req.method !== "POST" || captured) return res.writeHead(403).end();
    captured = { chunks: [], encoding: req.headers["content-encoding"] };
    const { chunks } = captured;
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => res.writeHead(200, { "content-type": "application/json" }).end("{}"));
  });
  const port = await listen(server);
  async function post(target, meta, wire) {
    const headers = { "x-trial-key": key, "content-type": "application/json", "content-encoding": "zstd",
      "content-length": wire.length, "x-codex-turn-metadata": meta };
    captured = undefined;
    const start = performance.now();
    const response = await new Promise((ok, fail) => {
      const req = http.request({ host, port: target.port, path: target.path, method: "POST", headers,
        agent: false, signal: AbortSignal.timeout(60_000) }, ok);
      req.on("error", fail);
      if (wire.file) pipeline(createReadStream(wire.file),req).catch(fail);
      else req.end(wire);
    });
    let answer = "";
    for await (const part of response) answer += part;
    const ms = performance.now() - start;
    assert.equal(response.statusCode, 200, answer);
    assert.equal(answer, "{}");
    assert.equal(captured?.encoding, "zstd");
    return { ms, received: Buffer.concat(captured.chunks) };
  }
  return { server, port, post };
}

// One advancing synthetic rollout per run. Both proxies see exactly the same
// selection, turn ids, history, attachment bytes and replacement histories.
async function* cases(homes, small) {
  const { encodePngRgba } = await import(source(root, "core/thumbnail.ts"));
  const { writeSelection } = await import(source(root, "core/selection.ts"));
  const thread = randomUUID(), at = new Date().toISOString();
  const files = homes.map(home => {
    const dir = join(home, "codex/sessions", ...at.slice(0,10).split("-"));
    mkdirSync(dir, { recursive: true });
    writeSelection({ threadId: thread, unchecked: {}, auto: true, autoSince: at }, join(home, "data/selection"));
    return join(dir, "rollout-" + at.slice(0,19).replaceAll(":", "-") + "-" + thread + ".jsonl");
  });
  let opening = [];
  function record(type, payload) {
    const line = JSON.stringify({ timestamp: at, type, payload }) + "\n";
    if (opening) opening.push(line);
    else for (const file of files) appendFileSync(file, line);
  }
  record("session_meta", { id: thread, source: "cli", thread_source: "user", timestamp: at });
  let input = [], n = 0, marker, turn;
  function image(width) {
    const size = small ? 32 : width;
    const png = encodePngRgba(size, size, randomBytes(size * size * 4));
    return { type: "input_image", image_url: "data:image/png;base64," + png.toString("base64") };
  }
  function begin(photo) {
    turn = randomUUID();
    record("event_msg", { type: "task_started", turn_id: turn });
    record("turn_context", { turn_id: turn, disabled_plugin_ids: [] });
    const query = { type: "message", role: "user", id: "q" + (++n),
      content: [{ type: "input_text", text: "Step " + n }, ...(photo ? [photo] : [])] };
    input.push(query);
    record("response_item", query);
    return query;
  }
  function finish() {
    const item = { type: "message", role: "assistant", id: "a" + n, content: [{ type: "output_text", text: "OK" }] };
    input.push(item);
    record("response_item", item);
    record("event_msg", { type: "task_complete", turn_id: turn });
  }
  function* step(name, photo) {
    const query = begin(photo);
    const meta = JSON.stringify({ thread_id: thread, turn_id: turn });
    const body = Buffer.from(JSON.stringify({ model: "offline", input }));
    const historyImages = input.slice(0,-1).filter(m => m.content?.some(p => p.type === "input_image")).length;
    const lines = opening?.splice(0).join("");
    const sample = { name, meta, query, marker, historyImages, n, body, wire: zstdCompressSync(body),
      advance(i) { if (lines && i) appendFileSync(files[i-1],lines); } };
    yield sample;
    if (name === "small-image") {
      opening = undefined;
      yield {...sample,name:"small-image-repeat",advance(){}};
    }
    finish();
  }
  yield* step("first-text");
  yield* step("short-text");
  const early = image(160);
  yield* step("small-image", early);
  for (let i = 0; i < 32; i++) { begin(image(384)); finish(); }
  yield* step("history-text");
  yield* step("history-text-followup");
  yield* step("mixed", image(768));
  for (let c = 1; c <= 2; c++) {
    marker = { type: "compaction", id: "summary-" + c, encrypted_content: "synthetic-" + c };
    input = [marker];
    record("compacted", { replacement_history: input });
    for (let i = 0; i < 6; i++) { begin(image(384)); finish(); }
    if (c === 1) yield* step("after-one-compaction");
  }
  yield* step("after-two-compactions", early);
  yield* step("after-two-text");
}

function checkOutput(raw, { query, marker }) {
  const { input } = JSON.parse(raw);
  if (marker) assert.deepEqual(input[0], marker);
  for (const item of input.slice(0,-1))
    assert.ok(!item.content?.some(p => p.type === "input_image"), "unexpected retained history image");
  const last = input.at(-1);
  assert.equal(last.id, query.id);
  assert.equal(last.role, query.role);
  assert.deepEqual(last.content[0], query.content[0]);
  const images = parts => parts.filter(p => p.type === "input_image").map(p => digest(p.image_url));
  assert.deepEqual(images(last.content), images(query.content));
}

const names = ["direct", "baseline", "candidate"];
const orders = ["012", "120", "201", "210", "102", "021"];
const emit = obj => console.log(JSON.stringify(obj));

// A separate stress case. Stream the fixture instead of allocating a
// complete decoded history in the driver. The same 144 image positions
// reach all three paths on each POST. A direct receiver must see the
// original compressed bytes, even on the later repeated uploads.
async function largeTrial(dir,mock,key) {
  const {encodePngRgba} = await import(source(root,"core/thumbnail.ts"));
  const {writeSelection} = await import(source(root,"core/selection.ts"));
  const homes = [join(dir,"baseline"),join(dir,"candidate")];
  const thread=randomUUID(), turn=randomUUID(), at=new Date().toISOString();
  const files=homes.map(home=>{
    const day=join(home,"codex/sessions",...at.slice(0,10).split("-"));
    mkdirSync(day,{recursive:true});
    writeSelection({threadId:thread,unchecked:{},auto:true,autoSince:at},join(home,"data/selection"));
    return join(day,"rollout-"+at.slice(0,19).replaceAll(":","-")+"-"+thread+".jsonl");
  });
  const row=(type,payload)=>appendFileSync(files[0],JSON.stringify({timestamp:at,type,payload})+"\n");
  const begin=turn_id=>{
    row("event_msg",{type:"task_started",turn_id});
    row("turn_context",{turn_id,disabled_plugin_ids:[]});
  };
  const query={type:"message",role:"user",id:"q49",content:[{type:"input_text",text:"Check the filename"}]};
  const data=Array.from({length:16},()=>encodePngRgba(512,512,randomBytes(512*512*4)).toString("base64"));
  const file=join(dir,"upload.zst");
  let decoded=0;
  function* body(){
    row("session_meta",{id:thread,source:"cli",thread_source:"user",timestamp:at});
    yield '{"model":"offline","input":[';
    for (let n=0;n<48;n++) {
      const turn_id=randomUUID();
      begin(turn_id);
      const message={type:"message",role:"user",id:"q"+n,content:[
        {type:"input_text",text:"References "+n}, ...Array.from({length:3},(_,i)=>({
          type:"input_image",image_url:"data:image/png;base64,"+data[(3*n+i)%data.length],
        }))]};
      const reply={type:"message",role:"assistant",id:"a"+n,content:[{type:"output_text",text:"OK "+n}]};
      row("response_item",message);
      row("response_item",reply);
      row("event_msg",{type:"task_complete",turn_id});
      yield JSON.stringify(message)+","+JSON.stringify(reply)+",";
    }
    begin(turn);
    row("response_item",query);
    yield JSON.stringify(query)+"]}";
  }
  function* chunks(){for(const part of body()){decoded+=Buffer.byteLength(part);yield part;}}
  await pipeline(chunks(),createZstdCompress(),createWriteStream(file));
  data.length=0;
  copyFileSync(files[0],files[1]);
  const wire={file,length:statSync(file).size}, hash=createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  const original=hash.digest("hex"), meta=JSON.stringify({thread_id:thread,turn_id:turn});
  const children=[], targets=[{port:mock.port,path:"/responses"}];
  let expected;
  try {
    targets.push(await launch(resolve(baseline),homes[0],mock.port,key,children));
    targets.push(await launch(root,homes[1],mock.port,key,children));
    for (const [n,order] of ["012","120","201"].entries()) {
      const row={name:"large-history",iteration:n+1,order,decoded,wire:wire.length,postMs:{},receivedBytes:{}};
      for (const i of [...order].map(Number)) {
        const {ms,received}=await mock.post(targets[i],meta,wire);
        row.postMs[names[i]]=round(ms);
        row.receivedBytes[names[i]]=received.length;
        if (!i) assert.equal(digest(received),original);
        else {
          const raw=zstdDecompressSync(received);
          checkOutput(raw,{query});
          expected ??= digest(raw);
          assert.equal(digest(raw),expected);
        }
      }
      emit(row);
    }
  } finally {
    await Promise.all(children.map(stop=>stop()));
  }
}

async function trial(dir, mock, key, order, small) {
  const homes = [null, join(dir, "baseline"), join(dir, "candidate")];
  const targets = [{ port: mock.port, path: "/responses" }];
  const children = [];
  const rows = [];
  try {
    const group = [];
    for await (const sample of cases(homes.slice(1), small)) {
      const { name, n, body, wire, historyImages } = sample;
      const row = { name, turn: n, historyImages, currentImage: sample.query.content.length > 1,
        decodedBefore: body.length, encodedBefore: wire.length, order, postMs: {} };
      group.push({sample,row});
      // Keep the cold burst contiguous per arm. A slow baseline worker
      // must not give the other implementation a free warm-up interval.
      if (n<3) continue;
      for (const i of [...order].map(Number)) {
        targets[i] ??= await launch(i === 1 ? resolve(baseline) : root, homes[i], mock.port, key, children);
        for (const point of group) {
          const {sample:s,row:r} = point;
          s.advance(i);
          const { ms, received } = await mock.post(targets[i], s.meta, s.wire);
          r.postMs[names[i]] = round(ms);
          if (!i) {
            assert.ok(received.equals(s.wire));
            assert.ok(zstdDecompressSync(received).equals(s.body));
          } else {
            const raw = zstdDecompressSync(received);
            checkOutput(raw, s);
            const hash = digest(raw);
            point.expected ??= hash;
            assert.equal(hash, point.expected, s.name + ": decoded baseline and candidate differ");
            r.decodedAfter = raw.length;
            r[names[i] + "EncodedAfter"] = received.length;
          }
        }
      }
      if (group.length === 3) {
        group[0].row.startupMs = { baseline: round(targets[1].startupMs), candidate: round(targets[2].startupMs) };
      }
      if (name === "history-text") {
        // Size reference only. No history state, server continuation or WS.
        const suffix = zstdCompressSync(Buffer.from(JSON.stringify({ model: "offline", input: [sample.query] })));
        const { ms, received } = await mock.post(targets[0], sample.meta, suffix);
        assert.ok(received.equals(suffix));
        row.queryOnlyReference = { encodedBytes: suffix.length, postMs: round(ms) };
      }
      for(const point of group.splice(0)) {
        rows.push(point.row);
        emit(point.row);
      }
    }
  } finally {
    await Promise.all(children.map(stop => stop()));
  }
  return rows;
}

function summarize(rows) {
  const median = values => {
    const v = values.toSorted((a,b) => a-b);
    return round((v[Math.floor((v.length-1)/2)] + v[Math.floor(v.length/2)]) / 2);
  };
  for (const [name, group] of Object.entries(Object.groupBy(rows, r => r.name))) {
    const med = fn => median(group.map(fn));
    const result = { summary: name, repeats: group.length,
      encodedBytes: { direct: med(r=>r.encodedBefore), baseline: med(r=>r.baselineEncodedAfter), candidate: med(r=>r.candidateEncodedAfter) },
      medianPostMs: Object.fromEntries(names.map(k => [k, med(r => r.postMs[k])])),
      pairedCandidateMinusDirectMs: med(r => r.postMs.candidate - r.postMs.direct),
      pairedCandidateMinusBaselineMs: med(r => r.postMs.candidate - r.postMs.baseline) };
    if (group[0].startupMs) result.medianStartupMs = {
      baseline: med(r => r.startupMs.baseline), candidate: med(r => r.startupMs.candidate) };
    if (group[0].queryOnlyReference) result.medianQueryOnlyReferenceMs = med(r => r.queryOnlyReference.postMs);
    emit(result);
  }
}

async function run() {
  const small = option === "--smoke";
  if (!baseline || (option && !small && option!=="--large") || extra.length)
    throw Error("Usage: node scripts/compare-direct-http.mjs <trusted-baseline-directory> [--smoke|--large]");
  const scratch = join(root, "local/direct-trial");
  mkdirSync(scratch, { recursive: true });
  const key = randomUUID(), mock = await mockServer(key);
  const rows = [];
  try {
    emit({ node: process.version, names, small, scope: "HTTP/1.1 fresh TCP per pre-encoded zstd POST through fixed local reply. No host, WS, provider or model. Query-only reference has no history." });
    if (option==="--large") {
      using temp=mkdtempDisposableSync(join(scratch,"large-"));
      await largeTrial(temp.path,mock,key);
      return;
    }
    for (const order of small ? orders.slice(0,1) : orders) {
      const temp = mkdtempDisposableSync(join(scratch, "cam-"));
      try { rows.push(...await trial(temp.path, mock, key, order, small)); }
      finally { temp.remove(); }
    }
    if (!small) summarize(rows);
    emit({ checked: rows.length, directOriginal: true, decodedCamBodiesEqual: true, currentPreserved: true });
  } finally {
    mock.server.close();
    mock.server.closeAllConnections();
  }
}

if (baseline === "--proxy" && process.send) await isolatedProxy();
else await run();
