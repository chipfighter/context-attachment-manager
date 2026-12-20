import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { ReplayPressure } from "../../plugin/src/adapters/codex/replay.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityFixture } from "./eval-v20-capacity.ts";
import { line, turn } from "./testfixtures.ts";

function setup(root:string) {
  const {ctx,append,input}=capacityFixture(root);
  const book=new ReplayPressure();
  for(let i=0;i<7;i++)append();
  function send(options:{input?:typeof input;book?:ReplayPressure;limit?:number;turnId?:string}={}) {
    const pressure=(options.book??book).open();
    const raw=Buffer.from(JSON.stringify({model:"synthetic",input:options.input??input}));
    let confirm:(()=>void)|undefined;
    const {body,report}=rewriteBody(raw,undefined,ctx.threadId,ctx.sessionsDir,ctx.dir,options.turnId??"t",
      null,undefined,{deferEncode:true,replayBudget:{dir:ctx.dir,limit:options.limit??32*1024**2,
        pressure,stage(fn){assert(!confirm);confirm=fn;}}});
    return {body,report,confirm,reject:()=>pressure.reject(body.length),images:report.sentImageHashes.length};
  }
  const folder=join(ctx.dir,"replay");
  const count=()=>existsSync(folder)?readdirSync(folder).length:0;
  return {send,ctx,input,append,count};
}

test("a real 413 hint only changes the client's next full request, committed replays are stable",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-pressure-"));
  const {send,append,count}=setup(root.path);
  const first=send();
  assert.equal(first.images,7);
  first.reject();
  assert.equal(send({book:new ReplayPressure()}).images,7);
  const retry=send();
  assert.equal(retry.images,6);
  assert.equal(count(),0);
  retry.confirm!();
  assert.equal(count(),1);
  assert(send().body.equals(retry.body));
  assert(send({book:new ReplayPressure()}).body.equals(retry.body));
  append();
  assert.equal(send().images,6);
});

test("escalating 413s first share the remaining space, then retain only mandatory images",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-pressure-retry-"));
  const {send,count}=setup(root.path);
  const one=send(),late=send();
  one.reject();
  const two=send();
  two.reject();
  late.reject();
  const three=send();
  assert.equal(two.images,6);
  assert.equal(three.images,3);
  three.reject();
  const four=send();
  assert.equal(four.images,1);
  assert.equal(four.report.replaced.length,6);
  assert.equal(count(),0);
  assert.equal(send({book:new ReplayPressure()}).images,7);
  four.confirm!();
  assert(send().body.equals(four.body));
});

test("rejection of the smallest replay never revives a larger one, even after an older 413",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-pressure-floor-"));
  const {send,count,input}=setup(root.path);
  const images=[];
  for(let i=0;i<6;i++) {
    const request=send();
    images.push(request.images);
    request.reject();
    if(i===1)send({input:input.slice(0,-2)}).reject();
  }
  assert.deepEqual(images,[7,6,3,1,1,1]);
  assert.equal(count(),0);
  assert.equal(send({book:new ReplayPressure()}).images,7);
});

test("the minimum can be reached on the very first retry",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-pressure-single-"));
  const {send,input}=setup(root.path);
  const sizes=[];
  for(let i=0;i<5;i++) {
    const attempt=send({input:input.slice(0,5)});
    sizes.push(attempt.images);
    attempt.reject();
  }
  assert.deepEqual(sizes,[2,1,1,1,1]);
});

test("an old prefix, changed selection, compaction and expiration cannot inherit a live retry",t=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-pressure-scope-"));
  const {send,ctx,input}=setup(root.path);
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  send().reject();
  assert.equal(send().images,6);
  assert.equal(send({input:input.slice(0,-2)}).images,6);
  const at="2026-09-24T10:00:00Z";
  writeSelection({threadId:ctx.threadId,auto:true,autoSince:at,unchecked:{},
    pinned:{"function_call_output:s1#0":{id:"IMG-001",at}}},ctx.dir);
  assert.equal(send().images,7);
  writeSelection({threadId:ctx.threadId,auto:true,autoSince:at,unchecked:{}},ctx.dir);
  const file=join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
  const kept=[input[0],{type:"compaction",id:"m",encrypted_content:"opaque"}];
  appendFileSync(file,line("compacted",{replacement_history:kept}));
  assert.equal(send({input:kept}).images,0);
  assert.equal(send({input:kept}).report.compacted.resent.length,7);
  t.mock.timers.tick(61000);
  assert.equal(send().images,7);
  appendFileSync(file,turn("after")+line("turn_context",{turn_id:"after",disabled_plugin_ids:[]}));
  const user={type:"message",role:"user",content:[{type:"input_text",text:"continue"}]};
  appendFileSync(file,line("response_item",user));
  assert.equal(send({input:[...kept,user],turnId:"after"}).report.replayOmitted,undefined);
});

test("the raw HTTP request may fit while labels alone require an exact second pass",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-pressure-overhead-"));
  const {send}=setup(root.path);
  const full=send();
  const exact=send({limit:full.body.length});
  assert.deepEqual(full.body,exact.body);
  const tight=send({limit:full.body.length-1});
  assert.equal(tight.images,6);
  assert(tight.body.length<full.body.length);
  assert.equal(tight.report.replayOmitted,1);
});
