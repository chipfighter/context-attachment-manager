import assert from "node:assert/strict";
import test from "node:test";
import { addNotes, type Notes } from "../../plugin/src/core/notes.ts";
import { decodePng } from "../../plugin/src/core/png.ts";
import { feedbackScenes } from "./eval-v20-feedback-scenes.ts";
import { idleScenes } from "./eval-v20-idle-scenes.ts";
import { switchScenes } from "./eval-v20-switch-scenes.ts";

test("new tasks have independent work and holdout batches, repeated pauses and natural stopping points", () => {
  const all = [...switchScenes, ...idleScenes, ...feedbackScenes];
  assert.equal(new Set(all.map(s => s.name)).size, all.length);
  assert.equal(new Set(all.map(s => s.prompt)).size, all.length);
  assert(feedbackScenes.some(s => !s.notes.length && !s.followups.length));
  assert(feedbackScenes.some(s => s.notes.length && !s.followups.length));
  const release = /不要再发送截图|Do not send screenshots/;
  for (const holdout of [false, true]) {
    const work = feedbackScenes.filter(s => s.holdout === holdout && s.kind === "switch");
    assert(work.length >= (holdout ? 3 : 8));
    assert(work.some(s => s.followups.filter(f => f.recall).length >= 2));
    assert(work.some(s => s.followups.every(f => !f.recall)));
    assert(work.some(s => release.test(s.followups.at(-1)!.prompt)));
    assert(work.some(s => s.followups.every(f => !release.test(f.prompt))));
    const repeated = work.flatMap(s => s.followups.map(f => f.pauseMs).filter((v, i, a) => a.indexOf(v) !== i));
    assert(repeated.some(ms => ms < 60_000));
    assert(repeated.some(ms => ms > 60_000 && ms < 3600_000));
    assert(repeated.some(ms => ms >= 3600_000));
  }
});

const colors: Record<string, RegExp> = {
  "14995b": /green|绿/i, "2470e6": /blue|蓝/i, eb841c: /orange|橙/i, d42e3f: /red|红/i,
};
for (const job of feedbackScenes) test(job.name + " has paired results, real visual targets and complete timings", () => {
  const ids = job.steps.map(s => s.call.call_id);
  assert.equal(ids.length, new Set(ids).size);
  assert.deepEqual(ids.filter(id => job.drops.includes(id)), job.drops);
  const records = new Map<string, Notes>();
  addNotes(records, job.notes.join("\n"), 1);
  const lamps: RegExp[] = [], images = new Set<string>();
  let textBytes = 0;
  for (const { call, result } of job.steps) {
    assert.equal(call.type, "function_call");
    assert.equal(result.type, call.type + "_output");
    assert.equal(result.call_id, call.call_id);
    const args = JSON.parse(call.arguments);
    if (call.name !== "screenshot") {
      const text = typeof result.output === "string" ? result.output : result.output[0].text;
      assert.equal(typeof text, "string");
      textBytes += Buffer.byteLength(text);
      continue;
    }
    const n = lamps.length + 1;
    assert.equal(call.call_id, "s" + n);
    const id = "IMG-" + String(n).padStart(3, "0");
    assert(records.get(id)?.line?.includes(args.page));
    const { width, pixels, pixelSha256 } = decodePng(Buffer.from(result.output[0].image_url.split(",")[1], "base64"));
    assert.equal(width, args.width);
    images.add(pixelSha256);
    const at = (16 * width + width - 18) * 4;
    const lamp = colors[pixels.toString("hex", at, at + 3)];
    assert(lamp);
    lamps.push(lamp);
  }
  assert.equal(images.size, lamps.length);
  assert.equal(records.size, lamps.length);
  assert(job.pinned.every(n => !!lamps[n - 1]));
  if (job.kind === "switch") {
    assert(job.followups.length >= 4 && job.followups.length <= 9);
    assert(images.size >= 3 && textBytes > 24 * 1024);
    assert(job.steps.at(-1)!.call.name !== "screenshot");
    const pauses = job.followups.map(f => f.pauseMs);
    assert(new Set(pauses).size < pauses.length);
  }
  for (const [i, f] of job.followups.entries()) {
    assert(Object.keys(f).every(k => ["prompt", "answer", "pauseMs", "recall", "reconnect", "change"].includes(k)));
    assert(f.prompt && f.answer && Number.isSafeInteger(f.pauseMs) && f.pauseMs > 0);
    if (/不要再发送截图|Do not send screenshots/.test(f.prompt)) {
      assert.equal(i, job.followups.length - 1);
      assert(!job.pinned.length && !f.recall);
    }
    if (f.recall === undefined) continue;
    assert(lamps[f.recall - 1]);
    assert.match(f.answer, lamps[f.recall - 1]);
    assert.doesNotMatch(job.notes[f.recall - 1], lamps[f.recall - 1]);
  }
  if (job.name === "metronome") assert.match(job.answer, lamps[0]);
});

test("the numerical findings are supported by the fixture logs, including reserved tasks", () => {
  function lines(name: string) {
    return feedbackScenes.find(s => s.name === name)!.steps.flatMap(({ result }) => {
      const body = typeof result.output === "string" ? result.output : result.output[0].text;
      return body ? body.split("\n") as string[] : [];
    });
  }
  const delays = lines("bike-return").filter(s => s.includes("display_delay_ms="));
  const ms = (s: string) => Number(s.split("display_delay_ms=")[1]);
  assert.match(delays.sort((a, b) => ms(b) - ms(a))[0], /dock=9 ticket=3-116 lock=ok display_delay_ms=8640$/);
  const missing = lines("rubric-review").filter(s => s.includes("pdf_chars=0 "));
  assert.deepEqual(missing.map(s => s.split(" ")[0]), ["criterion=C103", "criterion=C174"]);
  assert.equal(missing.reduce((sum, s) => sum + Number(s.match(/draft_chars=(\d+)/)![1]), 0), 333);
  const penalty = lines("agility-finals").filter(s => s.includes("raw_ms=")).filter(s => {
    const [raw, addition, shown] = [...s.matchAll(/_ms=(\d+)/g)].map(m => Number(m[1]));
    return raw + addition !== shown;
  });
  assert.deepEqual(penalty, ["class=Open run=136 raw_ms=33596 penalty_ms=5000 displayed_ms=33596"]);
  const overflow = lines("dictionary-index").filter(s => /overflowX=[1-9]/.test(s));
  assert.equal(overflow.length, 1);
  assert.match(overflow[0], /headword:nth-child\(125\).*overflowX=16px/);
  assert(lines("radio-chapters").includes("format=download chapter=181 title=Stop-181 expected_start_s=8640 seek_s=0"));
});
