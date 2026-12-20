import assert from "node:assert/strict";
import test from "node:test";
import { decodePng } from "../../plugin/src/core/png.ts";
import { returnScenes } from "./eval-v20-return-scenes.ts";

// Check the subject of each visual question independently of the script's
// one-based indices. The expected color comes from the actual PNG below.
const subjects: Record<string, string[]> = {
  "bookmobile-crates": ["装车预览", "东线配书"],
  "kiln-catalogue": [],
  "wildlife-card-clocks": ["Ridge", "Fern Bank", "Footbridge", "Spring"],
  "rehearsal-room-handover": ["二号厅", "冲突清单"],
  "seed-library-labels": ["Flowers"],
  "bike-share-docks": ["书院", "站点详情", "码头"],
  "bindery-folds": [],
  "courtyard-film-vote": ["槐树院", "石桥院"],
};
const lamps: Record<string, RegExp> = {
  "14995b": /green|绿/i, "2470e6": /blue|蓝/i, eb841c: /orange|橙/i, d42e3f: /red|红/i,
};
const color = /green|blue|orange|\bred\b|绿|蓝|橙|红/gi;

test("held-out scripts mix writing, return visits, reconnects and changing tools", () => {
  assert.deepEqual(returnScenes.map(s => s.name).sort(), Object.keys(subjects).sort());
  assert.equal(new Set(returnScenes.map(s => s.prompt)).size, returnScenes.length);
  const turns = returnScenes.flatMap(s => s.followups);
  assert(turns.some(f => f.pauseMs >= 2 * 60_000 && f.pauseMs < 10 * 60_000));
  assert(turns.some(f => f.pauseMs >= 10 * 60_000 && f.pauseMs < 20 * 60_000));
  assert(turns.some(f => f.pauseMs >= 20 * 60_000 && f.pauseMs < 30 * 60_000));
  assert.deepEqual(new Set(turns.map(f => f.change).filter(Boolean)),
    new Set(["instructions", "tools", "model", "metadata", "after"]));
  assert(turns.some(f => f.change && f.recall) && turns.some(f => f.change && !f.recall));
  assert(returnScenes.some(s => s.followups.some(f => f.reconnect) && !s.followups.some(f => f.change)));
  assert(returnScenes.some(s => s.followups.every(f => !f.recall)));
  assert(returnScenes.some(s => s.followups.some(f => f.recall && s.pinned.includes(f.recall))));
  assert(returnScenes.some(s => s.followups.at(-1)?.prompt.includes("Do not send screenshots")));
});

for (const scene of returnScenes) test(scene.name + " has grounded references and no advance color hints", () => {
  const { notes, steps, pinned, drops, followups } = scene;
  assert.equal(scene.kind, "switch");
  assert.equal(scene.holdout, true);
  assert(scene.prompt && scene.answer && followups.length >= 3 && followups.length <= 7);
  const ids = steps.map(s => s.call.call_id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.filter(id => drops.includes(id)), drops);
  assert(!drops.includes(ids[0]));
  const pictures: { page: string; color: RegExp; digest: string }[] = [];
  const logs: string[] = [];
  for (const { call, result } of steps) {
    assert.equal(call.type, "function_call");
    assert.equal(result.type, "function_call_output");
    assert.equal(call.call_id, result.call_id);
    const args = JSON.parse(call.arguments);
    if (call.name !== "screenshot") {
      assert(["exec_command", "inspect_layout"].includes(call.name));
      assert.equal(call.call_id, "t" + (logs.length + 1));
      const output = call.name === "exec_command" ? result.output : result.output[0].text;
      assert.equal(typeof output, "string");
      logs.push(output);
      continue;
    }
    const n = pictures.length + 1;
    assert.equal(call.call_id, "s" + n);
    assert(notes[n - 1].includes("IMG-" + String(n).padStart(3, "0")) && notes[n - 1].includes(args.page));
    assert.deepEqual(Object.keys(args).sort(), ["page", "width"]);
    assert.equal(result.output.length, 1);
    const [part] = result.output;
    assert.equal(part.type, "input_image");
    const png = decodePng(Buffer.from(part.image_url.split(",")[1], "base64"));
    assert.equal(png.width, args.width);
    const at = 4 * (16 * png.width + png.width - 18);
    const expected = lamps[png.pixels.toString("hex", at, at + 3)];
    assert(expected);
    pictures.push({ page: args.page, color: expected, digest: png.pixelSha256 });
  }
  assert(pictures.length >= 3 && logs.length >= 3 && Buffer.byteLength(logs.join("")) > 48 * 1024);
  assert.notEqual(steps.at(-1)?.call.name, "screenshot");
  assert.equal(notes.length, pictures.length);
  assert.equal(new Set(pictures.map(p => p.digest)).size, pictures.length);
  assert.equal(new Set(pinned).size, pinned.length);
  for (const n of pinned) assert(pictures[n - 1]);
  assert.doesNotMatch([scene.prompt, scene.answer, ...notes, ...logs, ...steps.map(s => s.call.arguments)].join("\n"), color);

  const seen = new Set<number>();
  const pages: string[] = [];
  for (const { prompt, answer, recall, pauseMs } of followups) {
    assert(prompt && answer && Number.isSafeInteger(pauseMs) && pauseMs > 0);
    assert.doesNotMatch(prompt, color);
    assert.doesNotMatch(prompt, /IMG-\d+|LOG-[a-f0-9]{32}|cam_(view_image|read_log)/);
    if (recall === undefined) {
      assert.doesNotMatch(answer, color);
      continue;
    }
    assert(!seen.has(recall), "a prior answer must not reveal this screenshot's lamp");
    seen.add(recall);
    const picture = pictures[recall - 1];
    assert(picture);
    assert.match(answer, picture.color);
    assert.equal(answer.match(color)?.length, 1);
    pages.push(picture.page.split("·").at(-1)!.trim());
  }
  assert.deepEqual(pages, subjects[scene.name]);
});
