import assert from "node:assert/strict";
import test from "node:test";
import { planRetention, type RetentionFrame } from "../../plugin/src/core/retention.ts";
import { compare, simulate, type Scene } from "./eval-v20-timing.ts";
import { groups, single } from "./eval-v20-timing-report.ts";
import { relative, replayReview } from "./eval-v20-upload.ts";

const prices={fresh:20,cached:1,output:100};
function sample(): RetentionFrame {
  return {input:2200,reusable:2200,bytes:22000,output:10,prices,horizon:4,
    groups:[0,1].map(id=>({id,start:id*1000,savedTokens:950,savedBytes:9000,
      recall:{probability:0,calls:1,input:1000,output:0}}))};
}

test("two unprofitable isolated rewrites share one cache break, not two",()=>{
  const frame=sample();
  for(const g of frame.groups) assert.deepEqual(planRetention({...frame,groups:[g]}).omit,[]);
  const both=planRetention(frame);
  assert.deepEqual(both.omit,[0,1]);
  assert.deepEqual(both.estimate,{saved:1900,immediate:-3800,future:5700,recall:0,lostHits:2200,input:300,bytes:4000});
  assert.equal(planRetention({...frame,horizon:1}).reason,"keep");
  assert.equal(planRetention({...frame,horizon:1,reusable:0}).estimate?.saved,38000);
  frame.groups[1].recall.probability=1;
  assert.equal(planRetention(frame).reason,"keep");
  frame.groups[1].recall.probability=0.08;
  assert.equal(planRetention(frame).reason,"cost");
  frame.groups[1].recall.calls=2;
  assert.equal(planRetention(frame).reason,"keep");
});

test("hard ceilings can force an expensive rewrite, never excuse a missing first send",()=>{
  const frame={...sample(),horizon:1};
  assert.equal(planRetention({...frame,maxInput:2200,maxBytes:22000}).reason,"keep");
  const forced=planRetention({...frame,maxBytes:21999});
  assert.equal(forced.reason,"capacity");
  assert.ok(forced.estimate!.saved<0);
  assert.equal(planRetention({...frame,maxInput:299}).reason,"infeasible");
  assert.equal(planRetention({...frame,groups:[],maxInput:2199}).reason,"infeasible");
  const tier={prices:{fresh:40,cached:2,output:150},above:2200};
  assert.equal(planRetention({...frame,wholeTier:tier,output:200}).reason,"keep");
  const lower=planRetention({...frame,wholeTier:{...tier,above:2199},output:200});
  assert.equal(lower.reason,"cost");
  assert.equal(lower.estimate?.saved,8400);
});

test("reject unpriced or overlapping alternatives and inconsistent counters",()=>{
  const f=sample();
  for(const bad of [{bytes:NaN},{reusable:2201},{prices:{...prices,cached:Infinity}},{horizon:0},
    {groups:[f.groups[0],f.groups[0]]},{groups:[f.groups[0],{...f.groups[1],start:900}]},
    {groups:[{...f.groups[0],recall:{...f.groups[0].recall,probability:2}}]}]){
    assert.equal(planRetention({...f,...bad}).reason,"invalid");
  }
});

test("decisions cannot see the next visual question, a future boundary, or the task end",()=>{
  const scene:Scene={steps:single(300,1),rates:relative};
  const first=simulate(scene,"adaptive").decisions[0];
  for(const look of [[],[1],[2,4,8]]){
    const result=simulate({...scene,steps:single(300,10,look),compact:{at:[6],keep:1}},"adaptive");
    assert.deepEqual(result.decisions[0],first);
  }
  const forced={...scene,context:1650};
  assert.equal(compare(forced,"adaptive","native").final,null);
  const pair=compare(forced,"adaptive","early");
  assert.equal(pair.b.failure,null);
  assert.equal(pair.b.changes[0].forced,true);
  for(const guard of ["fixed","active","manual","incomplete","unrecoverable"] as const){
    const result=simulate({...forced,steps:[{...forced.steps[0],guard},forced.steps[1]]},"adaptive");
    assert.equal(result.failure,"context");
    assert.equal(result.changes.length,0);
  }
});

