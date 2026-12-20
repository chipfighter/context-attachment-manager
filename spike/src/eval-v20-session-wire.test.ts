import assert from "node:assert/strict";
import test from "node:test";
import { sessions, sessionWire } from "./eval-v20-session-wire.ts";
import { switchWire } from "./eval-v20-switch-wire.ts";

test("each long session retains earlier turns, verifies evidence, and charges every tool round trip", async () => {
  for (const [job, http, profile] of [[sessions[0], false, "hot"], [sessions[1], true, "missing"]] as const) {
    const { native, cam, turns, withdrawn } = await sessionWire(job, { http, profile });
    const tools = [job, ...job.followups.map(f => f.work)].flatMap(w => w?.steps ?? []);
    const shots = tools.filter(s => s.call.name === "screenshot").map(s => s.call.call_id);
    assert.equal(native.total.requests, turns + tools.length);
    assert.deepEqual(native.rows.at(-1)!.images, shots);
    assert.equal(native.total.recalls, 0);
    assert.equal(cam.total.requests, native.total.requests + cam.total.recalls);
    assert.equal(withdrawn.length, 1);
    assert.deepEqual(cam.rows.find(r => r.turn === withdrawn[0])!.images, []);
    for (const arm of [native, cam]) {
      const { rows, total } = arm;
      assert.equal(arm.checked, 3);
      assert.equal(arm.checkedLogs, 1);
      assert.equal(new Set(rows.map(r => r.turn)).size, turns);
      assert.equal(total.reported, profile === "missing" ? 0 : rows.length);
      assert.equal(total.cost, rows.reduce((sum, r) => sum + 20 * r.input - 19 * r.cached + 100 * r.output, 0));
      assert.equal(total.bytes, rows.reduce((sum, r) => sum + r.encoded, 0));
      assert.equal(total.recalls, rows.filter(r => r.label === "recall").length);
      assert.deepEqual(rows.filter(r => /^[st]\d+$/.test(r.label)).map(r => r.label), tools.map(s => s.call.call_id));
      for (const row of rows) {
        assert.equal(row.full, http || row.label === "start" || row.label === row.turn);
        if (shots.includes(row.label)) assert(row.images.includes(row.label));
        if (row.logRefs) assert(!row.logRefs.includes(row.label));
      }
    }
  }
});

test("a later batch can still be fetched after a Code Mode copy reserved an image number", async () => {
  const job=sessions[1];
  // A short pause can legitimately keep the second batch. Force expiry
  // here so both calls must actually resolve their original occurrences.
  const { cam } = await sessionWire({...job,followups:job.followups.map((f,i)=>
    i===9?{...f,pauseMs:31*60_000}:f)}, { profile: "cold" });
  assert.equal(cam.total.cached, 0);
  assert.equal(cam.total.cost, cam.total.allCold);
  const copies = cam.rows.filter(r => r.label === "recall").flatMap(r => r.images.filter(id => id.startsWith("fetch")));
  assert(copies.includes("fetch6") && copies.includes("fetch10"));
  assert.equal(cam.total.recalls, copies.length + cam.logReads);
});

test("a new group earns its own stay after an earlier image and log lookup",async()=>{
  for(const http of [false,true]){
    const {cam}=await sessionWire(sessions[1],{http,profile:"hot"});
    const at=(label:string)=>cam.rows.find(r=>r.label===label)!;
    assert.equal(cam.logReads,1);
    assert.deepEqual(at("follow6").logRefs,["t2"]);
    assert.deepEqual(at("follow10").images,["s4","s5"]);
    assert.deepEqual(at("follow15").images,[]);
    assert(!cam.rows.some(r=>r.logRefs?.includes("t1")),"pre-image text must remain untouched");
    assert(!cam.rows.some(r=>r.images.includes("fetch10")));
  }
});

test("WS keeps the earlier rewrite position when a new batch arrives via delta",async()=>{
  const {cam}=await sessionWire(sessions[0],{profile:"hot"});
  const transition=cam.rows.find(r=>r.label==="follow7")!;
  assert.equal(transition.firstChange,"s1");
  assert.deepEqual(transition.logRefs,["t1","t2","t3"]);
  assert.deepEqual(transition.images,["s3","s4"]);
  assert.deepEqual(cam.rows.find(r=>r.label==="follow9")!.images,[]);
  assert.equal(cam.checked,3);
});

