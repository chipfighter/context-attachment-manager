import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityFixture, capacityPng } from "./codex-capacity-fixture.ts";
import { wsPair } from "./codex-wire-fixture.ts";
import { line, turn, startThread, THREAD } from "./testfixtures.ts";

type Item = Record<string,any>;
const KiB = 1024;
const visible = (items: Item[]) => items.filter(i => Array.isArray(i.output) &&
  i.output.some((p: Item) => p.type === "input_image")).map(i => i.call_id);
const envelope = (input: Item[], previous_response_id?: string) =>
  Buffer.from(JSON.stringify({type:"response.create", model:"synthetic",
    client_metadata:{thread_id:THREAD,turn_id:"t"},previous_response_id,input}));
const completed = (id:string, output:Item[] = []) => Buffer.from(JSON.stringify({
  type:"response.completed",response:{id,status:"completed",output} }));
const image = (n:number, side=64) => ({type:"input_image",
  image_url:"data:image/png;base64," + capacityPng(n,side).toString("base64")});
const at = "2026-09-24T10:00:00Z";

for(const restored of [false,true])test("rollover uses the actual compacted and live keys, restored="+restored,async()=>{
  using work=mkdtempDisposableSync(join(tmpdir(),"cam-wave-"));
  const {ctx,input,append}=capacityFixture(work.path);
  const file=join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
  const count=restored?1:10;
  for(let n=0;n<count;n++)append(1,restored?300:80);
  const kept=[input[0],{type:"compaction",id:"c",encrypted_content:"opaque"}];
  appendFileSync(file,line("compacted",{replacement_history:kept}));
  const start=input.length;
  for(let n=count+1;n<=14;n++)append(1,restored&&n<=11?406:64);
  const ws=new WsTurn({...ctx,fullLimit:restored?1024**2:90000});
  const full=await ws.prepare(envelope([...kept,...input.slice(start)]));
  assert.equal(full.stats.rewrite.replayOmitted,10);
  assert.deepEqual(full.stats.rewrite.compacted.resent,restored?["IMG-001"]:[]);
  ws.observe(completed("r",[{type:"function_call",name:"screenshot",arguments:"{}",call_id:"s15"}]));
  append(1,restored?300:64);
  const delta=ws.prepare(envelope(input.slice(-1),"r"));
  if(restored)await assert.rejects(delta,/screenshot batch due/);
  else {
    const out=await delta;
    assert.equal(out.stats.rewrite.rolloverCovered,10);
    assert.deepEqual(visible(JSON.parse(out.data.toString()).input),["s15"]);
  }
});

function actions(root:string, sides:number[], opts: { warning?:number; repeat?:number; disabled?:boolean } = {}) {
  const dir = join(root,"selection"), sessionsDir = join(root,"sessions");
  const ctx = {dir,sessionsDir,threadId:THREAD,turnId:"t"};
  const input: Item[] = [{type:"message",role:"user",content:[{type:"input_text",text:"Inspect each step."}]}];
  for (const [i,side] of sides.entries()) {
    const n=i+1, call_id="s"+n;
    input.push({type:"function_call",call_id,name:"screenshot",arguments:"{}"},
      {type:"function_call_output",call_id,output:[image(opts.repeat===n ? n-1:n,side)]});
    if (opts.warning === n) input.push({type:"message",role:"assistant",content:[
      {type:"output_text",text:"[//]: # (cam IMG-00"+n+" 界面:结账｜错误，无法载入库存)"}]});
  }
  const file = startThread(sessionsDir,THREAD,{source:"cli"},0,turn("t")+
    line("turn_context",{turn_id:"t",disabled_plugin_ids:opts.disabled?["codex-attachment-manager@local"]:[]})+
    input.map(item=>line("response_item",item)).join(""));
  writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{}},dir);
  return {ctx,input,file};
}

test("the latest action stays mandatory and a warning with its preceding state wins a tie", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-warning-"));
  const {ctx,input} = actions(root.path,[64,64,64,64,64],{warning:2});
  const request = envelope(input);
  const managed = new WsTurn({...ctx,fullLimit:57*KiB});
  const picked = await managed.prepare(request);
  assert.deepEqual(visible(JSON.parse(picked.data.toString()).input),["s1","s2","s5"]);
  assert.equal(picked.stats.rewrite.replayOmitted,2);
  // Another unconfirmed fit with room for the warning alone cannot be
  // committed instead of the actual result of the first frame.
  const tighter = await new WsTurn({...ctx,fullLimit:40*KiB}).prepare(request);
  assert.deepEqual(visible(JSON.parse(tighter.data.toString()).input),["s2","s5"]);
  managed.observe(completed("a"));
  const resumed = await new WsTurn(ctx).prepare(request);
  assert.deepEqual(resumed.data,picked.data);
  const replay = rewriteBody(Buffer.from(JSON.stringify({input})),undefined,THREAD,ctx.sessionsDir,ctx.dir,"t",
    null,undefined,{replayBudget:{dir:ctx.dir,limit:10*1024**2,stage:()=>assert.fail("unexpected rewrite")}});
  assert.deepEqual(visible(JSON.parse(replay.body.toString()).input),["s1","s2","s5"]);
});

