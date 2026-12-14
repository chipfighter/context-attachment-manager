// Synthetic duplexes use both the managed response transform and the proxy's
// real connection cleanup. Delay the client write until the upstream is gone.
import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { watchWebSocketClose } from "../../plugin/src/proxy.ts";
import { manageSocket } from "../../plugin/src/adapters/codex/ws.ts";
import { wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

const message = (json: object, masked = false) => wsFrame(1, Buffer.from(JSON.stringify(json)), { masked });

test("upstream EOF after the local close drains the final response and close to a slow client", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-drain-"));
  const sessionsDir = join(tmp.path, "sessions"), dir = join(tmp.path, "selection");
  const user = { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] };
  startThread(sessionsDir, THREAD, { source: "cli" }, 0, turn("t") + line("response_item", user));
  writeSelection({ threadId: THREAD, auto: true, autoSince: "2026-01-01T00:00:00Z", unchecked: {} }, dir);
  const received: Buffer[] = [];
  let release: (() => void) | undefined;
  const client = new Duplex({
    writableHighWaterMark: 4, read() {},
    write(chunk, _, done) {
      received.push(chunk);
      if (received.length === 2) release = done;
      else done();
    },
  });
  const server = new Duplex({
    read() {}, write(_chunk, _, done) { done(); },
    final(done) { this.push(null); done(); },
  });
  let closed = 0;
  const handshake = Buffer.from(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
    "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "", ""].join("\r\n"));
  manageSocket(client, server, Buffer.alloc(0), {
    threadId: THREAD, sessionsDir, dir, key: "dGhlIHNhbXBsZSBub25jZQ==", log() {}, fallback() { assert.fail("unexpected fallback"); },
  });
  watchWebSocketClose(client, server, true, () => { closed++; });
  server.push(handshake);
  await setImmediate();
  client.push(message({ type: "response.create", input: [user], client_metadata: { thread_id: THREAD, turn_id: "t" } }, true));
  await setImmediate();
  const delta = message({ type: "response.output_text.delta", delta: "hello" });
  const final = message({ type: "response.completed", response: { id: "r", status: "completed",
    output: [{ type: "message", role: "assistant", phase: "final_answer" }] } });
  server.push(delta);
  await setImmediate();
  assert(release);
  server.push(final);
  await setImmediate();
  assert.equal(server.destroyed, true);
  assert.equal(client.destroyed, false);
  assert.equal(closed, 0);
  release();
  await setImmediate();
  assert.deepEqual(received, [handshake, delta, final, wsFrame(8, Buffer.from([3, 232]), { masked: false })]);
  assert.equal(client.writableFinished, true);
  assert.equal(client.destroyed, true);
  assert.equal(closed, 1);
});

test("unmanaged EOF, abrupt upstream loss, errors and a client disconnect still close both halves once", async () => {
  for (const reason of ["unmanaged", "reset", "error", "client", "client-during-drain"]) {
    const client = new Duplex({ read() {}, write() {} });
    const server = new Duplex({ read() {}, write() {} });
    let closed = 0;
    watchWebSocketClose(client, server, reason !== "unmanaged", () => { closed++; });
    if (reason === "client") client.destroy();
    else if (reason === "reset") server.destroy();
    else if (reason === "error") server.destroy(new Error("synthetic failure"));
    else {
      server.resume();
      server.push(null);
      server.end();
      if (reason === "client-during-drain") {
        await setImmediate();
        assert.equal(closed, 0);
        client.destroy();
      }
    }
    await setImmediate();
    assert.equal(closed, 1, reason);
    assert(client.destroyed && server.destroyed, reason);
  }
});
