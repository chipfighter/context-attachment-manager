import assert from "node:assert/strict";
import test from "node:test";
import { observer, type CacheUsage, type Stamp } from "../../plugin/src/core/cache-feedback.ts";
import { inputChange, sample, stampOf } from "../../plugin/src/adapters/codex/cache-samples.ts";
import { balancePeak, riskBudget, worthKeeping } from "../../plugin/src/adapters/codex/screen-cache.ts";

function task(id:string) {
  let count=0;
  const start=(model="alpha",transport:"ws"|"http"="ws",platform="codex",dir="root",partition="trial")=>
    observer(platform,transport,dir,id,model,partition)!;
  function prepare(matches=true,delta=false,stamp?:Stamp) {
    count++;
    return start().submit(stamp??{count,digest:"s"+count,bytes:count*3000},()=>matches,delta);
  }
  function report(read:number,input=10000,matches=true,delta=false) {
    prepare(matches,delta)({inputTokens:input,cachedTokens:read});
  }
  return {start,prepare,report,check:()=>start().advise()};
}

test("only a completed verified append can train; normalize against the previous input",()=>{
  const f=task("normalized");
  f.report(0);
  f.report(9700,32000);
  assert.equal(f.check(),"unknown");
  f.report(31000,150000);
  assert.equal(f.check(),"hot");
  f.report(0,151000);
  assert.equal(f.check(),"unknown");
  f.report(0,152000);
  assert.equal(f.check(),"cold");
  f.report(151000,153000);
  assert.equal(f.check(),"unknown");
  f.report(151000,154000);
  assert.equal(f.check(),"hot");
  f.report(77000,155000);
  assert.equal(f.check(),"unknown");
});

test("cold and hot evidence is scoped to model, platform, transport, root and session",()=>{
  const f=task("isolated");
  for(let i=0;i<3;i++)f.report(0);
  assert.equal(f.check(),"cold");
  for(const other of [f.start("beta"),f.start("alpha","http"),f.start("alpha","ws","claude"),
    f.start("alpha","ws","codex","elsewhere"),f.start("alpha","ws","codex","root","new"),
    task("other-thread").start()])assert.equal(other.advise(),"unknown");
  assert.equal(observer("codex","ws","root","isolated",undefined),undefined);
  f.start("beta").submit({count:1,digest:"new",bytes:20},()=>true)({inputTokens:5000,cachedTokens:0});
  assert.equal(f.check(),"unknown","returning to a model cannot reactivate stale evidence");
});

test("missing and malformed counts break the chain without becoming zero reads",()=>{
  const inputs:(CacheUsage|undefined)[]=[undefined,{inputTokens:3100},...[NaN,Infinity,-1,0.25,4000]
    .map(cachedTokens=>({inputTokens:3100,cachedTokens}))];
  for(const [i,usage] of inputs.entries()){
    const f=task("missing-"+i);
    for(let j=0;j<3;j++)f.report(0);
    assert.equal(f.check(),"cold");
    f.prepare()(usage);
    assert.equal(f.check(),"unknown");
    f.report(0);
    f.report(0);
    assert.equal(f.check(),"unknown");
    f.report(0);
    assert.equal(f.check(),"cold");
  }
});

test("unchanged retries, smaller contexts, live deltas and unconfirmed plans are not cold samples",()=>{
  const f=task("retry");
  for(let i=0;i<4;i++)f.report(0,1000);
  assert.equal(f.check(),"unknown");
  for(let i=0;i<4;i++)f.report(0,12000,true,true);
  assert.equal(f.check(),"unknown");
  f.report(0,12001);
  f.report(0,8000);
  assert.equal(f.check(),"unknown");
  for(let i=0;i<3;i++)f.prepare(true,false,{count:30,digest:"copy",bytes:50000})({inputTokens:8000,cachedTokens:0});
  assert.equal(f.check(),"unknown");
  const abandoned=f.prepare();
  const first=f.prepare();
  first({inputTokens:8500,cachedTokens:8300});
  first(undefined);
  f.report(8400);
  f.report(10000);
  assert.equal(f.check(),"hot");
  abandoned(undefined);
  assert.equal(f.check(),"hot");
});

