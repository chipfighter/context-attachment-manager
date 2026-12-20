import assert from "node:assert/strict";
import test from "node:test";
import { logScenes } from "./eval-v20-log-scenes.ts";

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

test("log replay includes ordinary controls and independent text and mixed holdouts", () => {
  assert.equal(new Set(logScenes.map(s => s.name)).size, logScenes.length);
  assert.deepEqual(logScenes.filter(s => s.holdout).map(s => s.name), ["meter-import", "atlas-print"]);
  assert.deepEqual(logScenes.filter(s => !s.lookup).map(s => s.name), ["cli-help", "sidebar"]);
  for (const holdout of [false, true]) {
    const long = logScenes.filter(s => s.holdout === holdout && s.lookup);
    assert(long.some(s => s.steps.every(({ call }) => call.name !== "screenshot")));
    assert(long.some(s => s.steps.some(({ call }) => call.name === "screenshot")));
  }
});

for (const scene of logScenes) test(scene.name + " replays complete tool pairs within the individual result limit", () => {
  const { steps, drops, lookup } = scene;
  const ids = steps.map(({ call }) => call.call_id);
  assert.equal(new Set(ids).size, ids.length);
  assert(!drops.includes(ids[0]));
  assert.deepEqual(ids.filter(id => drops.includes(id)), drops);
  assert(scene.kib >= 100 && scene.kib <= 500);
  const limit = scene.kib * 1024;
  // Keep room for all calls, reply framing, the latest log and five recent
  // screenshots. The engine replay separately measures the actual wire size.
  const reserve = 24 * 1024 + bytes([scene.prompt, ...steps.map(s => s.call)]);
  const images: string[] = [];
  const logs = new Map<string, string>();
  let total = 0, pressureDrop = false;
  for (const { call, result } of steps) {
    assert.equal(result.call_id, call.call_id);
    assert.equal(result.type, call.type + "_output");
    if (call.type === "custom_tool_call") {
      assert.equal(call.namespace, "functions");
      assert.equal(call.name, "exec");
      assert.match(call.input, /tools\.exec_command\(/);
    } else {
      assert.equal(call.type, "function_call");
      assert(Object.keys(JSON.parse(call.arguments)).length);
    }
    const output = result.output;
    if (Array.isArray(output)) assert.equal(output.length, 1);
    const shot = call.name === "screenshot";
    if (shot) {
      assert.equal(output[0].type, "input_image");
      assert.match(output[0].image_url, /^data:image\/png;base64,iVBOR/);
      images.push(output[0].image_url);
    } else {
      if (typeof output !== "string") assert.equal(output[0].type, "input_text");
      const text = typeof output === "string" ? output : output[0].text;
      assert.equal(typeof text, "string");
      logs.set(call.call_id, text);
      total += Buffer.byteLength(text);
    }
    const recent = bytes(images.slice(-5)) + (shot ? 0 : bytes(result));
    assert(reserve + recent <= limit, call.call_id);
    if (total > limit && drops.includes(call.call_id)) pressureDrop = true;
  }
  assert.equal(new Set(images).size, images.length);
  assert(images.length < 15);
  if (!lookup) {
    assert(reserve + bytes(steps) <= limit);
    return;
  }
  assert(steps.length >= 20 && steps.length <= 50);
  assert(pressureDrop, "at least one reconnect must exceed the budget on raw log text alone");
  const original = logs.get(lookup.callId);
  assert(original && Buffer.byteLength(original) >= 8192);
  const lines = original.split("\n");
  assert(lookup.line > lines.length / 4 && lookup.line < 3 * lines.length / 4);
  assert.equal(lines[lookup.line - 1], lookup.expected);
  assert.equal([...logs.values()].join("\n").split(lookup.expected).length, 2, "evidence must be unique");
  assert(ids.indexOf(lookup.callId) < steps.length / 2, "lookup must revisit an earlier result");
});
