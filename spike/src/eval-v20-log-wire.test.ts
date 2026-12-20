import assert from "node:assert/strict";
import test from "node:test";
import { logScenes } from "./eval-v20-log-scenes.ts";
import { logWire } from "./eval-v20-log-wire.ts";

test("WS preserves every new result and can quote exact earlier lines after reconnects", async () => {
  let recalled = 0, direct = 0;
  for (const job of logScenes) {
    const { native, cam, results, kib } = await logWire(job);
    assert.equal(cam.failedAt, null, job.name);
    assert.equal(cam.delivered, results);
    assert(cam.headerBytes > native.headerBytes);
    assert.equal(cam.stop.requests, results + 1);
    assert(cam.rows.every(r => r.bytes <= kib * 1024));
    assert.deepEqual(cam.rows.slice(1, cam.stop.requests).filter(r => r.full).map(r => r.label), job.drops);
    assert.equal(cam.total.bytes, cam.rows.reduce((n, r) => n + r.encoded, 0));
    assert(cam.total.cost! > 0 && cam.total.cold! >= cam.total.cost!);
    if (!job.lookup) {
      assert.equal(native.delivered, results);
      assert.equal(cam.omitted, 0);
      assert.deepEqual(cam.stop, cam.total);
      assert.equal(cam.correct, null);
      continue;
    }
    assert(native.failedAt && native.delivered < results);
    assert.equal(native.correct, null);
    assert.equal(cam.correct, true);
    assert(cam.omitted > 0);
    const calls = cam.rows.slice(cam.stop.requests);
    assert.equal(calls[0].label, "verify");
    assert(calls[0].full);
    if (cam.total.recalls) {
      assert.equal(cam.total.recalls, 1);
      assert.equal(calls.length, 2);
      assert.equal(calls[1].label, "recall");
      assert(!calls[1].full);
      recalled++;
    } else {
      assert.equal(calls.length, 1);
      direct++;
    }
  }
  assert(recalled && direct, "exercise both the MCP lookup and the direct text path");
});

test("wide WS keeps the full logs and neither side needs a lookup", async () => {
  const job = logScenes.find(s => s.name === "dispatch-overlay")!;
  const { native, cam } = await logWire(job, { wide: true });
  for (const arm of [native, cam]) {
    assert.equal(arm.delivered, job.steps.length);
    assert.equal(arm.failedAt, null);
    assert.equal(arm.correct, true);
    assert.equal(arm.omitted, 0);
    assert.equal(arm.total.recalls, 0);
  }
});

test("HTTP confirms receipts only on accepted full requests, including the lookup response", async () => {
  const job = logScenes.find(s => s.name === "atlas-print")!;
  const { native, cam } = await logWire(job, { http: true });
  assert(native.failedAt);
  assert.equal(cam.failedAt, null);
  assert.equal(cam.delivered, job.steps.length);
  assert.equal(cam.correct, true);
  assert.equal(cam.total.recalls, 1);
  assert(cam.rows.every(row => row.full && row.encoded === row.bytes));
});
