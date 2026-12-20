import assert from "node:assert/strict";
import test from "node:test";
import { addNotes, lineParts, type Notes } from "../../plugin/src/core/notes.ts";
import { decodePng } from "../../plugin/src/core/png.ts";
import { switchScenes } from "./eval-v20-switch-scenes.ts";

test("both groups have independent held-out workflows and varied follow-ups", () => {
  assert.equal(new Set(switchScenes.map(s => s.name)).size, switchScenes.length);
  assert.equal(new Set(switchScenes.map(s => s.prompt)).size, switchScenes.length);
  for (const kind of ["short", "switch"]) {
    const group = switchScenes.filter(s => s.kind === kind);
    for (const holdout of [false, true]) {
      const jobs = group.filter(s => s.holdout === holdout);
      assert(jobs.length >= (holdout ? 2 : 6));
      assert(jobs.some(s => s.followups.some(f => f.recall)));
      assert(jobs.some(s => !s.followups.some(f => f.recall)));
      assert(jobs.some(s => /^\p{Script=Han}/u.test(s.prompt)));
      assert(jobs.some(s => /^[A-Z]/.test(s.prompt)));
    }
  }
  const short = switchScenes.filter(s => s.kind === "short");
  assert(short.some(s => !s.notes.length && s.steps.length === 1));
  assert(short.some(s => !s.notes.length && s.steps.length === 2));
  assert(short.some(s => s.notes.length === 1 && !s.followups.length));
  assert(short.some(s => s.notes.length >= 3 && s.followups.length === 1));
  const long = switchScenes.filter(s => s.kind === "switch");
  assert(long.some(s => s.followups.length === 1 && !s.pinned.length));
  assert(long.some(s => s.followups.length >= 3 && !s.pinned.length));
  assert(long.some(s => s.followups.some(f => f.recall && s.pinned.includes(f.recall))));
  assert(long.some(s => s.pinned.length > 1));
  assert(long.some(s => s.drops.length === 0) && long.some(s => s.drops.length > 1));
});

const lampColors: Record<string, RegExp> = {
  "14995b": /green|绿/i, "2470e6": /blue|蓝/i, eb841c: /orange|橙/i, d42e3f: /red|红/i,
};
for (const scene of switchScenes) test(scene.name + " has consistent calls, notes and visual references", () => {
  const { steps, drops, notes, followups, pinned } = scene;
  const ids = steps.map(s => s.call.call_id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.filter(id => drops.includes(id)), drops);
  assert(!drops.includes(ids[0]));
  assert(Buffer.byteLength(JSON.stringify(scene)) < 1024 ** 2);
  const parsed = new Map<string, Notes>();
  addNotes(parsed, notes.join("\n"), 1);
  const pixels: string[] = [], lamps: RegExp[] = [];
  let logBytes = 0, logs = 0;
  for (const { call, result } of steps) {
    assert.equal(call.type, "function_call");
    assert.equal(result.type, "function_call_output");
    assert.equal(call.call_id, result.call_id);
    const args = JSON.parse(call.arguments);
    if (call.name !== "screenshot") {
      assert.equal(call.call_id, "t" + ++logs);
      const text = call.name === "exec_command" ? result.output : result.output[0].text;
      assert.equal(typeof text, "string");
      logBytes += Buffer.byteLength(text);
      continue;
    }
    const n = pixels.length + 1;
    assert.equal(call.call_id, "s" + n);
    const note = parsed.get("IMG-" + String(n).padStart(3, "0"));
    assert(note && note.line && note.line.includes(args.page));
    assert.equal(lineParts(note.line)?.category, "screen");
    assert.equal(result.output.length, 1);
    const image = result.output[0];
    assert.equal(image.type, "input_image");
    const png = decodePng(Buffer.from(image.image_url.split(",")[1], "base64"));
    assert.equal(png.width, args.width);
    pixels.push(png.pixelSha256);
    const at = 4 * (16 * png.width + png.width - 18);
    const color = lampColors[png.pixels.toString("hex", at, at + 3)];
    assert(color);
    lamps.push(color);
  }
  assert.equal(new Set(pixels).size, pixels.length);
  assert.equal(parsed.size, pixels.length);
  assert.equal(notes.length, pixels.length);
  assert.equal(new Set(pinned).size, pinned.length);
  for (const n of pinned) assert(lamps[n - 1]);
  for (const { prompt, answer, recall } of followups) {
    assert(prompt && answer);
    if (recall === undefined) continue;
    const color = lamps[recall - 1];
    assert(color);
    assert.match(answer, color);
    assert.doesNotMatch(notes[recall - 1], color, "a recall detail must not already be in the note");
  }
  if (scene.kind === "short") {
    assert(steps.length <= 3 && followups.length <= 1);
  } else {
    assert(pixels.length >= 3 && logs >= 3 && logBytes > 48 * 1024);
    assert(steps.at(-1)!.call.name !== "screenshot");
    assert(followups.length > 0);
  }
});
