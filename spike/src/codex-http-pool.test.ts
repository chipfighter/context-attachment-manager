import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import test from "node:test";
import { zstdCompressSync } from "node:zlib";
import { HttpRewriters } from "../../plugin/src/adapters/codex/http-pool.ts";
import type { Work } from "../../plugin/src/adapters/codex/http-work.ts";
import { BodyTooLarge } from "../../plugin/src/core/engine/request-body.ts";
import { startThread, THREAD, turn } from "./testfixtures.ts";

function settings(base: string): Work {
  const sessions = join(base, "sessions");
  startThread(sessions, THREAD, {}, 0, turn("t"));
  return { sessions, dir: join(base, "selection"), thread: THREAD, turn: "t", fork: null,
    path: "/backend-api/codex/responses", limit: 1024 ** 2, historyLimit: 0, replayLimit: 1024 ** 2,
    native: true, resumeGroups: false, pause: false, notice: false };
}

test("the worker returns only the buffered body bytes and preserves malformed input fallback", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-wire-"));
  const work = settings(tmp.path);
  const pool = new HttpRewriters();
  try {
    for (const raw of ['{"input":[]}', "null", "{bad json"]) {
      for (const encoding of ["identity", "zstd"]) {
        const body = encoding === "identity" ? Buffer.from(raw) : zstdCompressSync(raw);
        const packet = Buffer.concat([Buffer.from("X-Synthetic: header\r\n\r\n"), body, Buffer.from("next")]);
        const part = packet.subarray(packet.length - body.length - 4, -4);
        const { value, status } = await pool.prepare(Readable.from([part]), { ...work, encoding },
          AbortSignal.timeout(8000), () => {}, () => false);
        status();
        assert.equal(value.edited, false);
        assert.equal(value.receipt, undefined);
        assert.deepEqual(Buffer.from(value.body.buffer), body);
        assert.ok(part.equals(body), "the client slab remains usable");
      }
    }
  } finally { pool.close(); }
});

test("cancelled and oversized uploads do not poison the next worker job", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-cancel-"));
  const work = settings(tmp.path);
  const pool = new HttpRewriters();
  try {
    const controller = new AbortController();
    const pending = new PassThrough();
    const stopped = pool.prepare(pending, work, controller.signal, () => {}, () => false);
    pending.write(Buffer.from('{"input":['));
    controller.abort();
    await assert.rejects(stopped);
    pending.destroy();
    await assert.rejects(pool.prepare(Readable.from([zstdCompressSync(Buffer.alloc(work.limit + 1))]),
      { ...work, encoding: "zstd" }, AbortSignal.timeout(8000), () => {}, () => false), BodyTooLarge);
    const { status, value } = await pool.prepare(Readable.from([Buffer.from('{"input":[]}')]),
      work, AbortSignal.timeout(8000), () => {}, () => false);
    status();
    assert.equal(value.details.inputItems, 0);
  } finally { pool.close(); }
});
