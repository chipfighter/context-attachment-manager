import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, {type TestContext} from "node:test";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { ReplayPressure, type ReplayBudget } from "../../plugin/src/adapters/codex/replay.ts";
import { imageBatchPlan } from "../../plugin/src/adapters/codex/image-batch.ts";
import { rolloverIndex } from "../../plugin/src/adapters/codex/screenshot-groups.ts";
import { buildIndex, readVerifiedThreadHistory, verifiedImages } from "../../plugin/src/adapters/codex/thread-index.ts";
import { callTool,toolsFor } from "../../plugin/src/mcp-codex.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityFixture, capacityPng } from "./codex-capacity-fixture.ts";
import { line,THREAD,turn } from "./testfixtures.ts";

type Json=Record<string,any>;
const bytes=(v:Json)=>Buffer.from(JSON.stringify(v));
const tools=toolsFor("en").filter(t=>t.name==="cam_view_image"||t.name==="cam_read_log").map(t=>
  ({type:"function",name:t.name,parameters:t.inputSchema}));
const visible=(body:Buffer)=>JSON.parse(body.toString()).input.flatMap((i:Json)=>
  Array.isArray(i.output)&&i.output.some((p:Json)=>p.type==="input_image")?[i.call_id]:[]);
const done=bytes({type:"response.completed",response:{id:"r",status:"completed",output:[]}});

function fixture(t:TestContext) {
  const temp=mkdtempDisposableSync(join(tmpdir(),"cam-copy-budget-"));
  t.after(()=>temp.remove());
  for(const k of ["CAM_DATA_DIR","CODEX_HOME"]) {
    const old=process.env[k];process.env[k]=temp.path;
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
  }
  const {ctx,input,append}=capacityFixture(temp.path);
  const file=join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
  const add=(...items:Json[])=>{
    input.push(...items);
    appendFileSync(file,items.map(i=>line("response_item",i)).join(""));
  };
  const claim=(callId:string)=>({threadId:THREAD,callId,"x-codex-turn-metadata":{thread_id:THREAD,turn_id:ctx.turnId}});
  function fetch(call_id:string,alias:boolean|"helper"=false,ids=["IMG-001"]) {
    const args={ids};
    add(alias?{type:"custom_tool_call",namespace:"functions",name:"exec",call_id,
      input:alias==="helper"?"await compare("+JSON.stringify(ids)+");":
        "const r=await tools.cam_view_image("+JSON.stringify(args)+');for(const p of r.content)if(p.type==="image")image(p);'}:
      {type:"function_call",name:"cam_view_image",call_id,arguments:JSON.stringify(args)});
    const result=callTool("cam_view_image",args,claim(call_id),ctx.sessionsDir);
    assert.equal(result.isError,false);
    const output=result.content.filter((p:Json)=>alias!==true||p.type==="image").map((p:Json)=>p.type==="text"
      ?{type:"input_text",text:p.text}:{type:"input_image",image_url:"data:"+p.mimeType+";base64,"+p.data});
    if(alias==="helper")output.unshift({type:"input_text",text:"Script completed\nWall time: 0.1 seconds\nOutput:"});
    assert.equal(output.filter((p:Json)=>p.type==="input_image").length,ids.length);
    if(ids.length===1&&ids[0]==="IMG-001"&&ctx.turnId==="t")assert.deepEqual(output.at(-1),input[2].output[0]);
    add({type:alias?"custom_tool_call_output":"function_call_output",call_id,output});
  }
  function work(n:number) {
    for(let i=0;i<n;i++){
      const call_id="work"+input.length;
      add({type:"function_call",name:"inspect_layout",call_id,arguments:"{}"},
        {type:"function_call_output",call_id,output:"checked "+call_id});
    }
  }
  function http(limit:number,items=input,opts:Json={},retry?:Pick<ReplayBudget,"ingressLimit"|"pressure">) {
    let confirm:(()=>void)|undefined;
    const result=rewriteBody(bytes({tools,input:items,...opts}),undefined,THREAD,ctx.sessionsDir,ctx.dir,ctx.turnId,
      null,undefined,{replayBudget:{dir:ctx.dir,limit,...retry,stage:fn=>{assert(!confirm);confirm=fn;}}});
    return {...result,confirm,images:visible(result.body)};
  }
  const frame=(items=input)=>bytes({type:"response.create",tools,input:items,client_metadata:{thread_id:THREAD,turn_id:ctx.turnId}});
  return {ctx,input,file,append,add,claim,fetch,http,frame,work};
}

