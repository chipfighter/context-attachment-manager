import assert from "node:assert/strict";
import { setImmediate as yieldLoop, setTimeout as sleep } from "node:timers/promises";

// Charge each packet against the same absolute clock. Sleeping for a rounded
// duration per read would add thousands of timer errors to fast uploads.
// The receiver accepts at most 64 KiB per read and withholds the last packet
// until its budget elapses even when TCP already buffered the entire request.
export const maxPacket = 64 * 1024;
export const budgetMs = (bytes, mbps) => bytes * 8 / (mbps * 1000);
export async function receive(req, state, consume) {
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
    if (consume) consume(part);
    else state.chunks.push(part);
    state.bytes = bytes;
    state.maxRead = Math.max(state.maxRead, part.length);
  }
  state.done = performance.now();
  assert.ok(req.complete && state.bytes > 0);
  if (req.headers["content-length"] !== undefined)
    assert.equal(state.bytes, Number(req.headers["content-length"]));
  assert.equal(req.headers["content-encoding"], "zstd");
}
