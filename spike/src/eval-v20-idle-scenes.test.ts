import assert from "node:assert/strict";
import test from "node:test";
import { addNotes, type Notes } from "../../plugin/src/core/notes.ts";
import { decodePng } from "../../plugin/src/core/png.ts";
import { idleScenes } from "./eval-v20-idle-scenes.ts";
import { switchScenes } from "./eval-v20-switch-scenes.ts";

test("idle scripts cover distinct tasks, uninterrupted sessions, independent pauses and reconfiguration", () => {
  const all = [...switchScenes, ...idleScenes];
  assert.equal(new Set(all.map(s => s.name)).size, all.length);
  assert.equal(new Set(all.map(s => s.prompt)).size, all.length);
  assert(idleScenes.length >= 12 && idleScenes.filter(s => s.holdout).length >= 3);
  for (const held of [false, true]) {
    const jobs = idleScenes.filter(s => s.holdout === held);
    assert(jobs.some(j => j.kind === "short"));
    assert(jobs.some(j => j.pinned.length));
    const questions = jobs.flatMap(s => s.followups);
    assert.deepEqual(new Set(questions.flatMap(f => f.change ?? [])),
      new Set(["tools", "model", "instructions", "after", "metadata"]));
    assert(questions.some(f => f.reconnect && f.pauseMs > 12 * 3600_000));
    assert(questions.some(f => f.recall && !f.reconnect));
    assert(jobs.some(s => /不要再发送截图|Do not send screenshots/.test(s.followups.at(-1)!.prompt)));
  }
  assert(idleScenes.some(s => s.kind === "switch" && s.followups.every(f => !f.reconnect && !f.change)));
  assert(idleScenes.some(s => s.followups.some(f => f.reconnect && !f.change && f.pauseMs < 60_000)));
});

const colors: Record<string, RegExp> = {
  "14995b": /green|绿/i, "2470e6": /blue|蓝/i, eb841c: /orange|橙/i, d42e3f: /red|红/i,
};
for (const job of idleScenes) test(job.name + " has intact tool pairs, timing and pixel-verifiable answers", () => {
  const ids = job.steps.map(s => s.call.call_id);
  assert.equal(ids.length, new Set(ids).size);
  assert.deepEqual(ids.filter(id => job.drops.includes(id)), job.drops);
  const notes = new Map<string, Notes>();
  addNotes(notes, job.notes.join("\n"), 1);
  const lamps: RegExp[] = [];
  for (const { call, result } of job.steps) {
    assert.equal(result.type, call.type + "_output");
    assert.equal(result.call_id, call.call_id);
    if (call.name !== "screenshot") continue;
    const n = lamps.length + 1;
    assert.equal(call.call_id, "s" + n);
    const note = notes.get("IMG-" + String(n).padStart(3, "0"));
    assert(note?.line?.includes(JSON.parse(call.arguments).page));
    const { width, pixels } = decodePng(Buffer.from(result.output[0].image_url.split(",")[1], "base64"));
    const at = (16 * width + width - 18) * 4;
    lamps.push(colors[pixels.toString("hex", at, at + 3)]);
  }
  assert.equal(lamps.length, notes.size);
  assert(job.followups.length >= 3 && job.followups.length <= 8);
  assert(job.pinned.every(n => !!lamps[n - 1]));
  for (const [i, f] of job.followups.entries()) {
    assert(Number.isSafeInteger(f.pauseMs) && f.pauseMs > 0);
    assert(f.prompt && f.answer);
    if (/不要再发送截图|Do not send screenshots/.test(f.prompt)) {
      assert.equal(i, job.followups.length - 1);
      assert(!f.recall && !job.pinned.length);
    }
    if (f.recall === undefined) continue;
    const expected = lamps[f.recall - 1];
    assert(expected);
    assert.match(f.answer, expected);
    assert.doesNotMatch(job.notes[f.recall - 1], expected);
  }
});