test("an exact duplicate need not displace a distinct earlier screen", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-repeat-"));
  const {ctx,input} = actions(root.path,[64,64,64,64],{repeat:3});
  const sent = await wsPair({...ctx,fullLimit:57*KiB}).send(input);
  assert.deepEqual(visible(sent),["s1","s3","s4"]);
  const all = await wsPair(ctx).send(input);
  assert.deepEqual(visible(all),["s1","s2","s3","s4"]);
});

test("one large result can be replaced instead of losing three small distinct screenshots", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-diverse-"));
  const {ctx,input} = actions(root.path,[40,40,40,81,40]);
  const ws = wsPair({...ctx,fullLimit:33*KiB});
  const sent = await ws.send(input);
  assert.deepEqual(visible(sent),["s1","s2","s3","s5"]);
  ws.complete();
  assert.deepEqual(await wsPair(ctx).send(input),sent);
});

test("an error on either side of the call or a file beside a screenshot locks the whole action",()=>{
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-tool-error-"));
  const {ctx,input}=actions(root.path,[64,64,64]);
  const variants:((items:Item[])=>void)[]=[
    items=>{items[1].status="failed";},
    items=>{items[2].error={message:"capture incomplete"};},
    items=>{items[2].output.push({type:"input_file",file_id:"file-sample"});},
  ];
  for(const change of variants) {
    const copy=structuredClone(input);
    change(copy);
    const result=rewriteBody(Buffer.from(JSON.stringify({input:copy})),undefined,THREAD,ctx.sessionsDir,ctx.dir,"t",
      null,undefined,{replayBudget:{dir:ctx.dir,limit:40*KiB,stage:()=>{}}});
    const sent=JSON.parse(result.body.toString()).input;
    assert.deepEqual(visible(sent),["s1","s3"]);
    assert.deepEqual(sent.find((i:Item)=>i.call_id==="s1"&&i.output).output.slice(-copy[2].output.length),copy[2].output);
  }
});

test("a mandatory last action, a pin, an ambiguous sequence and a disabled turn cannot borrow space", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-mandatory-"));
  const {ctx,input} = actions(root.path,[64,64]);
  await assert.rejects(new WsTurn({...ctx,fullLimit:8*KiB}).prepare(envelope(input)),/full replay exceeds limit/);
  writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{},
    pinned:{"function_call_output:s1#0":{id:"IMG-001",at}}},ctx.dir);
  await assert.rejects(new WsTurn({...ctx,fullLimit:24*KiB}).prepare(envelope(input)),/full replay exceeds limit/);
  writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{}},ctx.dir);
  const changed = structuredClone(input);
  changed[1].name="different_tool";
  await assert.rejects(new WsTurn({...ctx,fullLimit:24*KiB}).prepare(envelope(changed)),/full replay exceeds limit/);
  assert.deepEqual(visible(await wsPair(ctx).send(input)),["s1","s2"]);
  using disabled = mkdtempDisposableSync(join(tmpdir(),"cam-disabled-"));
  const other = actions(disabled.path,[64,64],{disabled:true});
  await assert.rejects(new WsTurn({...other.ctx,fullLimit:24*KiB}).prepare(envelope(other.input)),/full replay exceeds limit/);
});