function comparison(t:TestContext) {
  const f=fixture(t);
  const originals=Array.from({length:8},(_,i)=>({type:"input_image",image_url:
    "data:image/png;base64,"+capacityPng(i+1,52+i).toString("base64")}));
  f.add({type:"message",role:"user",id:"uploads",content:originals.slice(0,4)},
    {type:"function_call",name:"imagegen",call_id:"gen",arguments:"{}"},
    {type:"function_call_output",call_id:"gen",output:originals.slice(4)});
  f.ctx.turnId="review";
  appendFileSync(f.file,turn("review")+line("turn_context",{turn_id:"review",disabled_plugin_ids:[]}));
  f.add({type:"message",role:"user",content:[{type:"input_text",text:"Compare all eight in reverse order."}]});
  const ids=originals.map((_,i)=>"IMG-00"+(i+1)).reverse();
  for(let i=0;i<4;i++){
    if(i===2)f.add({type:"message",role:"assistant",phase:"commentary",content:[
      {type:"output_text",text:"Fetching the next two pairs."}]});
    f.fetch("pair"+i,"helper",ids.slice(2*i,2*i+2));
  }
  const normal=f.http(500000);
  const pairs=(body:Buffer)=>JSON.parse(body.toString()).input.filter((v:Json)=>
    v.type==="custom_tool_call_output"&&v.call_id.startsWith("pair")).flatMap((v:Json)=>
      v.output.filter((p:Json)=>p.type==="input_image").map((p:Json)=>p.image_url));
  assert.deepEqual(pairs(normal.body),originals.map(p=>p.image_url).reverse());
  return {...f,limit:normal.body.length-1000,pairs};
}

test("eight earlier uploads and generated images stay together across helper calls, retry and revocation",t=>{
  const f=comparison(t);
  const tight=()=>f.http(f.limit);
  assert.equal(f.pairs(tight().body).length,8);
  f.work(4);
  const prefix=f.input.slice();
  assert.equal(f.pairs(tight().body).length,8);
  f.work(1);
  for(const bad of [{turn_id:"foreign"},{status:"in_progress"},{error:true},{output:"changed"}]){
    const input=structuredClone(f.input);
    Object.assign(input.at(-1)!,bad);
    assert.equal(f.pairs(f.http(f.limit,input).body).length,8);
  }
  const out=tight();
  assert.equal(out.report.foldedCopies,8);
  assert.equal(f.pairs(out.body).length,0);
  assert(out.body.length<=f.limit);
  assert.equal(f.pairs(f.http(500000).body).length,8);
  assert(out.body.equals(tight().body));
  out.confirm!();
  assert(out.body.equals(f.http(500000).body));
  assert.equal(f.pairs(f.http(f.limit,prefix).body).length,8);
  for(const opts of [{tools:[]},{tool_choice:"none"}])assert.equal(f.pairs(f.http(f.limit,f.input,opts).body).length,8);
  f.fetch("revisit","helper",["IMG-008","IMG-001"]);
  assert.deepEqual(f.http(500000).images.filter((id:string)=>id!=="gen"),["revisit"]);
  const at="2026-09-24T10:00:00Z";
  writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{},pinned:{"uploads#1":{id:"IMG-002",at}}},f.ctx.dir);
  assert.equal(f.pairs(tight().body).length,8);
});

