import assert from "node:assert/strict";
import test from "node:test";
import { checkHoldout, holdouts } from "./eval-v20-holdout.ts";

test("fixed mixed tasks deliver the requested evidence and bill all tool calls", async () => {
  for (const [i, job] of holdouts.entries()) {
    const expected = i === 0 ? { pixels: 2, withdrawals: 2 } : { pixels: 3, withdrawals: 1 };
    let baseline;
    for (const http of [false, true]) {
      for (const noReader of [false, true]) {
        const result = await checkHoldout(job, { profile: "ttl2", http, noReader });
        const { native, cam, turns, withdrawn, extraRequests, costDelta } = result;
        assert.equal(turns, 13);
        assert.equal(withdrawn.length, expected.withdrawals);
        assert.equal(native.logs, 0);
        for (const arm of [native, cam]) {
          assert.equal(arm.checked, expected.pixels);
          assert.equal(arm.checkedLogs, 2);
          assert.equal(arm.total.requests, arm.rows.length);
          assert.equal(arm.total.bytes, arm.rows.reduce((n, r) => n + r.encoded, 0));
          for (const row of arm.rows) {
            assert.equal(row.full, http || row.label === "start" || row.label === row.turn);
            if (/^s\d+$/.test(row.label)) assert(row.images.includes(row.label));
          }
        }
        const prices = native.rows.map(r => [r.turn, r.label, r.input, r.cached, r.output, r.cost]);
        baseline ??= prices;
        assert.deepEqual(prices, baseline);
        assert.equal(extraRequests, cam.rows.filter(r => r.label === "recall").length);
        assert.equal(costDelta, cam.rows.reduce((n, r) => n + r.cost, 0) - native.total.cost!);
      }
    }
  }
});

test("the same bed in the other zone and the same dashboard at a different time fail verification", async () => {
  const job = holdouts[0];
  const swapped = (index: number, replacement: Partial<typeof job.followups[number]>) => ({
    ...job, followups: job.followups.map((f, i) => i === index ? { ...f, ...replacement } : f),
  });
  assert.equal(job.followups[4].lookup?.callId, "t1");
  assert.equal(job.followups[9].recall, 4);
  await assert.rejects(checkHoldout(swapped(4, { lookup: { callId: "t2", line: 150 } }), { profile: "ttl2" }),
    /zone=west bed=147/);
  await assert.rejects(checkHoldout(swapped(9, { recall: 2 }), { profile: "ttl2" }), /blue\|蓝/);
});
