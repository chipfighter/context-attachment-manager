import assert from "node:assert/strict";
import test from "node:test";
import { replayMixed } from "./eval-v20-mixed.ts";
import { followUp } from "./eval-v20-cue.ts";
import { replayReview } from "./eval-v20-upload.ts";
import { Router, type Route } from "./eval-v20-router.ts";
import type { WorkStep } from "./eval-v20-workloads.ts";

const upload:WorkStep={kind:"upload",phase:"compare",cue:"neutral",images:2,
  text:80,imageTokens:900,imageBytes:160000,targets:[]};
const text:WorkStep={kind:"text",phase:"text",cue:"edit",images:0,
  text:80,imageTokens:0,imageBytes:0,targets:[],output:32};
const compare:WorkStep={...text,phase:"compare",cue:"compare",targets:[1,0]};
const routes:Route[]=["blend","rolling","amortize","hybrid","dialogue","marginal"];

test("first release attributes only additional lost hits and subtracts removed tokens",()=>{
  const steps=[upload,text];
  const early=replayMixed(steps,"early",{message:true});
  const raw=replayMixed(steps,"early");
  const kept=replayMixed(steps,"hybrid",{message:true});
  const point=early.trace[1];
  assert.equal(point.lost,80+1800+32+36);
  assert.equal(point.saved,1800-56);
  assert.equal(raw.trace[1].lost+80,point.lost);
  assert.equal(kept.cost,early.cost);
  const warm=replayMixed([upload,{...text,cue:"compare"}],"hybrid",{message:true});
  assert.deepEqual(warm.trace[1].held,[0,1]);
  assert.equal(early.cost!-warm.cost!,19*point.lost-20*point.saved);
  const cold=replayMixed([upload,{...text,reset:true}],"early",{message:true});
  assert.equal(cold.trace[1].lost,0);
});

test("final release probe equals billing an actual extra plain turn and never changes decisions",()=>{
  for(const firstGap of [0,1800])for(const message of [true,false]){
    const opts={firstGap,message};
    const prefix=[upload,compare,compare];
    const held=replayMixed(prefix,"hybrid",opts);
    const end=replayMixed([...prefix,text],"hybrid",opts);
    assert.deepEqual(held.trace,end.trace.slice(0,-1));
    assert.ok(held.trace.at(-1)!.held.length);
    assert.equal(end.trace.at(-1)!.held.length,0);
    assert.equal(held.cost!+held.close!,end.cost);
    assert.equal(end.trace.at(-1)!.lost-end.trace.at(-1)!.saved,held.trace.at(-1)!.settlement);
  }
  assert.equal(replayMixed([upload],"early",{maxInput:100}).close,null);
});

test("three cheaper text actions can move a more expensive release to action four",()=>{
  const prefix=[upload,...Array<WorkStep>(12).fill(compare)];
  const clear=replayMixed([...prefix,text,text,text,text],"option");
  const falseCue={...text,cue:"compare" as const};
  const late=replayMixed([...prefix,falseCue,falseCue,falseCue,text],"option");
  const firstThree=(run:typeof late)=>run.rows.slice(-4,-1).reduce((n,r)=>n+r.cost!,0);
  assert.ok(firstThree(late)<firstThree(clear));
  assert.ok(late.cost!>clear.cost!);
  assert.equal(late.cost!-clear.cost!,3*(1744+19*(80+32)));
});

test("same-turn tool actions do not end first delivery, retire uploads or hide fetched copies",()=>{
  const tool={...text,sameTurn:true,cue:"neutral" as const,text:2600};
  const r=replayMixed([upload,tool,tool,text,compare,tool,text],"early",{message:true});
  assert.deepEqual(r.trace.map(t=>t.retired),[[],[],[],[0,1],[],[],[1,0]]);
  assert.equal(r.trace[3].lost-r.trace[3].saved,80+68+2*(2600+32)+56);
  assert.equal(r.total.recalls,1);
  const stacked=replayMixed([upload,{...upload,kind:"capture",images:1},text],"early",{message:true});
  assert.equal(stacked.trace[2].lost,80+1800+68+80);
});