test("a later reader revocation bars retiring a group on an uncompressed retry", t => {
  const f=comparison(t);
  f.work(5);
  const exec={type:"custom",name:"exec",description:"Use image(item).\n### `cam_view_image`\n"+
    "declare const tools: { cam_view_image(args: { ids: string[] }): Promise<unknown> };"};
  const inline=()=>f.http(f.limit,f.input,{tools:[exec]});
  const out=inline();
  assert.equal(out.report.foldedCopies,8);
  out.confirm!();
  const revoke=(turn_id:string)=>line("turn_context",{turn_id,disabled_plugin_ids:["codex-attachment-manager@local"]});
  appendFileSync(f.file,revoke("unrelated"));
  assert.equal(inline().report.foldedCopies,8);
  appendFileSync(f.file,revoke("review")+line("turn_context",{turn_id:"review",disabled_plugin_ids:[]}));
  assert.equal(f.pairs(inline().body).length,8);
  assert.equal(f.pairs(f.http(f.limit).body).length,8);
});

test("a helper returning only a split plan cannot close a pending comparison", t => {
  const f=comparison(t);
  const plan=imageBatchPlan(["IMG-001","IMG-002"].map(id=>({
    id,label:id,image:{mime:"image/png",base64Chars:3000}
  })),5000,"zh")!;
  for(let n=0;n<5;n++){
    const call_id="plan"+n;
    f.add({type:"custom_tool_call",name:"exec",call_id,input:"await compare(ids)"},
      {type:"custom_tool_call_output",call_id,output:[{type:"input_text",text:plan.content[0].text}]});
  }
  assert.equal(f.pairs(f.http(f.limit).body).length,8);
  const kept=[{type:"compaction",id:"batching",encrypted_content:"summary"}];
  appendFileSync(f.file,line("compacted",{replacement_history:kept}));
  assert.equal(f.http(500000,kept).report.compacted.resent.length,8);
});

test("a screenshot too large for a single MCP reply survives both pressure and regular rollover",t=>{
  const f=fixture(t);
  const url="data:image/jpeg;base64,"+"A".repeat(16*1024**2);
  const id="oversize";
  f.add({type:"function_call",name:"screenshot",call_id:id,arguments:"{}"},
    {type:"function_call_output",call_id:id,output:[{type:"input_image",image_url:url}]});
  f.append();
  assert(f.http(40000).images.includes(id));
  for(let i=0;i<15;i++)f.append();
  const result=f.http(32*1024**2);
  assert(result.images.includes(id));
  assert(result.images.length<17,"ordinary screenshots still roll over");
  assert(result.body.includes(url));
  writeSelection({threadId:THREAD,auto:false,unchecked:{"function_call_output:oversize#0":
    {id:"IMG-001",at:"2026-09-24T10:00:00Z"}}},f.ctx.dir);
  assert(!f.http(40000).images.includes(id),"an explicit exclusion still wins");
});

test("the verified original of an unreturnable screenshot still survives compaction", t=>{
  const f=fixture(t);
  const url="data:image/jpeg;base64,"+"A".repeat(16*1024**2);
  f.add({type:"function_call",name:"screenshot",call_id:"large",arguments:"{}"},
    {type:"function_call_output",call_id:"large",output:[{type:"input_image",image_url:url}]});
  const kept=[{type:"compaction",id:"large",encrypted_content:"summary"}];
  appendFileSync(f.file,line("compacted",{replacement_history:kept}));
  const result=f.http(32*1024**2,kept);
  assert.deepEqual(result.report.compacted?.resent,["IMG-001"]);
  assert(result.body.includes(url));
  const index=buildIndex(THREAD, readVerifiedThreadHistory(f.ctx.sessionsDir,THREAD));
  const [original]=index.images;
  index.aliases=new Map([["IMG-002",original]]);
  const view=rolloverIndex(index,index.turns);
  assert.equal(index.byKey.get(original.key),original);
  assert.equal(index.aliases.get("IMG-002"),original);
  assert(original.replaceable);
  assert(!view.images[0].replaceable);
  assert.equal(view.aliases?.get("IMG-002"),view.images[0]);
  assert.equal(view.byKey.get(original.key),view.images[0]);
  const mismatched=rolloverIndex({...index,byKey:new Map([[original.key,{...original}]])},index.turns);
  assert.equal(verifiedImages(mismatched).data(mismatched.images[0]),null);
});