test("comparable pauses, recent reversals, expiry and backwards clocks",t=>{
  t.mock.timers.enable({apis:["Date"],now:10_000_000});
  const f=task("age");
  f.report(0);
  for(let i=0;i<2;i++){t.mock.timers.tick(180000); f.report(0);}
  assert.equal(f.check(),"unknown");
  t.mock.timers.tick(150000);
  assert.equal(f.check(),"cold");
  f.report(10000);
  t.mock.timers.tick(150000);
  assert.equal(f.check(),"unknown");
  f.report(10000);
  t.mock.timers.tick(180000);
  assert.equal(f.check(),"hot");
  t.mock.timers.tick(180000);
  assert.equal(f.check(),"unknown");
  t.mock.timers.tick(30*60_000);
  assert.equal(f.check(),"unknown");
  t.mock.timers.setTime(1);
  assert.equal(f.check(),"unknown");
});

test("a changed label, image, or assistant call cannot train false misses",()=>{
  const f=task("wire");
  const prefix:Record<string,unknown>[]=[{role:"developer",content:"instructions"},{type:"function_call",arguments:"{}"},
    {type:"function_call_output",output:[{image_url:"data:image/png;base64,a"}]}];
  const send=(items:Record<string,unknown>[])=>sample(f.start(),items).commit({inputTokens:7000,cachedTokens:0});
  send(prefix);
  for(let i=0;i<5;i++){
    prefix.push({role:"user",content:"next"+i});
    prefix[i%3]={...prefix[i%3],changed:i};
    send(prefix);
    assert.equal(f.check(),"unknown");
  }
  for(let i=0;i<2;i++) { prefix.push({role:"user",content:"continue"}); send(prefix); }
  assert.equal(f.check(),"cold");
  assert.equal(stampOf(Array(4097).fill({})) ,undefined);
  assert.equal(stampOf([{content:"A".repeat(4*1024**2)}]),undefined);
  const raw:any={};raw.self=raw;
  assert.equal(stampOf([raw]),undefined);
});

test("the cost estimate counts delivered inputs but a new batch needs its own long hits",t=>{
  t.mock.timers.enable({apis:["Date"],now:1_000_000});
  const f=task("pressure");
  f.report(0);
  t.mock.timers.tick(420_000);
  f.report(10_000);
  assert.equal(f.start().hotRun(6),undefined);
  t.mock.timers.tick(40_000);
  f.report(10_000);
  assert.deepEqual(f.start().hotRun(2),{gap:420_000,cached:20_000,uncached:10_000});
  t.mock.timers.tick(10_000);
  f.report(10_000);
  assert.equal(f.start().hotRun(2)?.gap,40_000,"ignore the older batch");
  const stale=f.start();
  f.report(0);
  assert.equal(stale.hotRun(3),undefined);
  assert.equal(f.start().hotRun(6),undefined);
  f.prepare()(undefined);
  f.report(0);
  f.report(10_000);
  f.report(10_000);
  assert.deepEqual(f.start().hotRun(2),{gap:0,cached:20_000,uncached:10_000});
  assert.equal(f.start("beta").hotRun(2),undefined);
});

test("counting the HTTP text prelude never creates a reusable image prefix",t=>{
  t.mock.timers.enable({apis:["Date"],now:1_000_000});
  const f=task("prelude");
  const delivered=f.start().countOnly();
  delivered({inputTokens:11000,cachedTokens:2000});
  delivered({inputTokens:11000,cachedTokens:2000});
  assert.equal(f.start().previousCount,undefined);
  f.report(10000);
  f.report(10000);
  assert.equal(f.start().hotRun(2),undefined);
  f.report(10000);
  assert.deepEqual(f.start().hotRun(2),{gap:0,cached:32000,uncached:9000});
});

test("advice cannot override the absolute idle limit or create shared work",()=>{
  assert(!worthKeeping(0,0,500,false,"hot"));
  assert(!worthKeeping(30*60_000,100000,500,false,"hot"));
  assert(!worthKeeping(10_000,50000,1500,false,"cold"));
  assert(worthKeeping(8*60_000,50000,1500,false,"hot"));
  assert(!worthKeeping(8*60_000,50000,1500,false));
});

