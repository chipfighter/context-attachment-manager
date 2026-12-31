// A paused history read cannot progress until the other session has finished.
// Timeout values only guard deadlocks. The assertions use ordering, not latency.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, existsSync, globSync, mkdtempDisposableSync, unlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { engineHealth } from "../../plugin/src/engine.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityFixture } from "./codex-capacity-fixture.ts";
import { checkTools } from "./codex-wire-fixture.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { line, red, startThread, turn, upload } from "./testfixtures.ts";

function post(port: number, thread: string, wire: Buffer, composerTurn?: string) {
  return new Promise<number>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: "POST", agent: false,
      path: "/backend-api/codex/responses", signal: AbortSignal.timeout(30_000), headers: {
        "content-type": "application/json", "content-encoding": "zstd", "content-length": wire.length,
        // A signed-in composer request is still eligible for a worker.
        // This fixture sends only synthetic headers to a loopback server.
        ...(composerTurn ? { authorization: "Bearer mock", "chatgpt-account-id": "offline" } : {}),
        "x-codex-turn-metadata": JSON.stringify({ thread_id: thread, turn_id: composerTurn ?? "t",
          ...(composerTurn ? { turn_trigger: "composer" } : {}) }),
      } }, res => {
      res.once("error", reject);
      res.once("end", () => resolve(res.statusCode!));
      res.resume();
    });
    req.once("error", reject);
    req.end(wire);
  });
}

test("a blocked rollout leaves health and another managed thread live, then 413 feedback reaches its owner", async t => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-http-isolation-"));
  const root = temp.path, marker = randomUUID(), sibling = randomUUID();
  const { ctx, input, append } = capacityFixture(root, 64, "auto", randomUUID());
  for (let n = 0; n < 7; n++) append();
  // Put the marker beyond the header read used for selection at admission.
  const rollout = globSync("**/*.jsonl", { cwd: ctx.sessionsDir })[0];
  appendFileSync(join(ctx.sessionsDir, rollout), line("event_msg", { type: "test", text: "x".repeat(96 * 1024) + marker }));
  const image = upload("msg_1", "t", [["hide.png", red]]);
  startThread(ctx.sessionsDir, sibling, {}, 0, turn("t") + image);
  writeSelection({ threadId: sibling, auto: false,
    unchecked: { "msg_1#0": { id: "IMG-001", at: "2026-09-24T10:00:00Z" } } }, ctx.dir);
  const streamed = zstdCompressSync(JSON.stringify({ input, instructions: "x".repeat(4 * 1024 ** 2) }));
  const buffered = zstdCompressSync(JSON.stringify({ input: [JSON.parse(image).payload] }));
  const large = zstdCompressSync(JSON.stringify({ input: [JSON.parse(image).payload], padding: "x".repeat(4 * 1024 ** 2) }));
  const port = await engineTestPort("perf");
  const seen: Buffer[] = [];
  const upstream = http2.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const identity = existsSync(join(root, "no-compression"));
      assert.equal(req.headers["content-encoding"], identity ? undefined : "zstd");
      assert.equal(Number(req.headers["content-length"]), body.length);
      seen.push(identity ? body : zstdDecompressSync(body));
      res.writeHead(seen.length === 2 ? 413 : 200).end("{}");
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  assert(address && typeof address === "object");
  const fixture = new URL("./codex-http-isolation-fixture.ts", import.meta.url);
  const script = fileURLToPath(new URL("../../plugin/src/proxy.ts", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture.href, script, "--stay", "--port", String(port)], {
    windowsHide: true, stdio: ["ignore", "ignore", "inherit"], env: {
      ...process.env, CAM_DATA_DIR: root, CODEX_HOME: root, CLAUDE_CONFIG_DIR: join(root, "claude"), GEMINI_HOME: join(root, "gemini"),
      NO_PROXY: "*", no_proxy: "*", CAM_AUTO_UPDATE: "0", CAM_UPSTREAM_H2: "1", CAM_MAX_BODY_MIB: "", CAM_CODEX_REPLAY_MIB: "32",
      CAM_TEST_UPSTREAM_PORT: String(address.port), CAM_TEST_ROLLOUT_MARKER: marker,
    },
  });
  const closed = once(child, "close");
  try {
    await t.waitFor(async () => assert.equal((await engineHealth(port, 500))?.pid, child.pid), { timeout: 12_000 });
    writeFileSync(join(root, "no-worker"), "");
    // A small single-image opening can run inline. Use a decoded body
    // above the probe limit to exercise worker loss during the exchange.
    assert.equal(await post(port, sibling, large), 503);
    assert.equal(seen.length, 0);
    unlinkSync(join(root, "no-worker"));
    const send = () => post(port, ctx.threadId, streamed, ctx.turnId);
    const blocked = send();
    blocked.catch(() => {});
    await t.waitFor(() => assert(existsSync(join(root, "entered"))), { timeout: 12_000 });
    assert.equal((await engineHealth(port, 10_000))?.pid, child.pid);
    // A failed streamed parse must stay local and leave its worker reusable.
    const malformed = zstdCompressSync('{"input":[],"incomplete":"' + "x".repeat(4 * 1024 ** 2));
    assert.equal(await post(port, sibling, malformed), 400);
    assert.equal(seen.length, 0);
    assert.equal(await post(port, sibling, buffered), 200);
    assert.equal(seen.length, 1);
    assert(seen[0].includes("IMG-001") && !seen[0].includes("base64"));
    writeFileSync(join(root, "release"), "");
    assert.equal(await blocked, 413);
    assert.equal(seen.length, 2);
    assert.equal(checkTools(input, JSON.parse(seen[1].toString()).input, true), 7);
    const receipts = () => globSync("replay/*.jsonl", { cwd: ctx.dir });
    assert.equal(receipts().length, 0);
    assert.equal(await send(), 200);
    assert.equal(checkTools(input, JSON.parse(seen[2].toString()).input, true), 6);
    assert.equal((await engineHealth(port, 10_000))?.pid, child.pid);
    assert.equal(receipts().length, 1);
    assert.equal(await send(), 200);
    assert.equal(seen.length, 4);
    assert(seen[3].equals(seen[2]));
    writeFileSync(join(root, "no-compression"), "");
    for (const wire of [buffered, large]) {
      assert.equal(await post(port, sibling, wire), 200);
      const selected = seen.at(-1)!;
      assert(selected.includes("IMG-001") && !selected.includes("base64"));
      assert.equal(JSON.parse(selected.toString()).padding?.length, wire === large ? 4 * 1024 ** 2 : undefined);
    }
    assert.equal(seen.length, 6);
    unlinkSync(join(root, "no-compression"));
    assert.equal(await post(port, sibling, buffered), 200);
    assert(seen[6].equals(seen[0]));
  } finally {
    writeFileSync(join(root, "release"), "");
    child.kill();
    await closed;
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});
