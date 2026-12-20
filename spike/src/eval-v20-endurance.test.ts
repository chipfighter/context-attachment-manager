import assert from "node:assert/strict";
import test from "node:test";
import { endurance } from "./eval-v20-endurance.ts";

test("a hundred-step course review survives repeated replays, same-turn fetches and a later return",async()=>{
  const {native,cam}=await endurance(false);
  assert.equal(native.rejected,"s11");
  assert.equal(native.estimates,null);
  assert.equal(cam.accepted,112);
  assert.equal(cam.reconnects,15);
  assert.equal(cam.shots,84);
  assert.equal(cam.logs,21);
  assert.equal(cam.recalls,3);
  assert.deepEqual(cam.rows.filter(r=>r.name.startsWith("fetch")).map(r=>r.images),[1,1,1]);
  assert.deepEqual(cam.rows.filter(r=>["write","review","finish"].includes(r.name)).map(r=>r.images),[0,0,0]);
  assert(cam.peakClient>cam.limit);
  assert(cam.peakDecoded<=cam.limit);
});
