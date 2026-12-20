import assert from "node:assert/strict";
import test from "node:test";
import {balancePeak,contextAfter,priceContext,screenTrace,sharedToolBytes,worthKeeping} from "../../plugin/src/adapters/codex/screen-cache.ts";

const tools=[{type:"function",name:"inspect",parameters:{type:"object"}}];
const head={model:"model-one",instructions:"Review the screen",tools};
const user=(text:string)=>({type:"message",role:"user",content:[{type:"input_text",text}]});
const output=(call_id:string,output:unknown)=>({type:"function_call_output",call_id,output});
const shot=output("s1",[{type:"input_image",image_url:"data:image/png;base64,synthetic-only"}]);
const one=output("log1","green".repeat(2000));
const two=output("log2",[{type:"input_text",text:"日志".repeat(2000)}]);
const list=[user("Check"),shot,one,two];
const prior=screenTrace({...head,input:list});

test("the price weight falls with idle time and rises with shared work",()=>{
  assert.equal(worthKeeping(1,8191,520),false);
  assert.equal(worthKeeping(1,10000,520),true);
  assert.equal(worthKeeping(9*60_000,10000,2000),false);
  assert.equal(worthKeeping(9*60_000,100000,2000),false);
  assert.equal(worthKeeping(9*60_000,100000,2000,true),true);
  assert.equal(worthKeeping(9*60_000,200000,2000),true);
  assert.equal(worthKeeping(30*60_000,1000000,520),false);
  assert.equal(worthKeeping(-100,1000000,520),false);
});

test("inherited WS settings and a full request yield the same tool checkpoints",()=>{
  let trace=screenTrace({...head,input:list.slice(0,1)});
  for(const item of list.slice(1))trace=screenTrace({input:[item],previous_response_id:"unused"},trace);
  assert.deepEqual(trace,prior);
  const serialized=JSON.stringify(trace);
  for(const raw of ["Check","synthetic-only","green","日志","inspect","log1","model-one","unused"])
    assert(!serialized.includes(raw));
  const next=screenTrace({...head,client_metadata:{turn_id:"other"},input:[...list,user("Write.")]});
  assert.equal(sharedToolBytes(trace,next),22000);
});

test("only unchanged logs before the first differing checkpoint count",()=>{
  for(const header of [{model:"other"},{instructions:"changed"},{tools:[]}])
    assert.equal(sharedToolBytes(prior,screenTrace({...head,...header,input:list})),0);
  const compare=(...input:unknown[])=>sharedToolBytes(prior,screenTrace({...head,input}));
  assert.equal(compare(user("Other"),shot,one,two),0);
  assert.equal(compare(...list.slice(0,3),output("log2","new"),two),10000);
  assert.equal(compare({type:"additional_tools",tools},...list),0);
  assert.equal(compare(...list,{type:"additional_tools",tools}),22000);
  const extra=screenTrace({input:[output("future","unseen")]},prior);
  assert.equal(sharedToolBytes(prior,extra),22000);
  assert.equal(prior.points.length,2);
});

test("checkpoint storage stays bounded without crediting a different tail",()=>{
  const input=Array.from({length:500},(_,n)=>output("c"+n,"ok!"));
  const before=screenTrace({...head,input});
  assert.equal(before.points.length,64);
  assert.equal(sharedToolBytes(before,screenTrace({...head,input})),1500);
  const changed=input.slice();
  changed[64]=output("c64","bad");
  assert.equal(sharedToolBytes(before,screenTrace({...head,input:changed})),63*3);
});

test("the same immutable bytes protect only the suffix, regardless of who wrote them",()=>{
  const source="const exportPath = buildPath();\n".repeat(450);
  const n=Buffer.byteLength(source);
  const assistant=(text:string)=>({type:"message",role:"assistant",content:[{type:"output_text",text}]});
  for(const v of [user(source),assistant(source),output("code",source)]) {
    for(const input of [[shot,v],[v,shot]]) {
      const old=screenTrace({...head,input});
      const raw=[...input,user("brand new ".repeat(3000))];
      const now=screenTrace({...head,input:raw},undefined,old.hash);
      const part=contextAfter(raw,2,input.indexOf(shot),old,now);
      assert.equal(part.shared,input[0]===shot?n:0);
      assert.equal(part.tools,input[0]===shot&&v.type==="function_call_output"?n:0);
      assert.equal(worthKeeping(1000,part.shared,520),input[0]===shot);
      assert(!JSON.stringify(now).includes("exportPath"));
      const other=screenTrace({...head,input:raw,model:"different"},undefined,old.hash);
      assert.equal(contextAfter(raw,2,input.indexOf(shot),old,other).shared,0);
    }
  }
});

test("append beyond checkpoint 64 uses the confirmed boundary, never an edited tail",()=>{
  for(const isTool of [false,true]) {
    const text=(n:number,s:string)=>isTool?output("cmd"+n,s):user(s);
    const input=[...Array.from({length:90},(_,n)=>text(n,"ok")),shot,text(91,"x".repeat(24000))];
    const old=screenTrace({...head,input});
    const raw=[...input,text(92,"new".repeat(10000))];
    const quote=()=>contextAfter(raw,input.length,90,old,screenTrace({...head,input:raw},undefined,old.hash));
    assert.equal(quote().shared,24000);
    assert(old.points.length<=64&&old.messages.length<=64);
    raw[70]=text(70,"no");
    assert.equal(quote().shared,0);
  }
});

test("a minor excerpt cannot justify breaking a large body of unrecoverable code",()=>{
  const work={idle:100,visual:520,shared:524288,advice:"hot" as const,writing:3};
  assert(priceContext(work,8192).keep);
  assert(!priceContext(work,520000).keep);
  const history=[shot,one,two];
  const old=screenTrace({...head,input:history});
  const paid=contextAfter(history,3,0,old,old,21000);
  assert.equal(paid.shared,1000);
  assert(!worthKeeping(1,paid.shared,520));
});

test("an expensive turn, a large exposed draft or weak receipts veto smoothing",()=>{
  const run={cached:40000,uncached:45000,gap:300000};
  const q={idle:25000,advice:"hot" as const,shared:21200,tools:20000,other:1200,
    visual:1040,previous:18000,incoming:240,writing:3,run};
  assert(balancePeak(q));
  assert(!balancePeak({...q,run:undefined}));
  assert(!balancePeak({...q,run:{...run,gap:10000}}));
  assert(!balancePeak({...q,run:{...run,uncached:500}}));
  assert(!balancePeak({...q,run:{...run,cached:Number.MAX_SAFE_INTEGER}}));
  assert(!balancePeak({...q,incoming:22000}));
  assert(!balancePeak({...q,previous:7000}));
  assert(!balancePeak({...q,other:64000}));
  assert(!balancePeak({...q,writing:1}));
  assert(!balancePeak({...q,advice:"unknown"}));
});