test("without usage or log access a confirmed WS overlap expires once, with all text intact",async()=>{
  const {cam}=await sessionWire(sessions[0],{profile:"missing",noReader:true});
  assert.equal(cam.logs,0);
  assert.equal(cam.logReads,0);
  const before=cam.rows.find(r=>r.label==="follow7")!;
  assert.deepEqual(before.images,["s1","s2","s3","s4"]);
  assert.equal(before.firstChange,"append");
  const exit=cam.rows.find(r=>r.label==="follow9")!;
  assert.deepEqual(exit.images,[]);
  assert.equal(exit.firstChange,"s1");
  assert(cam.rows.slice(cam.rows.indexOf(exit)).every(r=>!r.images.some(id=>/^s[1-4]$/.test(id))));
});

test("a recent review keeps the original available if the user stops or immediately checks again",async()=>{
  const job=sessions[0], options={profile:"hot" as const,noReader:true};
  const {cam}=await sessionWire(job,options);
  assert.equal(cam.logs,0);
  assert.equal(cam.logReads,0);
  const at=(label:string)=>cam.rows.find(r=>r.label===label)!;
  assert.deepEqual(at("follow4").images,["s1","s2"]);
  assert.equal(at("follow5").firstChange,"append");
  assert.deepEqual(at("follow5").images,["s1","s2"]);
  assert.deepEqual(at("follow7").images,["s1","s2","s3","s4"]);
  assert.equal(at("follow9").firstChange,"s1");
  assert.deepEqual(at("follow9").images,[]);
  assert(at("follow5").cost<at("follow9").cost);
  // Use the same history up to the decision, then stop or go directly
  // back to an original. Neither future is available at decision time.
  const followups=job.followups.slice(0,5);
  const stopped=await sessionWire({...job,followups},options);
  const again=await sessionWire({...job,followups:[...followups,job.followups[3]]},options);
  const past=cam.rows.slice(0,cam.rows.indexOf(at("follow5"))+1);
  assert.deepEqual(stopped.cam.rows,past);
  assert.deepEqual(again.cam.rows.slice(0,past.length),past);
  assert.equal(again.cam.checked,2);
  assert.deepEqual(again.cam.rows.at(-1)!.images,["s1","s2"]);
  assert.equal(again.cam.total.recalls,0);
  const cold=await sessionWire(job,{...options,profile:"ttl2"});
  assert.deepEqual(cold.cam.rows.find(r=>r.label==="follow5")!.images,["s1","s2"]);
});

test("a later affordable cut still limits the final withdrawal without a reader",async()=>{
  for(const http of [false,true]) {
    const {cam}=await sessionWire(sessions[1],{http,profile:"hot",noReader:true});
    const at=(label:string)=>cam.rows.find(r=>r.label===label)!;
    assert(at("follow7").images.includes("s1"));
    assert.equal(at("follow11").firstChange,"s4");
    assert.equal(at("follow15").firstChange,"s6");
    assert.deepEqual(at("follow15").images,[]);
    assert.equal(cam.checked,3);
    assert.equal(cam.logReads,0);
  }
});

test("an explicit visual check after a pause avoids the immediate no-reader round trip",async()=>{
  for(const http of [false,true]){
    const {cam}=await sessionWire(sessions[1],{profile:"missing",http,noReader:true});
    assert.equal(cam.checkedLogs,1);
    assert.equal(cam.checked,3);
    assert.equal(cam.logs,0);
    const checks=cam.rows.filter(r=>r.turn==="follow6");
    assert.equal(checks.length,1);
    assert(checks[0].images.includes("s1"));
    assert(!cam.rows.find(r=>r.label==="follow8")!.images.includes("s1"));
  }
});

test("a tight follow-up retrieves the exact middle line over both transports and rejects a wrong answer", async () => {
  const lookup = { callId: "t1", line: 176 };
  const answer = "reel=A take=173 sample_rate=48000 frames=1173 audio_channels=2";
  const followup = { prompt: "Quote export row 173.", lookup, answer };
  const job = { ...sessions[1], followups: [followup] };
  for (const http of [true, false]) {
    // Fit native history and both first deliveries, leaving no room for
    // the CAM header on the next full replay unless the log is paged.
    const options = { http, explicit: !http };
    const wide = await switchWire(job, options);
    const capacity = Math.max(...wide.native.rows.map(r => r.decoded), wide.cam.rows[1].decoded);
    const { native, cam } = await switchWire(job, { ...options, capacity });
    assert.equal(native.checkedLogs, 1);
    assert.equal(native.total.recalls, 0);
    assert.equal(cam.checkedLogs, 1);
    assert.equal(cam.total.recalls, 1);
    assert.deepEqual(cam.rows[2].logRefs, ["t1"]);
    assert.equal(cam.rows.at(-1)!.label, "recall");
    assert.equal(cam.rows.at(-1)!.full, http);
  }
  await assert.rejects(switchWire({ ...job, followups: [{ ...followup, answer: "wrong line" }] }), assert.AssertionError);
});