test("cold miss or retry does not create a removal opportunity, successful compaction can",()=>{
  const scene:Scene={steps:single(300,4),rates:relative};
  assert.equal(simulate({...scene,coldAt:1,retryAt:2},"adaptive").changes.length,0);
  const compact={at:[3],keep:1};
  assert.equal(simulate({...scene,compact:{...compact,interrupt:3}},"adaptive").changes.length,0);
  assert.deepEqual(simulate({...scene,compact},"adaptive").changes.map(c=>c.step),[3]);
});

test("an economic decision may not turn a viable incremental send into an oversize replay",()=>{
  const scene:Scene={steps:groups(4,1),rates:relative,incremental:true,bytes:18000,
    forecast:{horizon:30,probability:0}};
  const possible=simulate(scene,"adaptive");
  assert.equal(possible.failure,null);
  assert.equal(possible.changes.length,0);
  assert.ok(simulate({...scene,bytes:undefined},"adaptive").changes.length>0);
});

test("a future failed delivery cannot influence the first send and a retry cannot claim success",()=>{
  const scene:Scene={steps:single(300,1),incremental:true,bytes:17700,rates:relative};
  const first=simulate(scene,"adaptive");
  const retry=simulate({...scene,retryAt:1},"adaptive");
  assert.equal(first.failure,null);
  assert.equal(retry.failure,"bytes");
  assert.equal(retry.rows[1].status,"failed");
  assert.equal(retry.rows[1].input,first.rows[1].input);
  assert.equal(retry.rows[1].bytes,first.rows[1].bytes);
});

test("screen forecasts price only complete oldest waves and never sacrifice the working set",()=>{
  for(const rates of [relative,undefined]){
    const steps=groups(30,1);
    const result=simulate({steps,screenshots:true,rates,forecast:{horizon:30,probability:0}},"adaptive");
    assert.deepEqual(result.changes.map(c=>[c.step,c.groups[0],c.groups.length]),[[14,0,10],[24,10,10]]);
    const blocked=simulate({steps,screenshots:true,rates,bytes:185000},"adaptive");
    assert.equal(blocked.failure,"bytes");
    assert.equal(blocked.changes.length,0);
  }
});

test("a later expanding placeholder or expensive hot original need not block an earlier eviction",()=>{
  const f=sample();
  const [a,b]=f.groups;
  const large={...b,savedBytes:-100,savedTokens:-100};
  const result=planRetention({...f,input:1300,reusable:1300,bytes:1400,maxInput:400,maxBytes:500,
    groups:[{...a,savedBytes:950},large]});
  assert.equal(result.reason,"capacity");
  assert.deepEqual(result.omit,[0]);
  const hot={...b,recall:{...b.recall,probability:1,output:200}};
  assert.deepEqual(planRetention({...f,reusable:0,groups:[a,hot]}).omit,[0]);
  const mixed=[[0,1000,100],[1050,-30,900],[1150,-80,90]];
  const bounded=planRetention({...f,reusable:0,input:1300,bytes:1400,maxInput:350,maxBytes:420,
    groups:mixed.map(([start,savedTokens,savedBytes],id)=>({id,start,savedTokens,savedBytes,recall:a.recall}))});
  assert.deepEqual(bounded.omit,[0,1]);
});

test("real Codex rewrite + MCP on fixed history. Retention changes calls, not permissions or order",()=>{
  const scene={seed:4411,imageTokens:700,textRun:false};
  const early=replayReview("early",scene), adaptive=replayReview("adaptive",scene);
  assert.deepEqual(early.trace.filter(t=>t.recall.length).map(t=>t.recall),[[2],[7,6]]);
  assert.equal(adaptive.total.recalls,0);
  for(const run of [adaptive,early]) assert.equal(run.failedAt,null);
  const tight={...scene,maxBytes:33700};
  assert.equal(replayReview("adaptive",{...tight,reserve:false}).failedAt,13);
  const safe=replayReview("adaptive",tight);
  assert.equal(safe.failedAt,null);
  assert.ok(safe.trace.some(t=>t.reason==="reserve"));
  assert.deepEqual(safe.trace.flatMap(t=>t.recall),[2,6]);
  for(const [i,row] of safe.trace.entries()) {
    assert.ok(row.bytes<=tight.maxBytes);
    if(i>0)assert.ok(safe.trace[i-1].removed.every(n=>row.removed.includes(n)));
  }
  assert.equal(replayReview("adaptive",{...scene,maxBytes:500}).failedAt,1);
});
