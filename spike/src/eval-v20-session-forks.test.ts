import assert from "node:assert/strict";
import test from "node:test";
import { forkPoints, sessionForks } from "./eval-v20-session-forks.ts";
import { sessions } from "./eval-v20-session-wire.ts";

const [ticket, audio] = sessions;

test("forks reuse known answers and stop at a new batch or withdrawal", () => {
  const points = sessions.flatMap(job => forkPoints(job).map(({ after, count, targets }) => {
    for (const { source, prompt, answer, recall } of targets) {
      const original = job.followups.slice(0, count)[Number(source.slice(6)) - 1];
      assert.deepEqual([prompt, answer, recall], [original.prompt, original.answer, original.recall]);
    }
    return [job.name, after, targets.map(t => t.recall)];
  }));
  assert.deepEqual(points, [
    [ticket.name, "follow5", [2]],
    [ticket.name, "follow13", [6, 3]],
    [ticket.name, "follow14", [6]],
    [ticket.name, "follow15", [6]],
    [ticket.name, "follow16", [6]],
    [audio.name, "follow7", [1]],
    [audio.name, "follow11", [2, 5]],
  ]);
  // Moving the withdrawal must not leave a hard-coded late recheck.
  const followups = [...ticket.followups.slice(0, 4), ticket.followups[8], ticket.followups[4]];
  assert.deepEqual(forkPoints({ ...ticket, followups }), []);
});

test("no-reader WS endings include the full prefix and charge any immediate image fetch", async () => {
  const runs = [];
  for (const job of [ticket, audio]) {
    const end = job === ticket ? 5 : 11;
    runs.push(...await sessionForks({ ...job, followups: job.followups.slice(0, end) }, { profile: "hot", noReader: true }));
  }
  assert.deepEqual(runs.map(r => r.after), ["follow5", "follow7", "follow11"]);
  for (const { after, stop, rechecks } of runs) {
    assert.equal(stop.native.checked, after === "follow11" ? 3 : 1);
    assert.equal(stop.cam.checkedLogs, 1);
    assert.equal(stop.cam.logReads, 0);
    assert.equal(stop.cam.requests, stop.native.requests + stop.cam.imageFetches);
    for (const again of rechecks) {
      assert.equal(again.native.requests, stop.native.requests + 1);
      assert.equal(again.cam.checked, stop.native.checked + 1);
      assert.equal(again.cam.requests, again.native.requests + again.cam.imageFetches);
      for (const arm of ["native", "cam"] as const) {
        assert(again[arm].lastTurnCost > 0);
        assert.equal(again[arm].cost - stop[arm].cost, again[arm].lastTurnCost);
      }
    }
  }
});

test("HTTP counts the log lookup in the stopped turn and keeps it separate from the next image", async () => {
  const job = { ...audio, followups: audio.followups.slice(0, 7) };
  const [{ stop, rechecks: [again] }] = await sessionForks(job, { http: true, profile: "hot" });
  assert.equal(stop.cam.logReads, 1);
  assert.equal(stop.cam.checkedLogs, 1);
  assert.equal(stop.cam.requests, stop.native.requests + stop.cam.imageFetches + 1);
  assert.equal(again.cam.logReads, 1);
  assert.equal(again.cam.imageFetches, stop.cam.imageFetches + 1);
  assert.equal(again.cam.requests, stop.cam.requests + 2);
  assert.equal(again.cam.checked, 2);
});

test("wrong pixel and line answers fail the same verification as the unbranched session", async () => {
  for (const bad of [3, 4]) {
    const followups = ticket.followups.slice(0, 5).map((f, i) => i === bad ? { ...f, answer: "wrong" } : f);
    await assert.rejects(sessionForks({ ...ticket, followups }), assert.AssertionError);
  }
});