test("late notes stay in the final answer across turns only while the exact answer is present", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-late-notes-"));
  const {ctx,input,file} = actions(root.path,[64,64,64]);
  const ws = wsPair({...ctx,fullLimit:24*KiB});
  const sent = await ws.send(input);
  assert.deepEqual(visible(sent),["s3"]);
  ws.complete();
  const reply = {type:"message",role:"assistant",content:[{type:"output_text",text:
    "[//]: # (cam IMG-001~IMG-002 screen: editor | red warning)\n[//]: # (cam IMG-003 screen: editor | done)\n\nSaved."}]};
  const user = {type:"message",role:"user",content:[{type:"input_text",text:"Write the release notes."}]};
  appendFileSync(file,line("response_item",reply)+turn("next")+
    line("turn_context",{turn_id:"next",disabled_plugin_ids:[]})+line("response_item",user));
  const next = [...input,reply,user];
  const http = (items: Item[]) => JSON.parse(rewriteBody(Buffer.from(JSON.stringify({input:items})),
    undefined,THREAD,ctx.sessionsDir,ctx.dir,"next",null,undefined,{resumeGroups:true,
      replayBudget:{dir:ctx.dir,limit:1024**2,stage:()=>assert.fail("history must never trigger new retirement")}}).body.toString()).input;
  const replay = http(next);
  const firstChange = sent.findIndex((item,i)=>JSON.stringify(item)!==JSON.stringify(replay[i]));
  assert.equal(sent[firstChange].call_id,"s3");
  assert.deepEqual(replay.at(-2),reply);
  assert.match(JSON.stringify(replay.find((i:Item)=>i.call_id==="s3"&&i.output)),/editor.*done/);
  assert.deepEqual(await wsPair({...ctx,turnId:"next"}).send(next),replay);
  const missing = http([...input,user]);
  assert.match(JSON.stringify(missing.find((i:Item)=>i.call_id==="s1"&&i.output)),/red warning/);
  // A different automatic-selection epoch cannot import a prior decision.
  writeSelection({threadId:THREAD,auto:true,autoSince:"2026-09-24T11:00:00Z",unchecked:{}},ctx.dir);
  const fresh = http(next);
  assert.match(JSON.stringify(fresh.find((i:Item)=>i.call_id==="s1"&&i.output)),/red warning/);
});

test("a confirmed emergency wave covers the 15th action without a redundant reconnect", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-covered-"));
  const {ctx,input,append} = capacityFixture(root.path);
  for(let i=0;i<14;i++)append();
  const ws = wsPair({...ctx,fullLimit:42*KiB});
  assert.deepEqual(visible(await ws.send(input)),["s13","s14"]);
  append();
  ws.complete(input.at(-2));
  const latest = await ws.send(input);
  assert.equal(ws.cam.at(-1)!.kind,"delta");
  assert.deepEqual(visible(latest),["s15"]);
  ws.complete();
  const fresh = await wsPair(ctx).send(input);
  assert.deepEqual(visible(fresh),["s13","s14","s15"]);
});

test("a large pin can prevent a full replay even when the last five screens alone fit", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-keep-pinned-stream-"));
  const {ctx,input,append} = capacityFixture(root.path);
  writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{},
    pinned:{"function_call_output:s1#0":{id:"IMG-001",at}}},ctx.dir);
  const fullLimit = 72*KiB;
  const ws = new WsTurn({...ctx,fullLimit});
  for(let n=1;n<=17;n++) {
    append(1,n===1 ? 128 : 52);
    if(n>1) ws.observe(completed("r"+(n-1),[input.at(-2)!]));
    const request = n===1 ? envelope(input) : envelope(input.slice(-1),"r"+(n-1));
    const row = await ws.prepare(request);
    assert.equal(row.stats.wireImages,1);
    if(n>=16) {
      assert.equal(row.stats.delta,true);
      assert.equal(row.stats.rewrite.rolloverDeferred,"required replay exceeds target");
      assert(input[2].output[0].image_url.length+input.at(-1)!.output[0].image_url.length > fullLimit);
    }
  }
  await assert.rejects(new WsTurn({...ctx,fullLimit}).prepare(envelope(input)),/full replay exceeds limit/);
});

test("new status text or an unfinished call cannot cancel or extend an acknowledged prefix", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-closed-prefix-"));
  const {ctx,input,append} = capacityFixture(root.path);
  for(let i=0;i<5;i++) append();
  const ws = wsPair({...ctx,fullLimit:55*KiB});
  assert.deepEqual(visible(await ws.send(input)),["s3","s4","s5"]);
  ws.complete();
  append();
  const status = structuredClone(input);
  status.at(-1)!.output.unshift({type:"input_text",text:"status"});
  const latest = {type:"function_call",name:"read_file",call_id:"read",arguments:"{}"};
  const file = join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
  appendFileSync(file,line("response_item",latest));
  for (const body of [status,[...input,latest]]) {
    const kept = ["s3","s4","s5","s6"];
    const request = envelope(body);
    assert.deepEqual(visible(JSON.parse((await new WsTurn(ctx).prepare(request)).data.toString()).input),kept);
    await assert.rejects(new WsTurn({...ctx,fullLimit:55*KiB}).prepare(request),/full replay exceeds limit/);
    const result = rewriteBody(Buffer.from(JSON.stringify({input:body})),undefined,THREAD,ctx.sessionsDir,ctx.dir,
      "t",null,undefined,{replayBudget:{dir:ctx.dir,limit:55*KiB,stage:()=>assert.fail("cannot authorize a new omission")}});
    assert.deepEqual(visible(JSON.parse(result.body.toString()).input),kept);
  }
});

