// Synthetic, local only. Restart the real proxy between zstd full requests
// and alternate HTTP with actual WsTurn rewrites over the same rollout.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempDisposableSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { engineHealth } from "../../plugin/src/engine.ts";
import { capacityFixture } from "./eval-v20-capacity.ts";
import { checkTools, wsPair } from "./eval-v20-wire-long.ts";
import { engineTestPort } from "./proxy-test-ports.ts";

const MiB = 1024 ** 2;
async function exercise(side: number, target: number, enforce = false) {
  using root = mkdtempDisposableSync(join(tmpdir(), "cam-replay-http-"));
  const { input, append, ctx } = capacityFixture(root.path, side);
  for (let i = 0; i < 10; i++) append();
  const raw = Buffer.from(JSON.stringify({ model: "synthetic", input }));
  const data = zlib.zstdCompressSync(raw);
  const requests: { decoded: number; encoded: number; originals: number; status: number }[] = [];
  let status = 200;
  const upstream = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk));
    request.on("end", () => {
      const wire = Buffer.concat(chunks);
      const decoded = zlib.zstdDecompressSync(wire);
      const originals = checkTools(input, JSON.parse(decoded.toString()).input, true);
      const reply=enforce && decoded.length>target*MiB ? 413 : status;
      requests.push({ decoded: decoded.length, encoded: wire.length, originals, status:reply });
      response.writeHead(reply).end("{}");
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  assert(address && typeof address !== "string");
  const port = await engineTestPort("perf");
  async function send(limit: number, reply = 200, clientRetries = 0) {
    status = reply;
    const child = spawn(process.execPath, [fileURLToPath(new URL("./proxy-http-fixture.ts", import.meta.url))], {
      windowsHide: true, env: { ...process.env, NO_PROXY: "*", no_proxy: "*", CAM_AUTO_UPDATE: "0",
        CAM_DATA_DIR: root.path, CODEX_HOME: root.path, CAM_MAX_BODY_MIB: "64", CAM_LANG: "zh",
        CAM_CODEX_REPLAY_MIB: String(limit), CAM_TEST_PROXY_PORT: String(port),
        CAM_TEST_UPSTREAM_PORT: String((address as {port: number}).port) }, stdio: ["ignore","ignore","inherit"] });
    const closed = once(child, "close");
    try {
      const until = Date.now() + 12000;
      while ((await engineHealth(port, 500, undefined, root.path))?.pid !== child.pid) {
        assert(Date.now() < until && child.exitCode === null, "loopback engine unavailable");
        await sleep(60);
      }
      const request = () => new Promise<number>((resolve, reject) => {
        const req = http.request({ hostname: "127.0.0.1", port, path: "/backend-api/codex/responses",
          method: "POST", agent: false, headers: { "content-type": "application/json",
            "content-encoding": "zstd", "content-length": data.length,
            "x-codex-turn-metadata": JSON.stringify({ thread_id: ctx.threadId, turn_id: ctx.turnId }) } },
          res => { res.resume(); res.on("end", () => resolve(res.statusCode!)); res.on("error", reject); });
        req.setTimeout(30000, () => req.destroy(Error("loopback timeout")));
        req.on("error", reject);
        req.end(data);
      });
      let response=await request();
      for(let i=0;response===413 && i<clientRetries;i++) response=await request();
      assert.equal(response,reply);
      // The client can read the Content-Length bytes before the engine's
      // response finish handlers run. Drain that event loop before shutdown.
      assert.equal((await engineHealth(port, 3000, undefined, root.path))?.pid, child.pid);
    } finally {
      child.kill();
      await closed;
    }
  }
  try {
    if(enforce) {
      // The proxy gets only the default target. Only this client repeats
      // requests. Any hidden attempt by the engine changes the trace.
      await send(32,200,2);
      assert.deepEqual(requests.map(r=>r.status),[413,413,200]);
      assert.deepEqual(requests.map(r=>r.originals),[10,9,4]);
      await send(32);
      assert.deepEqual(requests[3],requests[2]);
      return {side,target,native:{decoded:raw.length,encoded:data.length},requests};
    }
    await send(target, 422);
    await send(32); // The rejected attempt must not have advanced selection.
    await send(target);
    const [rejected, ordinary, fitted] = requests;
    assert(ordinary.decoded > target * MiB && ordinary.originals === 10);
    assert.equal(rejected.originals, fitted.originals);
    assert(fitted.decoded <= target * MiB && fitted.originals >= 5 && fitted.originals < 10);
    const replay = wsPair({ ...ctx, fullLimit: 32 * MiB });
    const sent = await replay.send(input);
    assert.equal(checkTools(input, sent, true), fitted.originals);
    replay.complete();
    const tight = wsPair({ ...ctx, fullLimit: Math.floor(0.55 * raw.length) });
    const less = checkTools(input, await tight.send(input), true);
    assert.equal(less, 5);
    tight.complete();
    await send(32);
    assert.equal(requests[3].originals, less);
    return { side, target, native: { decoded: raw.length, encoded: data.length }, requests, ws: [fitted.originals, less] };
  } finally {
    upstream.closeAllConnections();
    upstream.close();
  }
}

if (import.meta.main) {
  const enforce=process.argv.includes("--reject");
  console.log(JSON.stringify({ buffered: await exercise(192, 1,enforce), streamed: await exercise(356, 3,enforce) }, null, 2));
}