test("an incomplete, relabelled or mixed comparison cannot cut the other batches",t=>{
  const f=comparison(t);
  f.work(5);
  for(const edit of [(p:Json[])=>p.pop(),(p:Json[])=>p[1].text+=" altered",
      (p:Json[])=>p[2].image_url=p[4].image_url,(p:Json[])=>p.push({type:"input_file",file_id:"extra"})]){
    const input=structuredClone(f.input);
    edit(input.find(item=>item.call_id==="pair1"&&item.output)!.output);
    assert.equal(f.http(f.limit,input).report.foldedCopies,undefined);
  }
  assert.equal(f.http(f.limit).report.foldedCopies,8);
});

test("compaction between the final page and the first comparison retains all eight originals",t=>{
  const f=comparison(t);
  const kept=[{type:"compaction",id:"all-eight",encrypted_content:"summary"}];
  appendFileSync(f.file,line("compacted",{replacement_history:kept}));
  const initial=f.http(500000,kept);
  assert.deepEqual(initial.report.compacted.resent,Array.from({length:8},(_,i)=>"IMG-00"+(i+1)));
  f.work(1);
  const advanced=[...kept,...f.input.slice(-2)];
  assert.deepEqual(f.http(500000,advanced).report.compacted.resent,[]);
  assert.equal(f.http(500000,advanced,{tools:[]}).report.compacted.resent.length,8);
  assert(initial.body.equals(f.http(500000,kept).body));
});

test("a committed comparison survives compaction only while its originals are readable",t=>{
  const f=comparison(t);
  f.work(5);
  f.http(f.limit).confirm!();
  const kept=[{type:"compaction",id:"old-eight",encrypted_content:"summary"}];
  appendFileSync(f.file,line("compacted",{replacement_history:kept}));
  const out=f.http(500000,kept);
  assert.equal(out.report.foldedCopies,8);
  assert.deepEqual(out.report.compacted.resent,[]);
  const disabled=f.http(500000,kept,{tool_choice:"none"});
  assert.equal(disabled.report.foldedCopies,undefined);
  assert.equal(disabled.report.compacted.resent.length,8);
});

for(const alias of [false,true])test("direct and unlabelled two-image fetches expire as a unit "+alias,t=>{
  const f=fixture(t);
  f.append();f.append();
  f.fetch("pair",alias,["IMG-002","IMG-001"]);
  f.work(5);
  assert.equal(f.http(34000).report.foldedCopies,2);
  f.fetch("again",alias,["IMG-001","IMG-002"]);
  assert.equal(f.http(70000).report.foldedCopies,undefined);
  f.work(10);
  const out=f.http(70000);
  assert.equal(out.report.foldedCopies,2);
  assert(out.images.includes("again")&&!out.images.includes("pair"));
});

for(const alias of [false,true])test("old copies only fold under pressure, stay gone on refetch, new copy survives "+alias,async t=>{
  const f=fixture(t);
  f.append();f.append();f.fetch("one",alias);
  for(let n=0;n<4;n++)f.append();
  assert.equal(f.http(30000).confirm,undefined);
  f.append();
  assert.equal(f.http(30000,f.input,{tool_choice:"none"}).confirm,undefined);
  assert.equal(f.http(30000,f.input,{tools:[]}).confirm,undefined);
  const normal=f.http(300000);
  assert(normal.images.includes("one"));
  if(!alias)for(const edit of [{arguments:'{"ids":["IMG-002"]}'},{namespace:"unknown"}]){
    const bad=structuredClone(f.input);
    Object.assign(bad[5],edit);
    assert.equal(f.http(30000,bad).confirm,undefined);
  }
  const ws=new WsTurn({...f.ctx,fullLimit:30000});
  const tight=await ws.prepare(f.frame());
  assert.equal(tight.stats.rewrite.foldedCopies,1);
  assert.deepEqual(visible(tight.data),["s7"]);
  assert(normal.body.equals(f.http(300000).body));
  ws.observe(done);
  assert.deepEqual(f.http(300000).images,["s7"]);
  // A receipt proves an earlier omission, not current access to a tool.
  for(const opts of [{tool_choice:"none"},{tools:[]}]) {
    const out=f.http(300000,f.input,opts);
    assert(out.images.includes("one"));
    assert.equal(out.report.foldedCopies,undefined);
    const body=bytes({...JSON.parse(f.frame().toString()),...opts});
    const retry=await new WsTurn(f.ctx).prepare(body);
    assert(visible(retry.data).includes("one"));
  }
  assert.deepEqual(f.http(300000).images,["s7"]);
  f.fetch("two",alias);
  const later=f.http(300000);
  assert.deepEqual(later.images,["s7","two"]);
  assert.equal(later.report.foldedCopies,1);
  assert.deepEqual(visible((await new WsTurn(f.ctx).prepare(f.frame())).data),later.images);
  const kept=[f.input[0],{type:"compaction",id:"a",encrypted_content:"ciphertext"}];
  appendFileSync(f.file,line("compacted",{replacement_history:kept}));
  // The last fetch followed s7. Only that still-unused fetch must be
  // delivered. A label-free Code Mode copy still reserves its alias number.
  const compacted=f.http(300000,kept);
  assert.deepEqual(compacted.report.compacted.resent,["IMG-001"]);
  const lastId=alias?"IMG-008":"IMG-007";
  assert(compacted.body.includes(lastId));
  assert(!compacted.body.includes(f.input.at(-3)!.output[0].image_url));
  const read=callTool("cam_view_image",{ids:[lastId]},f.claim("check-number"),f.ctx.sessionsDir);
  assert.equal(read.content[1].data,f.input.at(-3)!.output[0].image_url.split(",")[1]);
  assert.deepEqual(f.http(300000,kept,{tools:[]}).report.compacted.resent,["IMG-001",lastId]);
});

