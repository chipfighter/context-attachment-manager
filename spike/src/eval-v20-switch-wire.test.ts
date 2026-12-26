import assert from "node:assert/strict";
import test from "node:test";
import { switchScenes } from "./eval-v20-switch-scenes.ts";
import { switchWire } from "./eval-v20-switch-wire.ts";

const job = (name: string) => switchScenes.find(s => s.name === name)!;

test("the simulated deferred line costs 33 bytes, with no feature output for plain text", async () => {
  const { native, cam } = await switchWire(job("sample-newlines"));
  assert.equal(cam.headerBytes - native.headerBytes, 33);
  assert.deepEqual(cam.rows.map(r => r.full), [true, false, false, true]);
  assert.deepEqual(cam.rows.map((r, i) => r.decoded - native.rows[i].decoded), [33, 0, 0, 33]);
  assert.equal(cam.stop.output, native.stop.output);
  assert.equal(cam.total.recalls, 0);
  assert.deepEqual(cam.first, cam.total);
  assert.equal(cam.firstOnly!.requests, 1);
  assert.equal(cam.firstOnly!.cost! + cam.stop.cost!, cam.total.cost);
  const one = await switchWire(job("watch-port"));
  assert.equal(one.cam.first, null);
  assert.deepEqual(one.cam.stop, one.cam.total);
});

test("a missing visual detail requires a real fetch and the retrieved copy expires on the next turn", async () => {
  const toolbar = job("toolbar");
  const { native, cam } = await switchWire({ ...toolbar, followups: [
    ...toolbar.followups, { prompt: "Write a one-line status update.", answer: "The orange indicator is in the header." },
  ] },{capacity:88*1024});
  assert.equal(native.total.recalls, 0);
  assert.equal(cam.checked, 1);
  assert.equal(cam.total.recalls, 1);
  assert(cam.stop.output! > native.stop.output!);
  assert.deepEqual(cam.rows.map(r => r.images), [[], ["s1"], [], ["fetch1"], []]);
  assert.deepEqual(cam.rows.map(r => r.full), [true, false, true, false, true]);
  assert.equal(cam.firstOnly!.requests, 2);
  assert.equal(cam.firstOnly!.recalls, 1);
  assert.equal(cam.first!.requests! + 1, cam.total.requests);
  const pinned = await switchWire({ ...toolbar, pinned: [1] });
  assert.equal(pinned.cam.checked, 1);
  assert.equal(pinned.cam.total.recalls, 0);
  assert.deepEqual(pinned.cam.rows.at(-1)!.images, ["s1"]);
});

test("interleaved WS transfers charge compressed frames, actual deltas and accepted common prefixes", async () => {
  const scene = job("invoice-batches");
  const { native, cam } = await switchWire(scene);
  for (const arm of [native, cam]) {
    assert.equal(arm.checked, 1);
    assert.equal(arm.stop.requests, scene.steps.length + 1);
    assert.deepEqual(arm.rows.slice(1, arm.stop.requests).filter(r => r.full).map(r => r.label), scene.drops);
    assert.equal(arm.total.cached, arm.rows.reduce((sum, r) => sum + r.cached, 0));
    assert.equal(arm.total.input, arm.total.cached! + arm.total.uncached!);
    assert.equal(arm.total.bytes, arm.rows.reduce((sum, r) => sum + r.encoded, 0));
    assert(arm.total.bytes! < arm.total.decoded);
    assert(arm.total.cost! < arm.total.cold! && arm.total.cold! < arm.total.allCold!);
    for (const [i, row] of arm.rows.entries()) {
      if (row.full) continue;
      assert.equal(row.cached, arm.rows[i - 1].input + arm.rows[i - 1].output);
      assert.equal(row.firstChange, "append");
    }
  }
  assert.equal(cam.total.recalls, 1);
  assert.deepEqual(cam.rows.filter(r => r.turn === "follow2").map(r => r.images), [[], ["fetch2"]]);
});

test("full HTTP turns preserve pins and verify both visible and fetched answer paths with explicit tools", async () => {
  const options = { http: true, explicit: true };
  const { cam, native } = await switchWire(job("sorter-console"), options);
  assert(cam.headerBytes - native.headerBytes > 33);
  assert.equal(cam.total.recalls, 0);
  assert.equal(cam.checked, 1);
  assert(cam.rows.filter(r => r.turn !== "work").every(r => r.images.includes("s2")));
  const recall = await switchWire(job("device-views"), {...options,capacity:128*1024});
  assert.equal(recall.cam.total.recalls, 1);
  assert.equal(recall.cam.checked, 1);
  assert.deepEqual(recall.cam.rows.at(-1)!.images, ["fetch1"]);
  for (const arm of [cam, native, recall.cam, recall.native]) {
    assert(arm.rows.every(r => r.full && r.encoded < r.decoded));
    assert.equal(arm.total.cold, arm.total.allCold);
  }
});

test("deferred HTTP retrieves the requested image for a later holdout lookup", async () => {
  const { cam } = await switchWire(job("field-recorder"), { http: true });
  assert.equal(cam.checked, 1);
  assert.equal(cam.total.recalls, 1);
  assert.deepEqual(cam.rows.at(-1)!.images, ["fetch3"]);
});