test("a matched compaction preserves the original receipt, accepts a delta and starts a new working set", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-segments-"));
  const {ctx,input,append} = capacityFixture(root.path);
  const file = join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
  for(let i=0;i<4;i++)append(1,58+i);
  const initial = new WsTurn({...ctx,fullLimit:42*KiB});
  assert.equal((await initial.prepare(envelope(input))).stats.wireImages,2);
  initial.observe(completed("initial"));
  const kept = [input[0],{type:"compaction",id:"c1",encrypted_content:"opaque-1"}];
  appendFileSync(file,line("compacted",{replacement_history:kept}));
  const ws = new WsTurn(ctx);
  const manifest = await ws.prepare(envelope(kept));
  assert.deepEqual(manifest.stats.rewrite.compacted.resent,["IMG-003","IMG-004"]);
  append();
  ws.observe(completed("c1",[input.at(-2)!]));
  const delta = await ws.prepare(envelope(input.slice(-1),"c1"));
  assert.equal(delta.stats.delta,true);
  assert.equal(delta.stats.wireImages,1);
  ws.observe(completed("c2"));
  append();
  append();
  const second = new WsTurn({...ctx,fullLimit:55*KiB});
  const result = await second.prepare(envelope([...kept,...input.slice(9)]));
  assert.deepEqual(result.stats.rewrite.compacted.resent,["IMG-003","IMG-004"]);
  assert.deepEqual(visible(JSON.parse(result.data.toString()).input),["s7"]);
  second.observe(completed("c3"));
  const after = [input[0],{type:"compaction",id:"c2",encrypted_content:"opaque-2"}];
  appendFileSync(file,line("compacted",{replacement_history:after}));
  const third = await new WsTurn(ctx).prepare(envelope(after));
  assert.deepEqual(third.stats.rewrite.compacted.resent,["IMG-003","IMG-004","IMG-007"]);
  const retried = await new WsTurn(ctx).prepare(envelope(kept));
  assert.deepEqual(retried.data,manifest.data);
});

test("a tiny compaction request must budget the restored originals before its first tight reconnect", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-archive-cap-"));
  const {ctx,input,append} = capacityFixture(root.path);
  for(let i=0;i<5;i++) append(1,59+i);
  const file = join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
  const kept = [input[0],{type:"compaction",id:"cut",encrypted_content:"opaque-a"}];
  appendFileSync(file,line("compacted",{replacement_history:kept}));
  const fullLimit = 39*KiB;
  const managed = new WsTurn({...ctx,fullLimit});
  const sent = await managed.prepare(envelope(kept));
  assert.deepEqual(sent.stats.rewrite.compacted.resent,["IMG-004","IMG-005"]);
  assert(sent.data.length<=fullLimit);
  assert.match(sent.data.toString(),/IMG-001/);
  for(const i of [4,5])assert(sent.data.includes(input[i*2].output[0].image_url));
  managed.observe(completed("cut"));
  assert.deepEqual((await new WsTurn(ctx).prepare(envelope(kept))).data,sent.data);
  // Same number of original items, earlier timeline. A later compression
  // cannot publish its retirement decisions into this older replay.
  assert.equal((await new WsTurn(ctx).prepare(envelope(input))).stats.wireImages,5);
  const later = [input[0],{type:"compaction",id:"later",encrypted_content:"opaque-b"}];
  appendFileSync(file,line("compacted",{replacement_history:later}));
  const replay = rewriteBody(Buffer.from(JSON.stringify({input:later})),undefined,THREAD,ctx.sessionsDir,ctx.dir,
    "t",null,undefined,{replayBudget:{dir:ctx.dir,limit:1024**2,stage:()=>assert.fail("unnecessary receipt")}});
  assert.deepEqual(replay.report.compacted.resent,["IMG-004","IMG-005"]);
  writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{},
    pinned:{"function_call_output:s1#0":{id:"IMG-001",at}}},ctx.dir);
  const pinned=await new WsTurn({...ctx,fullLimit}).prepare(envelope(later));
  assert.deepEqual(pinned.stats.rewrite.compacted.resent,["IMG-001","IMG-005"]);
});