test("a folded copy does not force a later compacted resend, pins still do",t=>{
  const f=fixture(t);
  f.append();f.append();f.fetch("one");
  for(let n=0;n<5;n++)f.append();
  f.http(30000).confirm!();
  const kept=[f.input[0],{type:"compaction",id:"a",encrypted_content:"opaque"}];
  appendFileSync(f.file,line("compacted",{replacement_history:kept}));
  assert.deepEqual(f.http(300000,kept).report.compacted.resent,["IMG-007"]);
  assert.deepEqual(f.http(300000,kept,{tools:[]}).report.compacted.resent,["IMG-001","IMG-007"]);
  const restricted = structuredClone(tools);
  restricted.find(t => t.name === "cam_view_image")!.parameters.properties.ids.items.enum = ["IMG-999"];
  assert.deepEqual(f.http(300000,kept,{tools:restricted}).report.compacted.resent,["IMG-001","IMG-007"]);
  const at="2026-09-24T10:00:00Z";
  writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{},pinned:{"function_call_output:s1#0":{id:"IMG-001",at}}},f.ctx.dir);
  assert.deepEqual(f.http(300000,kept).report.compacted.resent,["IMG-001","IMG-007"]);
});

test("a missing part cannot make the fifth action count",t=>{
  const f=fixture(t);
  f.append();f.append();f.fetch("one");
  for(let n=0;n<4;n++)f.append(1,10);
  f.append(2,10);
  const partial=structuredClone(f.input);
  partial.at(-1)!.output.pop();
  assert.equal(f.http(13000,partial).confirm,undefined);
  assert.equal(f.http(13000).report.foldedCopies,1);
});

test("repeated comparison keeps the latest copy and extends the earlier lifetime to fifteen actions",t=>{
  const f=fixture(t);
  f.append();f.append();f.fetch("first");
  for(let n=0;n<14;n++)f.append();
  f.fetch("latest");
  assert.equal(f.http(44000).report.foldedCopies,undefined);
  f.append();
  const unknown=[{type:"function",name:"cam_view_image",parameters:{type:"object"}}];
  assert.equal(f.http(44000,f.input,{tools:unknown}).report.foldedCopies,undefined);
  const result=f.http(44000);
  assert.equal(result.report.foldedCopies,1);
  assert(result.images.includes("latest")&&!result.images.includes("first"));
});

