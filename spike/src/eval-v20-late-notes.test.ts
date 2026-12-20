import assert from "node:assert/strict";
import test from "node:test";
import { lateNotes, work } from "./eval-v20-late-notes.ts";

test("a final range note preserves the cached logs without changing stop or subsequent image lookup",async()=>{
  const run=await lateNotes(work.find(j=>j.range)!);
  const {native,refresh,confirmed}=run;
  assert(native.firstOver);
  assert.equal(confirmed.firstOver,null);
  assert.deepEqual(refresh.stop,confirmed.stop);
  const writing=(arm:typeof refresh)=>arm.rows.find(r=>r.label==="write")!;
  assert.equal(writing(refresh).first,"s1");
  assert.equal(writing(confirmed).first,"s9");
  assert(confirmed.write.uncached<refresh.write.uncached);
  assert(confirmed.release.cost<refresh.release.cost);
  assert.equal(confirmed.rows.find(r=>r.label==="recall")!.images,1);
  assert.equal(confirmed.rows.at(-1)!.images,0);
});

test("ordinary follow-ups without confirmed pressure match the control through release",async()=>{
  const {native,refresh,confirmed}=await lateNotes(work.find(j=>j.name==="ordinary")!);
  assert.equal(native.firstOver,null);
  assert.equal(confirmed.retired,0);
  assert.deepEqual(confirmed,refresh);
});
