import assert from "node:assert/strict";
import {appendFileSync,globSync,mkdtempDisposableSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import test, {type TestContext} from "node:test";
import {rewriteBody} from "../../plugin/src/adapters/codex/engine.ts";
import {ReplayPressure} from "../../plugin/src/adapters/codex/replay.ts";
import {writeSelection} from "../../plugin/src/core/selection.ts";
import {capacityFixture} from "./eval-v20-capacity.ts";
import {line,turn,THREAD} from "./testfixtures.ts";

type Json=Record<string,any>;
function fixture(t:TestContext,count=1,large=false) {
  const root=mkdtempDisposableSync(join(tmpdir(),"cam-screen-cont-"));
  t.after(()=>root.remove());
  const {ctx,input,append}=capacityFixture(root.path,36);
  const path=join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
  let id="t";
  function add(item:Json) {
    input.push(item);
    appendFileSync(path,line("response_item",item));
  }
  for(let n=0;n<count;n++)append();
  if(large) {
    add({type:"function_call",name:"inspect_layout",call_id:"data",arguments:"{}"});
    add({type:"function_call_output",call_id:"data",output:"grid: OK\n".repeat(4000)});
  }
  function follow(disabled:string[]=[],text="What color is the indicator in the screenshot?") {
    add({type:"message",role:"assistant",content:[{type:"output_text",text:"Done."}]});
    id+="x";
    appendFileSync(path,turn(id)+line("turn_context",{turn_id:id,disabled_plugin_ids:disabled}));
    add({type:"message",role:"user",content:[{type:"input_text",text}]});
  }
  function request(limit=2*1024**2,pressure?:ReplayPressure,source=input) {
    const raw=Buffer.from(JSON.stringify({input:source}));
    const commits:(()=>void)[]=[];
    const feedback=pressure?.open();
    const result=rewriteBody(raw,undefined,THREAD,ctx.sessionsDir,ctx.dir,id,null,undefined,{replayBudget:{
      dir:ctx.dir,limit,pressure:feedback,stage:f=>commits.push(f),stageScreens:f=>commits.push(f)}});
    const wire=JSON.parse(result.body.toString()).input;
    const images=wire.flatMap((v:Json)=>Array.isArray(v.output)?v.output.filter((p:Json)=>p.type==="input_image"):[]);
    return {...result,wire,images,accept:()=>commits.forEach(f=>f()),reject:()=>feedback?.reject(result.body.length)};
  }
  return {ctx,input,append,follow,request};
}

test("a screenshot cannot cross a user turn without positive delivery evidence",t=>{
  const f=fixture(t);
  f.request();
  f.follow();
  assert.equal(f.request().images.length,0);
});

test("only a recent, confirmed group can protect an unchanged log prefix across several replies",t=>{
  const f=fixture(t,5,true);
  const first=f.request();
  first.accept();
  for(let i=0;i<3;i++){
    f.follow();
    const sent=f.request();
    assert.equal(sent.report.keptScreens,5);
    assert.deepEqual(sent.wire.slice(0,first.wire.length),first.wire);
    sent.accept();
  }
  // A fresh inspection switches back to normal grouping.
  f.append();
  const next=f.request();
  assert.equal(next.images.length,1);
  assert.equal(next.report.keptScreens,undefined);
});

test("a long tool-free group does not earn a stay from image bytes alone",t=>{
  const f=fixture(t,6);
  f.request().accept();
  f.follow();
  assert.equal(f.request().images.length,0);
});

test("a second visual pass can stay without reviving the previous group",t=>{
  const f=fixture(t,2);
  f.request().accept();
  f.follow();
  f.request().accept();
  f.append();
  const second=f.request();
  assert.equal(second.images.length,1);
  second.accept();
  f.follow();
  const later=f.request();
  assert.equal(later.report.keptScreens,1);
  assert.deepEqual(later.images,second.images);
});

test("unpinning an image takes precedence over an earlier automatic stay",t=>{
  const f=fixture(t);
  const at="2026-09-24T10:00:00Z";
  const selection={threadId:THREAD,auto:true,unchecked:{},autoSince:at};
  writeSelection({...selection,pinned:{"function_call_output:s1#0":{at,id:"IMG-001"}}},f.ctx.dir);
  f.request().accept();
  f.follow();
  writeSelection(selection,f.ctx.dir);
  assert.equal(f.request().images.length,0);
});

test("a hot log prefix survives extended writing without a fixed turn cliff",t=>{
  const f=fixture(t,4,true);
  f.request().accept();
  for(let i=1;i<=14;i++) {
    f.follow([],"Revise section "+i);
    const current=f.request();
    assert.equal(current.images.length,4);
    current.accept();
  }
  f.follow([],"不要再带截图，只保留文字。");
  assert.equal(f.request().images.length,0);
});

test("an accepted narrow replay ends continuity without reviving old screenshots on a wider retry",t=>{
  const f=fixture(t,2);
  f.request().accept();
  f.follow();
  const wide=f.request();
  assert.equal(wide.report.keptScreens,2);
  const tight=f.request(wide.body.length+500);
  assert.equal(tight.images.length,0);
  tight.accept();
  wide.accept(); // stale confirmation
  assert.equal(f.request().images.length,0);
});

test("HTTP 413 pressure, a changed selection epoch and disabled turns override continuity",t=>{
  const f=fixture(t);
  f.request().accept();
  f.follow();
  const pressure=new ReplayPressure();
  const trial=f.request(undefined,pressure);
  assert.equal(trial.images.length,1);
  trial.reject();
  assert.equal(f.request(undefined,pressure).images.length,0);
  writeSelection({threadId:THREAD,auto:true,unchecked:{},autoSince:"2026-12-01T00:00:00Z"},f.ctx.dir);
  assert.equal(f.request().images.length,0);
  f.follow(["codex-attachment-manager@local"]);
  const disabled=f.request();
  assert.equal(disabled.report.keptScreens,undefined);
  assert.equal(disabled.images.length,1);
});

test("an idle prefix expires and transports cannot invent proof by replaying a similar image",t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const f=fixture(t);
  f.request().accept();
  f.follow();
  assert.equal(f.request().report.keptScreens,1);
  const changed=structuredClone(f.input);
  changed[2].output[0].image_url=changed[2].output[0].image_url.replace(/.{6}$/,"AAAA==");
  assert.equal(f.request(undefined,undefined,changed).report.keptScreens,undefined);
  t.mock.timers.tick(301000);
  assert.equal(f.request().images.length,0);
});

test("an already omitted action never re-enters a short follow-up",t=>{
  const f=fixture(t,3);
  const reduced=f.request(12000);
  assert(reduced.report.replayOmitted);
  reduced.accept();
  f.follow();
  assert.equal(f.request().images.length,0);
});
