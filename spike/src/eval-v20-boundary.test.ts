import assert from "node:assert/strict";
import test from "node:test";
import { protectPrefix, type Admissions } from "./eval-v20-boundary.ts";
import { replayMixed } from "./eval-v20-mixed.ts";
import type { WorkStep } from "./eval-v20-workloads.ts";

const upload:WorkStep={kind:"upload",phase:"compare",cue:"neutral",images:2,
  text:80,imageTokens:900,imageBytes:160000,targets:[]};
const text:WorkStep={kind:"text",phase:"text",cue:"edit",images:0,
  text:80,imageTokens:0,imageBytes:0,targets:[],output:32};
const tool:WorkStep={...text,sameTurn:true,cue:"neutral",text:8200};
const prompt:WorkStep={...text,cue:"compare",phase:"compare",prompt:"What color is the screenshot border?",targets:[1]};
const ws={message:true,incremental:true};

test("postponing an upload cannot earn admission, and a previous durable edit removes any protection",()=>{
  const g={id:10,start:7100,savedTokens:1800,savedBytes:300000,
    recall:{calls:1,probability:0,input:960,output:60}};
  const frame={input:22500,reusable:22400,output:80,bytes:500000,horizon:1,groups:[g],
    prices:{fresh:20,cached:1,output:100}};
  const plan=(prior:Admissions,reusable:number,ceiling?:number)=>
    protectPrefix("window",{...frame,reusable,maxBytes:ceiling},prior,[10],{tokens:3000,bytes:80000},32000,1100);
  const start={through:-1};
  const initial=plan(start,22400);
  assert.equal(initial.reason,"anchor");
  assert.deepEqual(plan(initial.next,22400).omit,[]);
  assert.deepEqual(plan(initial.next,7000).omit,[10]);
  const cheap=plan(start,8900);
  assert.deepEqual(plan(cheap.next,22400).omit,[10]);
  const pressure=plan(initial.next,22400,530000);
  assert.equal(pressure.reason,"pressure");
  assert.deepEqual(pressure.omit,[10]);
  assert.deepEqual(plan(pressure.next,22400).omit,[10]);
  assert.deepEqual(protectPrefix("window",frame,start,[10],{tokens:0,bytes:0}).omit,[10]);
});

test("a WS delta cannot remove an old upload when a large tool result arrives",()=>{
  const steps=[upload,tool,prompt,tool,text];
  const http=replayMixed(steps,"marginal",{message:true,maxInput:25300});
  const frozen=replayMixed(steps,"marginal",{...ws,maxInput:25300});
  assert.equal(http.failure,null);
  assert.deepEqual(http.trace[3].retired,[0,1]);
  assert.equal(frozen.trace[3].reason,"append");
  assert.deepEqual(frozen.trace[3].held,[0,1]);
  assert.deepEqual(frozen.failure,{at:3,kind:"request",limit:"input"});
  assert.equal(frozen.cost,null);
  for(const policy of ["reserve","window"] as const){
    const guarded=replayMixed(steps,policy,{...ws,maxInput:25300});
    assert.equal(guarded.failure,null);
    assert.equal(guarded.trace[2].reason,policy==="reserve"?"pressure":"exit");
    assert.deepEqual(guarded.trace[2].missing,[1]);
    assert.ok(guarded.wire.deltas>=3);
  }
});

test("a broad inspection command is different from a brief question before a linked tool burst",()=>{
  const open={...text,prompt:"Look at the chart and investigate the layout.",cue:"compare" as const};
  const steps=[upload,open,tool,tool,text];
  const before=replayMixed(steps,"boundary",ws);
  const after=replayMixed(steps,"window",ws);
  assert.equal(before.trace[2].reason,"append");
  assert.equal(after.trace[1].reason,"turn");
  assert.deepEqual(after.trace[1].retired,[0,1]);
  assert.ok(before.trace[4].lost-after.trace[1].lost>=2*tool.text);
  assert.ok(after.cost!<before.cost!);
  const short=replayMixed([upload,prompt],"window",ws);
  assert.deepEqual(short.trace[1].held,[0,1]);
  assert.equal(short.total.recalls,0);
});

test("compaction is billed, resets only after success, and reopens the requested identities",()=>{
  const steps=[upload,tool,text,{...tool,text:6700},{...prompt,targets:[1,0]}];
  const settings={...ws,compactAt:20500};
  const done=replayMixed(steps,"window",settings);
  assert.equal(done.failure,null);
  assert.equal(done.trace[2].reason,"anchor");
  assert.equal(done.trace[3].reason,"append");
  assert.equal(done.releasedAtSummary,1);
  assert.equal(done.total.compactions,1);
  assert.equal(done.rows.find(r=>r.kind==="compact")!.output,512);
  assert.equal(done.rows.find(r=>r.step===4 && r.kind==="request")!.cached,7100);
  assert.deepEqual(done.trace[4].missing,[1,0]);
  const failed=replayMixed(steps,"window",{...settings,interruptAt:4});
  assert.equal(failed.releasedAtSummary,0);
  assert.equal(failed.total.incomplete,1);
  assert.deepEqual(failed.trace[4].held,[0,1]);
  const native=replayMixed(steps,"native",settings);
  const reopen=replayMixed(steps,"native",{...settings,reopen:true});
  assert.equal(native.total.recalls,0);
  assert.deepEqual(reopen.trace[4].missing,[1,0]);
  const blocked=replayMixed(steps,"early",{...settings,compactAt:16500,maxInput:17290});
  assert.deepEqual(blocked.failure,{at:2,kind:"compact",limit:"input"});
  assert.equal(blocked.cost,null);
});

test("the raw ingress can fail while the rewritten upstream would fit",()=>{
  const steps=[upload,text,upload,text];
  const sent=replayMixed(steps,"window",{...ws,maxBytes:400000});
  const blocked=replayMixed(steps,"window",{...ws,ingress:400000});
  assert.equal(sent.failure,null);
  assert.ok(sent.wire.peakIngress>sent.wire.peakWire);
  assert.equal(blocked.failure?.limit,"ingress");
  assert.equal(blocked.cost,null);
  assert.equal(replayMixed(steps,"native",{...ws,ingress:400000}).failure,null);
});

test("a hypothetical single screenshot exception never leaks to another turn or a multi-frame action",()=>{
  const screen:WorkStep={...upload,images:1,kind:"capture",cue:"capture",phase:"capture"};
  const ask={...prompt,targets:[0]};
  const steps=[text,screen,ask,ask];
  const opts={...ws,singleFrame:true};
  const single=replayMixed(steps,"window",opts);
  assert.deepEqual(single.trace[2].held,[0]);
  assert.deepEqual(single.trace[3].missing,[0]);
  assert.deepEqual(replayMixed(steps,"window",ws).trace[2].missing,[0]);
  assert.deepEqual(replayMixed([text,screen,screen,ask],"window",opts).trace[3].missing,[0]);
});

test("no future delivery, compact, retry or output can change the first decision",()=>{
  const steps=[upload,tool,prompt];
  const opts={...ws,compactAt:22000};
  const a=replayMixed(steps,"window",opts);
  const b=replayMixed([upload,tool,{...prompt,targets:[],retry:true,reset:true,output:4000},tool,text],"window",opts);
  assert.equal(a.trace[2].reason,b.trace[2].reason);
  assert.deepEqual(a.trace[2].held,b.trace[2].held);
  assert.equal(b.total.retries,1);
});
