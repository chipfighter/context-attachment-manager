import assert from "node:assert/strict";
import test from "node:test";
import { observer, type CacheUsage, type Stamp } from "../../plugin/src/core/cache-feedback.ts";

function task(id:string) {
  let count=0;
  const start=(model="alpha",transport:"ws"|"http"="ws",platform="codex",dir="root",partition="trial")=>
    observer(platform,transport,dir,id,model,partition)!;
  function prepare(matches=true,stamp?:Stamp) {
    count++;
    return start().submit(stamp??{count,digest:"s"+count,bytes:count*3000},()=>matches);
  }
  function report(read:number,input=10000,matches=true) {
    prepare(matches)({inputTokens:input,cachedTokens:read});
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

test("unchanged retries, smaller contexts and unconfirmed plans are not cold samples",()=>{
  const f=task("retry");
  for(let i=0;i<4;i++)f.report(0,1000);
  assert.equal(f.check(),"unknown");
  for(let i=0;i<4;i++)f.report(0,12000,false);
  assert.equal(f.check(),"unknown");
  f.report(0,12001);
  f.report(0,8000);
  assert.equal(f.check(),"unknown");
  for(let i=0;i<3;i++)f.prepare(true,{count:30,digest:"copy",bytes:50000})({inputTokens:8000,cachedTokens:0});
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
