import assert from "node:assert/strict";
import test from "node:test";
import { replayMixed } from "./eval-v20-mixed.ts";
import { deferBounded } from "./eval-v20-wire-policy.ts";
import type { WorkStep } from "./eval-v20-workloads.ts";

const text:WorkStep={kind:"text",phase:"text",cue:"edit",images:0,text:80,
  imageTokens:0,imageBytes:0,targets:[],output:32,prompt:"Write a short message."};
const frame:WorkStep={...text,kind:"capture",phase:"capture",cue:"capture",images:1,
  imageTokens:900,imageBytes:32000,prompt:"Load preview."};
const ask:WorkStep={...text,cue:"neutral",phase:"compare",targets:[0],prompt:"What color is it?"};
const ws={incremental:true,message:true};

test("delayed rollover takes complete waves, full replay catches up, extra bytes have a hard stop",()=>{
  const frames=Array<WorkStep>(25).fill({...frame,imageBytes:36000});
  const delayed=replayMixed(frames,"window",{...ws,defer:deferBounded});
  const first=delayed.trace.filter(t=>t.retired.length);
  assert.deepEqual(first.map(t=>[t.step,t.retired.length]),[[24,20]]);
  const drop=replayMixed(frames.map((s,i)=>i===17?{...s,reset:true}:s),"window",{...ws,defer:deferBounded});
  assert.deepEqual(drop.trace[17].retired,Array.from({length:10},(_,i)=>i));
  assert.equal(drop.rows[17].cached,0);
  const extra={active:15,retiring:10,replayBytes:600000,extraUrlBytes:512*1024};
  assert.ok(deferBounded(extra));
  assert.equal(deferBounded({...extra,extraUrlBytes:extra.extraUrlBytes+1}),false);
  assert.equal(deferBounded({...extra,active:25}),false);
  assert.equal(deferBounded({...extra,retiring:11}),false);
});

test("scaled ingress credit cannot rescue an explicit limit, raw WS frames, large tool text or first sends",()=>{
  const many=Array<WorkStep>(27).fill(frame);
  const scaled={historyBudget:610000};
  assert.equal(replayMixed(many,"window",scaled).failure,null);
  assert.equal(replayMixed(many,"early",scaled).failure?.limit,"ingress");
  assert.equal(replayMixed(many,"window",{...scaled,ingress:610000}).failure?.limit,"ingress");
  assert.equal(replayMixed(many,"window",{...scaled,incremental:true}).failure?.limit,"ingress");
  assert.equal(replayMixed([{...frame,imageBytes:620000}],"window",scaled).failure?.limit,"ingress");
  assert.equal(replayMixed(many.concat({...text,text:170000}),"window",scaled).failure?.limit,"ingress");
  assert.equal(replayMixed([...many,...many],"window",scaled).failure?.limit,"ingress");
});

test("the screenshot experiment allows two consecutive questions and ends on an edit or frame change",()=>{
  const opts={...ws,followFrame:true,marginalFrame:true};
  const pair=replayMixed([text,frame,ask,ask,ask],"window",opts);
  assert.deepEqual(pair.trace.map(t=>t.held),[[],[],[0],[0],[]]);
  assert.deepEqual(pair.trace.at(-1)!.missing,[0]);
  const interrupted=replayMixed([text,frame,text,ask],"window",opts);
  assert.deepEqual(interrupted.trace.at(-1)!.missing,[0]);
  const multiple=replayMixed([text,frame,frame,ask],"window",opts);
  assert.deepEqual(multiple.trace.at(-1)!.missing,[0]);
  const blind=replayMixed([text,frame,{...ask,targets:[]}],"window",opts);
  assert.deepEqual(blind.trace[2].held,pair.trace[2].held);
  assert.equal(replayMixed([text,frame,ask],"window",ws).total.recalls,1);
});

test("a large earlier tool response can influence the quote but not permission or capacity",()=>{
  const steps=[text,frame,{...text,text:4500,sameTurn:true},ask];
  const opts={...ws,followFrame:true};
  const absolute=replayMixed(steps,"window",opts);
  const marginal=replayMixed(steps,"window",{...opts,marginalFrame:true});
  assert.equal(absolute.total.recalls,1);
  assert.equal(marginal.total.recalls,0);
  const small=replayMixed(steps,"window",{...opts,marginalFrame:true,maxInput:14000});
  assert.deepEqual(small.trace.at(-1)!.held,[]);
});