test("identical usage with different verified reductions changes the decision only after settlement",t=>{
  t.mock.timers.enable({apis:["Date"],now:1_000_000});
  const q={idle:25000,advice:"hot" as const,shared:21200,tools:20000,other:1200,
    visual:1040,previous:20000,incoming:240,writing:3};
  for(const tokens of [0,20000]) {
    const f=task("balance-"+tokens);
    let count=0;
    function prepare(amount=0) {
      const meter=f.start();
      meter.reserve(amount);
      return meter.submit({count:++count,digest:"s"+count,bytes:count*100},()=>true,false,{tokens,lookup:false});
    }
    const hot={inputTokens:20000,cachedTokens:20000};
    prepare()({...hot,cachedTokens:0});
    for(let i=0;i<7;i++){t.mock.timers.tick(140000);prepare()(hot);}
    const run=f.start().hotRun(3)!;
    assert.equal(run.cached,140000);
    assert.equal(run.uncached,20000);
    assert.equal(riskBudget(run),tokens?178000:108000);
    const amount=balancePeak({...q,run});
    if(!tokens) {assert.equal(amount,false);continue;}
    assert(amount);
    const stale=prepare(amount),confirmed=prepare(amount);
    assert.deepEqual(f.start().hotRun(3),run);
    confirmed(hot);
    confirmed(hot);
    stale(hot);
    const next=f.start().hotRun(3)!;
    assert.equal(next.balance!.reserved,amount);
    assert.equal(balancePeak({...q,run:next}),false);
    prepare()();
    f.report(0);f.report(10000);f.report(10000);
    assert.equal(f.start().hotRun(3)?.balance,undefined);
  }
});

test("rewrites, retry, deltas, added labels and retrievals cannot fund a speculative release",()=>{
  const f=task("settlement");
  let count=0;
  function bill(tokens:number,read=10000,flags:{delta?:boolean;lookup?:boolean;edited?:boolean}={}) {
    f.start().submit({count:++count,digest:"s"+count,bytes:count*120},()=>!flags.edited,flags.delta,
      {tokens,lookup:!!flags.lookup})({inputTokens:10000,cachedTokens:read});
  }
  bill(0,0);
  bill(4000,3000,{edited:true});
  bill(4000,10000,{edited:true});
  bill(0,10000,{delta:true});
  bill(3000);
  bill(2000);
  assert.deepEqual(f.start().hotRun(2)!.balance,
    {avoided:5000,added:0,addedCached:0,lost:7000,lookups:0,reserved:0});
  bill(0,9000,{lookup:true,delta:true});
  bill(-30);
  bill(-30);
  const run=f.start().hotRun(2)!;
  assert.deepEqual(run.balance,{avoided:5000,added:1030,addedCached:9030,lost:7000,lookups:1,reserved:0});
  assert(riskBudget(run)<riskBudget({...run,balance:undefined}));
  assert.equal(riskBudget({...run,balance:{...run.balance!,lost:-1}}),0);
});

test("cost differences exclude base64 and copies, subtract labels and identify paired retrievals",()=>{
  const tool=(output:unknown)=>({type:"function_call_output",call_id:"a",output});
  const image=tool([{type:"input_image",image_url:"A".repeat(9000)}]);
  const label=tool([{type:"input_text",text:"12345678"}]);
  const plain={replaced:[{mode:"plain",kind:"tool"}]};
  assert.deepEqual(inputChange([image],[label],plain),{tokens:518,lookup:false});
  assert.equal(inputChange([image],[label],{copies:[{}]}).tokens,-2);
  assert.equal(inputChange([tool("A".repeat(512))],[label],{omittedLogs:1}).tokens,126);
  assert.equal(inputChange([tool("A".repeat(512))],[label],{}).tokens,0);
  for(const call of [{type:"function_call",name:"cam_view_image"},
    {type:"custom_tool_call",input:"await tools.mcp__codex_attachment_manager__cam_read_log({})"}]) {
    const pair=[{...call,call_id:"a"},image];
    assert.deepEqual(inputChange(pair,[label],plain),{tokens:0,lookup:true});
    assert.equal(inputChange([...pair,{role:"user"}],[label],plain).lookup,false);
    assert.equal(inputChange([...pair,{type:"function_call",name:"ls",call_id:"b"},
      {...image,call_id:"b"}],[label],plain).lookup,false);
    assert.equal(inputChange([{...call,call_id:"b"},image],[label],plain).lookup,false);
  }
  assert.deepEqual(inputChange([image],[label],plain,true),{tokens:0,lookup:true});
});
