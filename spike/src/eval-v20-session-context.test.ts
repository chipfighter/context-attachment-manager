import assert from "node:assert/strict";
import test from "node:test";
import { contextSession, contextWire } from "./eval-v20-session-context.ts";
import { sessions } from "./eval-v20-session-wire.ts";

function timeline(job: typeof sessions[number]) {
  const first = { prompt: job.prompt, answer: job.answer, pauseMs: 0, work: { steps: job.steps, notes: job.notes } };
  let at = 0;
  return [first, ...job.followups].map(({ pauseMs, ...turn }) => {
    at += pauseMs;
    return { ...turn, at };
  });
}

test("the same source and manuscripts straddle the first batch without moving any original turn or target", () => {
  for (const job of sessions) {
    const original = timeline(job);
    const first = original.findIndex(t => t.work?.steps.some(s => s.call.call_id === "s1"));
    const before = contextSession(job, "before"), after = contextSession(job, "after");
    const edit = timeline(before.job)[first];
    assert.equal(edit.at, original[first].at);
    assert.deepEqual(before.bytes, after.bytes);
    assert(before.bytes.user > 3000 && before.bytes.assistant > 3000 && before.bytes.sourceResult > 4096);
    const [source] = edit.work!.steps;
    assert.equal(source.call.name, "exec_command");
    assert.equal(source.result.type, "function_call_output");
    assert.match(source.result.output, /export const columns/);
    for (const [fixture, index] of [[before, first], [after, first + 1]] as const) {
      const turns = timeline(fixture.job);
      assert.deepEqual(turns.splice(index, 1), [edit]);
      assert.deepEqual(turns, original);
    }
  }
});

test("both transports audit delivered copy, source, pixels and log lines with and without the reader", async () => {
  for (const [job, http] of [[sessions[0], false], [sessions[1], true]] as const) {
    for (const position of ["before", "after"] as const) {
      const options = { http, profile: "hot" as const };
      const on = await contextWire(job, position, options);
      const off = await contextWire(job, position, { ...options, noReader: true });
      assert.deepEqual(on.native, off.native);
      assert.equal(off.cam.logs, 0);
      assert.equal(off.cam.logReads, 0);
      for (const { native, cam, delta, turns } of [on, off]) {
        assert.equal(turns, job.followups.length + 2);
        assert.equal(delta, cam.total.cost! - native.total.cost!);
        assert.equal(cam.total.requests, native.total.requests + cam.total.recalls);
        for (const arm of [native, cam]) {
          assert.equal(arm.checked, 3);
          assert.equal(arm.checkedLogs, 1);
          const labels = arm.rows.map(r => r.label);
          assert.equal(labels.indexOf("handoff-source") < labels.indexOf("s1"), position === "before");
          assert(arm.rows.every(r => !r.logRefs?.includes("handoff-source")));
          assert.equal(arm.total.cost, arm.rows.reduce((sum, r) => sum + r.cost, 0));
        }
      }
    }
  }
});
