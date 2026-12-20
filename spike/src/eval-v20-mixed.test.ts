import assert from "node:assert/strict";
import test from "node:test";
import { replayMixed, type Policy } from "./eval-v20-mixed.ts";
import { oneMore, Predictor, type Method } from "./eval-v20-predict.ts";
import { replayReview } from "./eval-v20-upload.ts";
import { workloads, type WorkStep } from "./eval-v20-workloads.ts";

const methods: Method[]=["decay","switch","locality","transition","option"];
const policies:Policy[]=["early","visual","streak",...methods];
const upload:WorkStep={kind:"upload",phase:"compare",cue:"neutral",targets:[],images:2,
  imageTokens:900,imageBytes:300000,text:80};
const edit:WorkStep={kind:"text",phase:"text",cue:"edit",targets:[],images:0,imageTokens:0,imageBytes:0,text:80};
const compare:WorkStep={...edit,phase:"compare",cue:"compare",targets:[1,0]};

test("the price of waiting agrees with explicitly billing both requests",()=>{
  for(const reusable of [200,1200,1500]) {
    const last={id:4,start:500,savedTokens:850,savedBytes:20000,
      recall:{probability:0.8,calls:1,input:1000,output:60}};
    const frame={input:1700,bytes:30000,reusable,output:32,horizon:1,
      prices:{fresh:20,cached:1,output:100},groups:[last]};
    const charge=(input:number,hits:number)=>20*input-19*hits;
    const early=charge(850,Math.min(reusable,500))+charge(982,882);
    const late=charge(1700,reusable)+charge(982,500);
    assert.equal(oneMore(frame).risk,late-early);
    assert.deepEqual(oneMore(frame).omit,reusable===200?[4]:[]);
    assert.deepEqual(oneMore({...frame,maxBytes:29999}).omit,[4]);
    assert.deepEqual(oneMore({...frame,maxInput:1699}).omit,[4]);
    assert.deepEqual(oneMore({...frame,output:5000}).omit,[4]);
  }
});

test("weak cues decay, observations belong to one session and forecasts are read-only",()=>{
  const p=new Predictor(), other=new Predictor();
  const blank={...edit,cue:"neutral" as const};
  p.commit(upload,[]);
  assert.equal(p.forecast("option",blank).defer,false);
  for(let i=0;i<10;i++)p.commit(compare,[]);
  for(let i=0;i<10;i++)other.commit(edit,[]);
  for(const m of methods){
    const before=p.forecast(m,blank);
    assert.deepEqual(before,p.forecast(m,blank));
    assert.notDeepEqual(before,other.forecast(m,blank));
  }
  assert.equal(p.forecast("option",blank).defer,true);
  p.commit(edit,[]);
  assert.equal(p.forecast("option",blank).defer,false);
  assert.equal(p.forecast("option",upload).defer,false);
  p.commit(blank,[1,0]);
  assert.ok(p.repeated([1,0]) && !p.repeated([0,1]) && !other.repeated([1,0]));
  for(let i=0;i<4;i++)p.commit(edit,[]);
  assert.equal(p.repeated([1,0]),false);
});

test("fork decisions do not depend on the first different target or on the future",()=>{
  const logs=workloads("holdout");
  for(const a of logs.filter(w=>w.family==="fork-compare")){
    const b=logs.find(w=>w.family==="fork-text"&&a.seed===w.seed)!;
    const end=a.steps.findIndex(s=>s.targets.length)+1;
    for(const p of policies){
      const left=replayMixed(a.steps,p,{copies:"repeat"});
      const right=replayMixed(b.steps.slice(0,end),p,{copies:"repeat"});
      const decisions=(r:typeof left)=>r.trace.slice(0,end).map(({held,retired,reason})=>({held,retired,reason}));
      assert.deepEqual(decisions(left),decisions(right));
      assert.deepEqual(left.rows.filter(r=>r.step<end && r.kind==="request").map(r=>[r.input,r.cached,r.bytes]),
        right.rows.map(r=>[r.input,r.cached,r.bytes]));
    }
  }
});

