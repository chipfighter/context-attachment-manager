import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, {type TestContext} from "node:test";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { callTool,toolsFor } from "../../plugin/src/mcp-codex.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityFixture } from "./eval-v20-capacity.ts";
import { line,THREAD } from "./testfixtures.ts";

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
  const claim=(callId:string)=>({threadId:THREAD,callId,"x-codex-turn-metadata":{thread_id:THREAD,turn_id:"t"}});
  function fetch(call_id:string,alias=false) {
    const args={ids:["IMG-001"]};
    add(alias?{type:"custom_tool_call",namespace:"functions",name:"exec",call_id,
      input:'const r=await tools.cam_view_image({ids:["IMG-001"]});for(const p of r.content)if(p.type==="image")image(p);'}:
      {type:"function_call",name:"cam_view_image",call_id,arguments:JSON.stringify(args)});
    const result=callTool("cam_view_image",args,claim(call_id),ctx.sessionsDir);
    assert.equal(result.isError,false);
    const output=result.content.filter((p:Json)=>!alias||p.type==="image").map((p:Json)=>p.type==="text"
      ?{type:"input_text",text:p.text}:{type:"input_image",image_url:"data:"+p.mimeType+";base64,"+p.data});
    assert.deepEqual(output.at(-1),input[2].output[0]);
    add({type:alias?"custom_tool_call_output":"function_call_output",call_id,output});
  }
  function http(limit:number,items=input,opts:Json={}) {
    let confirm:(()=>void)|undefined;
    const result=rewriteBody(bytes({tools,input:items,...opts}),undefined,THREAD,ctx.sessionsDir,ctx.dir,"t",
      null,undefined,{replayBudget:{dir:ctx.dir,limit,stage:fn=>{assert(!confirm);confirm=fn;}}});
    return {...result,confirm,images:visible(result.body)};
  }
  const frame=(items=input)=>bytes({type:"response.create",tools,input:items,client_metadata:{thread_id:THREAD,turn_id:"t"}});
  return {ctx,input,file,append,add,claim,fetch,http,frame};
}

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