test("only new misses after the first eligible request come from waiting",()=>{
  const tool={...text,sameTurn:true,cue:"neutral" as const,text:8200};
  const detail={...compare,prompt:"How many icons are visible?",cue:"neutral" as const};
  const steps=[upload,tool,detail,text];
  const early=replayMixed(steps,"early",{message:true});
  const absolute=replayMixed(steps,"dialogue",{message:true});
  const marginal=replayMixed(steps,"marginal",{message:true});
  assert.deepEqual(absolute.trace[2].held,[]);
  assert.deepEqual(marginal.trace[2].held,[0,1]);
  assert.equal(marginal.trace[3].lost-early.trace[2].lost,detail.text+detail.output!);
  assert.ok(marginal.cost!<early.cost!);
  assert.equal(marginal.trace[3].settlement,0);
  assert.deepEqual(replayMixed([upload,tool,text],"marginal").trace[2].held,[]);
});

test("a bounded release trades speculative extensions for a lower first rewrite cost",()=>{
  const steps=[upload,...Array<WorkStep>(10).fill({...compare,output:200}),text,text,text];
  const hybrid=replayMixed(steps,"hybrid",{message:true});
  const blend=replayMixed(steps,"blend",{message:true});
  assert.ok(hybrid.trace[1].held.length);
  const first=(r:typeof hybrid)=>r.trace.find(t=>t.changed)!;
  assert.ok(first(hybrid).lost<first(blend).lost);
  assert.ok(hybrid.rows.at(-3)!.cost!<blend.rows.at(-3)!.cost!);
  assert.ok(hybrid.total.recalls>blend.total.recalls);
});

test("isolated follow-up questions are weak evidence only with a live subject",()=>{
  const detail={...compare,prompt:"它上方有几行？",cue:"neutral" as const};
  assert.equal(followUp(detail.prompt),"detail");
  assert.equal(followUp("Which color is visible?"),"detail");
  assert.equal(followUp("再润色一下文字。"),"work");
  assert.equal(followUp("继续"),"unknown");
  assert.equal(followUp("代码里的 `which color?`"),"unknown");
  const steps=[upload,detail,text,detail];
  const run=replayMixed(steps,"dialogue");
  assert.deepEqual(run.trace.map(t=>t.held),[[],[0,1],[],[]]);
  assert.equal(run.total.recalls,1);
  assert.equal(replayMixed(steps,"dialogue",{blind:true}).total.recalls,2);
  assert.equal(replayMixed([upload,text,detail,detail],"dialogue").total.recalls,2);
  assert.equal(replayMixed([upload,text,detail,detail],"dialogue",{copies:"any"}).total.recalls,1);
});

test("decisions exclude answers, future requests, unseen targets, cold misses and failed attempts",()=>{
  const a=[upload,compare,text,compare];
  for(const p of routes){
    const run=replayMixed(a,p);
    const b=replayMixed([upload,{...compare,phase:"text",retry:true,targets:[],output:9500,reset:true}],p);
    for(const key of ["reason","retired","held"] as const)assert.deepEqual(run.trace[1][key],b.trace[1][key]);
    const retry=replayMixed([upload,{...compare,retry:true},text,compare],p);
    assert.deepEqual(run.trace,retry.trace);
    assert.equal(retry.total.retries,1);
    const pressure=replayMixed(a,p,{maxBytes:run.rows[0].bytes!});
    assert.equal(pressure.cost,null);
    assert.equal(pressure.trace[1].held.length,0);
  }
});

test("a malformed quote cannot activate a route",()=>{
  const r=new Router();
  for(const p of routes)assert.equal(r.plan(p,compare,{input:500,reusable:501,output:12,bytes:400,
    horizon:1,prices:{fresh:20,cached:1,output:100},groups:[]}).reason,"invalid");
});

test("Codex rendering and MCP use the same router on mixed traffic and real limits",()=>{
  for(const method of ["hybrid","dialogue","marginal"] as const){
    const trial={method,seed:73021,imageTokens:700};
    const mixed=replayReview("adaptive",{...trial,mixed:true});
    assert.equal(mixed.failedAt,null);
    assert.equal(mixed.trace.length,26);
    assert.equal(mixed.trace[19].held,5);
    assert.deepEqual(mixed.trace.filter(t=>t.recall.length).map(t=>t.recall),[[4],[18,2],[2,18]]);
    const limited=replayReview("adaptive",{...trial,maxBytes:33700});
    assert.equal(limited.failedAt,null);
    assert.ok(limited.trace.every(t=>t.bytes<=33700));
  }
});