test("cold reconnect and retry do not advance an expert or change a request",()=>{
  const steps=[upload,compare,compare,edit,compare,compare,compare,compare];
  for(const p of policies) {
    const base=replayMixed(steps,p,{copies:"repeat"});
    const retry=replayMixed(steps.map((s,i)=>i===4?{...s,retry:true,reset:true}:s),p,{copies:"repeat"});
    assert.deepEqual(retry.trace,base.trace);
    const attempts=retry.rows.filter(r=>r.step===4 && r.kind==="request");
    assert.deepEqual(attempts.map(r=>[r.status,r.retry,r.cached]),[["failed",false,0],["completed",true,0]]);
    assert.equal(attempts[0].bytes,attempts[1].bytes);
    assert.equal(retry.total.requests,base.total.requests+1);
    assert.ok(retry.cost!>base.cost!);
  }
});

test("a repeat grant is decided when fetched and a later hold is not another fetch",()=>{
  const steps=[upload,edit,...Array<WorkStep>(8).fill(compare),edit,compare];
  const base=replayMixed(steps,"option");
  const guarded=replayMixed(steps,"option",{copies:"repeat"});
  assert.equal(base.total.recalls,9);
  assert.deepEqual(guarded.trace.filter(t=>t.missing.length).map(t=>t.step),[2,3,11]);
  assert.deepEqual(guarded.trace[9].held,[1,0]);
  assert.deepEqual(guarded.trace[10].held,[]);
  assert.equal(replayMixed(steps,"option",{copies:"repeat",uses:1}).total.recalls,1);
  assert.equal(replayMixed(steps,"option",{copies:"any",uses:1}).total.recalls,1);
  const history={copies:"repeat",blind:true} as const;
  for(const uses of [0,1,2]){
    const run=replayMixed(steps,"option",{...history,uses});
    const early=replayMixed(steps,"early",{uses});
    assert.equal(run.total.recalls,uses);
    if(uses<2)assert.deepEqual(run.rows,early.rows);
    else assert.ok(run.cost!>early.cost!);
  }
});

test("a protected first send, the same-turn wave and the next turn are separate",()=>{
  const frame:WorkStep={...upload,kind:"capture",phase:"capture",cue:"capture",images:1};
  const steps=[...Array<WorkStep>(25).fill(frame),edit,compare];
  for(const p of policies){
    const replay=replayMixed(steps,p);
    assert.deepEqual(replay.trace.filter(t=>t.retired.length).map(t=>[t.step,t.retired.length]),[[14,10],[24,10],[25,5]]);
    assert.deepEqual(replay.trace[26].missing,[1,0]);
  }
});

test("an incomplete delivery has no task cost, including an oversize recall",()=>{
  const steps=[upload,edit,compare];
  const ok=replayMixed(steps,"early");
  const limit=ok.rows.at(-1)!.bytes!-1;
  const blocked=replayMixed(steps,"early",{maxBytes:limit});
  assert.deepEqual(blocked.failure,{at:2,kind:"recall",limit:"bytes"});
  assert.equal(blocked.cost,null);
  assert.equal(replayMixed(steps,"option",{maxInput:100}).cost,null);
  const constrained=replayMixed([upload,compare],"option",{maxBytes:ok.rows[0].bytes!});
  assert.deepEqual(constrained.trace[1].held,[]);
  assert.equal(constrained.cost,null);
});

test("real Responses + MCP alternate comparison, editing, 15 tool frames and ordered recalls",()=>{
  const trial={mixed:true,seed:73021,imageTokens:700,method:"option" as const};
  const option=replayReview("adaptive",trial),early=replayReview("early",trial),native=replayReview("native",trial);
  for(const run of [option,early,native])assert.equal(run.failedAt,null);
  assert.deepEqual(option.trace.slice(0,4).map(t=>t.held),[3,3,3,0]);
  assert.deepEqual(option.trace.slice(18,22).map(t=>t.held),[14,5,3,3]);
  assert.deepEqual(option.trace.filter(t=>t.recall.length).map(t=>t.recall),[[4],[18,2],[2,18]]);
  assert.deepEqual([early,option,native].map(r=>r.total.recalls),[6,3,0]);
  assert.ok(option.total.cost!<early.total.cost! && option.total.cost!>native.total.cost!);
});
