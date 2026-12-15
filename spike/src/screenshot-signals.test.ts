import test from "node:test";
import assert from "node:assert/strict";
import { png, rgbaPng } from "./testkit.ts";
import { visualHints, type Frame } from "./screenshot-signals.ts";

const basic = png(96, 64, () => [230,230,230]);
function frames(...changes: [number, Buffer | null][]): Frame[] {
  const altered = new Map(changes);
  return Array.from({ length: 12 }, (_, i) => ({
    id: "IMG-" + (998 + i), bytes: altered.has(i) ? altered.get(i)! : basic,
  }));
}
test("sparse colors preserve actual IDs, irrespective of position, size or hue", () => {
  const dot = png(96,64,(x,y) => x < 6 && y < 5 ? [210,22,33] : [230,230,230]);
  const bar = png(96,64,(_,y) => y > 17 ? [26,55,228] : [230,230,230]);
  const inputs = frames([1,dot], [5,bar], [9,dot]);
  const hints = visualHints(inputs);
  assert.deepEqual(hints.hues.find(h=>h.color==="red")?.ids, ["IMG-999","IMG-1007"]);
  assert.deepEqual(hints.hues.find(h=>h.color==="blue")?.ids, ["IMG-1003"]);
  assert.deepEqual(hints.changes, ["IMG-1002","IMG-1003","IMG-1004"]);
  assert.deepEqual(visualHints(inputs),hints);
});
test("a stationary accent is ignored while a second accent at a new location is discoverable", () => {
  const marked = (extra: boolean) => png(96,64,(x,y) => x < 20 || (extra && x > 80 && y > 45)
    ? [220,0,0] : [240,240,240]);
  assert.deepEqual(visualHints(frames().map((f,i)=>({...f,bytes:marked(i===6)}))).hues,
    [{color:"red",ids:["IMG-1004"]}]);
  const invisible = rgbaPng(96,64,()=>[225,42,54,0]);
  assert.deepEqual(visualHints(frames([5,invisible])).hues, []);
});
test("invalid, mismatched, excessively large or incomplete captures leave all IDs unranked", () => {
  const huge = Buffer.from(basic);
  huge.writeUInt32BE(999999,16);
  const change = png(96,64,()=>[0,255,0]);
  for (const bad of [null, Buffer.from("broken"), huge, png(64,96,()=>[255,255,255])]) {
    assert.deepEqual(visualHints(frames([3,change], [7,bad])), {changes:[],hues:[]});
  }
  const seq = frames([3,change]);
  assert.deepEqual(visualHints(seq.slice(0,4)), {changes:[],hues:[]});
  assert.deepEqual(visualHints([...seq,seq[0]]), {changes:[],hues:[]});
});
