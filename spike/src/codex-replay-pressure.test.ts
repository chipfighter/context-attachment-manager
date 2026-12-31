import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { ReplayPressure } from "../../plugin/src/adapters/codex/replay.ts";
import { logToolFor } from "../../plugin/src/adapters/codex/tool-logs.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityFixture } from "./codex-capacity-fixture.ts";
import { line, turn } from "./testfixtures.ts";

function setup(root:string,groups=7) {
  const {ctx,append,input}=capacityFixture(root);
  const book=new ReplayPressure();
  for(let i=0;i<groups;i++)append();
  function send(options:{input?:typeof input;book?:ReplayPressure;limit?:number;ingressLimit?:number;turnId?:string;logs?:boolean;attempt?:string}={}) {
    const pressure=(options.book??book).open();
    const tools=options.logs?[{type:"function",name:"cam_read_log",parameters:logToolFor("en").inputSchema}]:undefined;
    const raw=Buffer.from(JSON.stringify({model:"synthetic",tools,metadata:{attempt:options.attempt??"9"},input:options.input??input}));
    let confirm:(()=>void)|undefined;
    const {body,report}=rewriteBody(raw,undefined,ctx.threadId,ctx.sessionsDir,ctx.dir,options.turnId??"t",
      null,undefined,{deferEncode:true,replayBudget:{dir:ctx.dir,limit:options.limit??32*1024**2,
        ingressLimit:options.ingressLimit,pressure,stage(fn){assert(!confirm);confirm=fn;}}});
    return {body,report,confirm,reject:()=>pressure.reject(body.length),images:report.sentImageHashes.length};
  }
  const folder=join(ctx.dir,"replay");
  const count=()=>existsSync(folder)?readdirSync(folder).length:0;
  return {send,ctx,input,append,count};
}

const http={limit:8192,ingressLimit:512*1024};

test("a new oversized action needs its own refusal before relaxing the target",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-pressure-advance-"));
  const {send,append}=setup(root.path,2);
  const first=send(http);
  first.reject();
  append(3);
  const next=send(http);
  assert.equal(next.images,5);
  next.reject();
  const retry=send(http);
  assert.equal(retry.images,3);
  assert(retry.body.length>first.body.length&&retry.body.length<next.body.length);
  retry.reject();
  assert(send(http).body.equals(retry.body));
});

test("HTTP rejection can retire verified groups when pins and the newest batch alone exceed the target",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-pressure-pins-"));
  const {send,ctx,input,count,append}=setup(root.path,3);
  append(2);
  const at="2026-09-24T10:00:00Z";
  writeSelection({threadId:ctx.threadId,auto:true,autoSince:at,unchecked:{},
    pinned:{"function_call_output:s1#0":{id:"IMG-001",at}}},ctx.dir);
  const first=send(http);
  assert.equal(first.images,5);
  first.reject();
  assert.equal(send({limit:http.limit}).images,5);
  assert.equal(send({...http,ingressLimit:2*http.limit}).images,5);
  const retry=send(http);
  assert.equal(retry.images,3);
  assert(retry.body.length>http.limit&&retry.body.length<first.body.length);
  for(const image of [...input[2].output,...input.at(-1)!.output])assert(retry.body.includes(image.image_url));
  retry.reject();
  const minimum=send(http);
  assert(minimum.body.equals(retry.body));
  const grown=send({...http,attempt:"10"});
  assert.equal(grown.images,3);
  assert.equal(grown.body.length,minimum.body.length+1);
  assert.equal(count(),0);
  assert.equal(send({...http,book:new ReplayPressure()}).images,5);
  minimum.confirm!();
  assert(send({book:new ReplayPressure()}).body.equals(retry.body));
});

for(const groups of [0,3])test("HTTP retry keeps the latest large result and shrinks older readable history, screenshots="+groups,()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-pressure-logs-"));
  const {send,ctx,input}=setup(root.path,groups);
  const file=join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
  for(const call_id of ["old","latest"]){
    const rows=[{type:"function_call",name:"run_tests",call_id,arguments:"{}"},
      {type:"function_call_output",call_id,output:(call_id+" result\n").repeat(2000)}];
    input.push(...rows);
    appendFileSync(file,rows.map(i=>line("response_item",i)).join(""));
  }
  const opts={...http,logs:true};
  const first=send(opts);
  assert.equal(first.report.omittedLogs,undefined);
  first.reject();
  const retry=send(opts);
  assert.equal(retry.report.omittedLogs,1);
  assert.equal(retry.images,Math.min(groups,1));
  assert(retry.body.length>http.limit&&retry.body.length<first.body.length);
  assert.equal(JSON.parse(retry.body.toString()).input.at(-1).output,input.at(-1)!.output);
  retry.reject();
  const minimum=send(opts);
  assert(minimum.body.equals(retry.body));
  const grown=send({...opts,attempt:"10"});
  assert.equal(grown.report.omittedLogs,1);
  assert.equal(grown.images,minimum.images);
  assert.equal(grown.body.length,minimum.body.length+1);
  assert.equal(send({...opts,book:new ReplayPressure()}).report.omittedLogs,undefined);
  assert.equal(send(http).report.omittedLogs,undefined);
  minimum.confirm!();
  assert.equal(send(http).report.omittedLogs,undefined);
  assert(send({book:new ReplayPressure(),logs:true}).body.equals(retry.body));
});

test("the HTTP retry bound covers the newest mandatory resend after compaction",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-pressure-resend-"));
  const {send,ctx,input}=setup(root.path,3);
  const file=join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
  const kept=[input[0],{type:"compaction",id:"m",encrypted_content:"opaque"}];
  appendFileSync(file,line("compacted",{replacement_history:kept}));
  const opts={...http,input:kept};
  const first=send(opts);
  assert.equal(first.report.compacted.resent.length,3);
  first.reject();
  const retry=send(opts);
  assert.deepEqual(retry.report.compacted.resent,["IMG-003"]);
  assert(retry.body.length>http.limit&&retry.body.length<first.body.length);
  retry.reject();
  assert(send(opts).body.equals(retry.body));
});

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
