import assert from "node:assert/strict";
import test from "node:test";
import { pilot, quote, rehearsal } from "./eval-v20-pilot.ts";
import { PilotMeter, responseLimit } from "./eval-v20-pilot-meter.ts";

test("the pilot withholds the requested row and visual answer from earlier instructions",()=>{
  const scene=pilot("sample-one");
  const prompts=[scene.prompt,...scene.followups.map(f=>f.prompt)].join("\n");
  assert.doesNotMatch(prompts,/cam_|IMG-|LOG-|红色|蓝色|橙色|绿色|render_us=/i);
  const query=scene.followups.find(f=>f.lookup)!;
  const text=scene.steps[2].result.output;
  assert.equal(text.split("\n").length,176);
  assert.equal(query.answer,text.split("\n")[116]);
  assert.notEqual(query.answer,pilot("sample-two").followups.find(f=>f.lookup)!.answer);
  assert(!scene.notes.join("").includes(query.answer));
});

test("both transports exercise one image retrieval and one log lookup without a live host",async()=>{
  for(const http of [false,true]) {
    const r=await rehearsal(http);
    assert.equal(r.turns,10);
    assert.equal(r.native.requests,15);
    assert.equal(r.cam.requests,17);
    assert(r.cam.input<r.native.input);
  }
});

test("the estimate charges only uncached input at full price",()=>{
  const low=quote(280000,254000,2000), high=quote(440000,386000,6000);
  assert.deepEqual([low.credits,high.credits],[2.435,5.165]);
  assert.deepEqual([low.usd,high.usd],[0.0974,0.2066]);
  assert.throws(()=>quote(12,13,1));
});

test("live meter counts distinct receipts, stops on each limit and rejects gaps",()=>{
  const report=(inputTokens:number,cachedInputTokens:number,outputTokens:number)=>
    ({inputTokens,cachedInputTokens,outputTokens});
  for(const last of [report(60000,0,0),report(250000,250000,0),report(100,0,3500)]){
    const m=new PilotMeter();
    m.record(1,{last,total:last});
    assert(m.stop());
  }
  const m=new PilotMeter();
  const last=report(8500,8200,30);
  for(let n=1;n<=18;n++){
    assert(!m.stop());
    const total=report(8500*n,8200*n,30*n);
    m.record(n,{last,total});
    m.record(n,{last,total});
    assert.equal(m.rows.length,n);
  }
  assert(m.stop());
  assert.equal(responseLimit(true)+responseLimit(false),36);
  assert(!m.stop(responseLimit(true)));
  assert(m.stop(responseLimit(false)));
  assert.throws(()=>m.record(19,{last,total:report(170000,164000,600)}));
  assert.equal(m.total().requests,18);
});