test("price the combined replay before abbreviating diagnostics",async t=>{
  const f=fixture(t);
  const error="error: failed test\n"+"test passed\n".repeat(1000);
  for(const call_id of ["normal","error"])f.add(
    {type:"function_call",name:"run_tests",call_id,arguments:"{}"},
    {type:"function_call_output",call_id,output:call_id==="error"?error:"ran tests\n"+"test passed\n".repeat(1000)});
  for(let n=0;n<5;n++)f.append();
  const verify=(data:Buffer,limit:number)=>{
    const rows=JSON.parse(data.toString()).input;
    const text=(id:string)=>rows.find((v:Json)=>v.call_id===id&&v.output)?.output;
    assert(data.length<=limit);
    assert.match(text("normal"),/LOG-/);
    assert(text("error")===error,"the complete diagnostic still fits");
    assert(visible(data).includes("s5"));
  };
  const tight=f.http(26000);
  assert.equal(tight.report.omittedLogs,2);
  assert(tight.body.length<=26000);
  verify(f.http(36000).body,36000);
  const ws=new WsTurn({...f.ctx,fullLimit:36000});
  const out=await ws.prepare(f.frame());
  verify(out.data,36000);
  ws.observe(done);
  verify(f.http(300000).body,300000);
});

test("a large log is tried before sacrificing a recoverable copy",t=>{
  const f=fixture(t);
  f.append();f.append();f.fetch("one");
  f.add({type:"function_call",name:"run_tests",call_id:"log",arguments:"{}"},
    {type:"function_call_output",call_id:"log",output:"running\n"+"test passed\n".repeat(6000)});
  for(let n=0;n<5;n++)f.append();
  const result=f.http(44000);
  assert.equal(result.report.omittedLogs,1);
  assert(!result.report.foldedCopies);
  assert.deepEqual(result.images,["one","s7"]);
  result.confirm!();
  const later=f.http(300000);
  assert(result.body.equals(later.body));
});

test("a 413 can shrink an over-target replay with expired copies, subject to live reader permissions",t=>{
  const f=fixture(t);
  f.append();f.append();f.fetch("one");
  for(let n=0;n<5;n++)f.append();
  const book=new ReplayPressure();
  const send=(opts:Json={})=>{
    const pressure=book.open();
    const result=f.http(8192,f.input,opts,{pressure,ingressLimit:512*1024});
    return {...result,reject:()=>pressure.reject(result.body.length)};
  };
  const first=send();
  assert(first.images.includes("one"));
  first.reject();
  assert(send({tools:[]}).images.includes("one"));
  const retry=send();
  assert.deepEqual(retry.images,["s7"]);
  assert.equal(retry.report.foldedCopies,1);
  assert(retry.body.length>8192&&retry.body.length<first.body.length);
  retry.reject();
  const minimum=send();
  assert(minimum.body.equals(retry.body));
  const grown=send({metadata:{attempt:"10"}});
  assert.deepEqual(grown.images,["s7"]);
  assert.equal(grown.report.foldedCopies,1);
  assert(f.http(500000).images.includes("one"));
  minimum.confirm!();
  assert(f.http(500000).body.equals(retry.body));
  assert(f.http(500000,f.input,{tool_choice:"none"}).images.includes("one"));
});

test("unconfirmed log cut and an acknowledged cut take different reconnect paths",async t=>{
  const f=fixture(t);
  const payload="start\n"+"violin\n".repeat(3800)+"done\n";
  for(const call_id of ["a","b","c"])f.add({type:"function_call",name:"inspect_layout",call_id,arguments:"{}"},
    {type:"function_call_output",call_id,output:payload});
  const managed=new WsTurn({...f.ctx,fullLimit:39000});
  const out=await managed.prepare(f.frame());
  assert.equal(out.stats.rewrite.omittedLogs,2);
  const id=out.data.toString().match(/LOG-[a-f0-9]{32}/)![0];
  const read=()=>callTool("cam_read_log",{id,start:2048,count:1},f.claim("lookup"),f.ctx.sessionsDir);
  assert(read().isError);
  assert.equal(f.http(200000).report.omittedLogs,undefined);
  managed.observe(done);
  assert.equal(JSON.parse(read().content[0].text).text,"violin\n");
  assert.equal(f.http(200000).report.omittedLogs,2);
  assert((await new WsTurn(f.ctx).prepare(f.frame())).data.equals(out.data));
  assert.equal(f.http(200000,f.input.slice(0,-2)).report.omittedLogs,undefined);
});
