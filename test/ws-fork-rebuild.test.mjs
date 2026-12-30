// Input proof only. No listener, client or provider.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(),"cam-rebuild-"));
after(()=>rmSync(home,{recursive:true,force:true}));
Object.assign(process.env,{HOME:home,USERPROFILE:home,CAM_DATA_DIR:join(home,"data"),CODEX_HOME:join(home,"codex")});
const { forkItem, verifyFork } = await import("../plugin/src/adapters/codex/ws-fork.ts");
const { rewriteWsPayload, stillSelected } = await import("../plugin/src/adapters/codex/ws-input.ts");
const { codexRequestReader } = await import("../plugin/src/adapters/codex/request-reader.ts");
const { writeSelection } = await import("../plugin/src/core/selection.ts");

const parent="11111111-2222-3333-4444-555555555555", threadId="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const turnId="current", meta="internal_chat_message_metadata_passthrough";
const text = text => ({type:"input_text",text});
const stamp = turn_id => ({turn_id,create_time:12.25});
const call = id => ({type:"custom_tool_call",id:"call-"+id,name:"exec",call_id:id,status:"completed",input:"text(1)"});
const receipt = id => ({type:"custom_tool_call_output",id:"out-"+id,call_id:id,output:[text("one"),text("two")],
  [meta]:stamp(turnId)});

function fixture(change="") {
  const dir=mkdtempSync(join(home,"f-")), sessionsDir=join(dir,"sessions");
  const day=new Date().toISOString().slice(0,10), folder=join(sessionsDir,...day.split("-"));
  mkdirSync(folder,{recursive:true});
  const path = id => join(folder,"rollout-"+day+"T00-00-00-"+id+".jsonl");
  const line=(type,payload)=>JSON.stringify({type,payload})+"\n";
  const append=(type,payload)=>appendFileSync(path(threadId),line(type,payload));
  const photo={type:"input_image",image_url:"data:image/png;base64,"+Buffer.alloc(8192,1).toString("base64")};
  const upload={type:"message",id:"a",role:"user",content:[text("photo"),photo],[meta]:stamp("initial")};
  const tools={type:"additional_tools",id:"tools",role:"developer",tools:[{type:"namespace",name:"functions"}]};
  const marker={type:"compaction",id:"summary",encrypted_content:"opaque"};
  const replacement=[tools,upload,marker];
  const fetch={...call("fetch"),[meta]:stamp("retrieve"),input:'await show(["IMG-001"])'};
  const crossing=change==="parent call";
  const disabled=change==="disabled before cut";
  const middle=disabled || change==="midturn cut";
  const begin=line("event_msg",{type:"task_started",turn_id:"retrieve"});
  const context=line("turn_context",{turn_id:"retrieve",disabled_plugin_ids:[]});
  const base=line("session_meta",{id:parent,source:"cli"})+line("event_msg",{type:"task_started",turn_id:"initial"})+
    line("response_item",upload)+line("event_msg",{type:"task_complete",turn_id:"initial"})+
    (middle?"":line("compacted",{replacement_history:replacement}))+
    (crossing?begin+context+line("response_item",fetch):"");
  const boundary=base.trim().split("\n").length;
  writeFileSync(path(parent),base);
  append("session_meta",{id:threadId,source:"cli",forked_from_id:parent,history_base:{
    thread_id:parent,end_ordinal_exclusive:boundary,end_byte_offset:Buffer.byteLength(base)}});
  const start = turn_id => {
    append("event_msg",{type:"task_started",turn_id});
    append("turn_context",{turn_id,disabled_plugin_ids:[],
      ...(change==="owner" && turn_id==="retrieve" ? {thread_id:parent} : {})});
  };
  const input=[...replacement];
  function add(item) { append("response_item",item);input.push(item); }
  if (["interrupted","reuse","interleaved"].includes(change)) {
    start("old");
    add(call(change==="reuse"?"fetch":"abandoned"));
    if (change==="interleaved") add({type:"message",role:"user",content:[text("unverified")]});
    append("event_msg",{type:"thread_settings_applied"});
  }
  if (crossing) input.push(fetch);
  else if (middle) {
    append("event_msg",{type:"task_started",turn_id:"retrieve"});
    append("turn_context",{turn_id:"retrieve",disabled_plugin_ids:disabled?["codex-attachment-manager"]:[]});
    append("compacted",{replacement_history:replacement});
    append("turn_context",{turn_id:"retrieve",disabled_plugin_ids:[]});
    add(fetch);
  }
  else { start("retrieve");add(fetch); }
  const copied=change==="bytes" ? {...photo,image_url:photo.image_url.replace(",A",",Z")} : photo;
  add({...receipt(change==="orphan"?"other":"fetch"),[meta]:stamp("retrieve"),
    output:[text("Script completed"),...(change==="stdout"?[text("progress")]:[]),
      text("[Image IMG-001 fetched original | image/png]"),copied,...(change==="stdout"?[text("done")]:[])]});
  function audio(turn) {
    add({...call("listen"),[meta]:stamp(turn)});
    const part={type:"input_audio",audio_url:"data:audio/wav;base64,"+Buffer.alloc(8192,2).toString("base64")};
    add({...receipt("listen"),[meta]:stamp(turn),output:[text("listen"),part]});
    if (change==="changed audio") part.audio_url=part.audio_url.replace(",A",",B");
  }
  if (change==="audio" || change==="changed audio") audio("retrieve");
  if (change==="disabled") append("turn_context",{turn_id:"retrieve",disabled_plugin_ids:["codex-attachment-manager"]});
  append("event_msg",{type:"task_complete",turn_id:"retrieve"});
  start(turnId);
  add({type:"message",id:"prompt",role:"user",content:[text("next"),...(change==="active"?[photo]:[])]});
  if (change==="current audio") audio(turnId);
  if (change==="notification" || change==="changed notification") {
    const note={type:"agent_message",id:"notice",author:"sender",recipient:"receiver",
      [meta]:stamp(turnId),content:[text("ready")]};
    add(note);
    if (change==="changed notification") note.content[0].text="modified";
  }
  if (change==="open") add(call("pending"));
  if (change==="tools") tools.tools[0].name="other";
  if (change==="order") [input[3],input[4]]=[input[4],input[3]];
  if (change==="marker") marker.encrypted_content="different";
  writeSelection({threadId,unchecked:{},auto:true,inheritedFrom:parent},dir);
  const verifiedFork=verifyFork(sessionsDir,threadId,parent,{thread_id:threadId,turn_id:turnId,
    request_kind:"turn",history_initialization:"warm_fork",forked_from_thread_id:parent,forked_from_ordinal_exclusive:boundary},
    undefined,true);
  assert.ok(verifiedFork);
  const ctx={threadId,turnId,dir,sessionsDir,verifiedFork};
  const reader=codexRequestReader(sessionsDir,threadId,parent,true,true);
  reader.write(Buffer.from(JSON.stringify({type:"response.create",input})));
  const {json}=reader.finish();
  const check=reader.check(json.input,0);
  const result=rewriteWsPayload(json,{...ctx,checkOmissions:change==="unchecked"?undefined:check.verify});
  if (result.ok) check.assertApproved();
  return {result,ctx,append};
}

test("a complete fork replay can keep only same-turn verified text receipts",()=>{
  const {result,ctx,append}=fixture();
  assert.ok(result.ok,result.reason);
  assert.ok(result.prefix.forkTextOnly);
  assert.ok(!result.prefix.text && !result.prefix.toolContinuation && !result.prefix.crossTurn);
  assert.deepEqual(result.report.copies,["IMG-001"]);
  assert.doesNotMatch(JSON.stringify(result.json),/data:image/);
  assert.ok(stillSelected(ctx,result.prefix));
  const reasoning={type:"reasoning",id:"r",summary:[],encrypted_content:"x".repeat(6000)};
  const message={type:"message",id:"m",phase:"commentary",role:"assistant",content:[{type:"output_text",text:"running"}]};
  const next=call("next"), output=receipt("next");
  const completed=[reasoning,message,next].reduce((digest,item)=>forkItem(digest,item),undefined);
  append("response_item",{...reasoning,[meta]:{turn_id:turnId}});
  append("response_item",{...message,[meta]:{...stamp(turnId),content_item_kinds:["unknown"]}});
  append("response_item",{...next,[meta]:stamp(turnId)});
  append("response_item",output);
  const delta=(item,overrides={})=>rewriteWsPayload({type:"response.create",previous_response_id:"r",input:[item]},
    {...ctx,calls:["next"],forkOutput:completed,...overrides},result.prefix);
  assert.ok(!delta({...output,output:[text("different")]}).ok);
  assert.ok(!delta({...output,[meta]:{...stamp(turnId),create_time:13}}).ok);
  assert.ok(!delta(output,{turnId:"other"}).ok);
  assert.ok(!delta(output,{forkOutput:forkItem(undefined,next)}).ok);
  const ok=delta(output);
  assert.ok(ok.ok,ok.reason);
  assert.ok(ok.prefix.forkTextOnly && !ok.prefix.toolContinuation);
  assert.ok(stillSelected(ctx,ok.prefix));
  const command=call("command"), report=receipt("command");
  const notice={type:"message",id:"notice",role:"developer",content:[text("sessions")],
    [meta]:{...stamp(turnId),content_item_kinds:["exec.command_sessions"],
      content_item_metadata:[{provenance:{type:"harness",hook:false}}]}};
  for (const row of [command,report,notice]) append("response_item",row);
  const step=input=>rewriteWsPayload({type:"response.create",previous_response_id:"next",input},
    {...ctx,calls:["command"],forkOutput:forkItem(undefined,command)},ok.prefix);
  assert.ok(!step([report]).ok);
  assert.ok(!step([report,{...notice,content:[text("changed")]}]).ok);
  const announced=step([report,notice]);
  assert.ok(announced.ok,announced.reason);
  assert.ok(stillSelected(ctx,announced.prefix));
  append("turn_context",{turn_id:turnId,disabled_plugin_ids:["codex-attachment-manager"]});
  assert.ok(!stillSelected(ctx,announced.prefix));
});

test("worker replay rejects changed, incomplete, disabled or active material",()=>{
  for (const change of ["bytes","orphan","disabled","active","open","tools","order","marker","unchecked","reuse","interleaved",
    "owner","parent call","disabled before cut","changed notification"])
    assert.equal(fixture(change).result.ok,false,change);
});

test("a fork retains ordinary output beside an exact historical copy and verifies the final notice",()=>{
  for (const mode of ["stdout","notification","midturn cut"]) {
    const {result}=fixture(mode);
    assert.ok(result.ok,result.reason);
    assert.ok(result.prefix.forkTextOnly);
    if (mode==="stdout") {
      const receipt=result.json.input.find(i=>i.type==="custom_tool_call_output");
      assert.equal(receipt.output[1].text,"progress");
      assert.equal(receipt.output.at(-1).text,"done");
    }
  }
});

test("local timestamps on a completed function call are scoped to the exact current turn",async()=>{
  const {forkMatches}=await import("../plugin/src/adapters/codex/ws-fork.ts");
  const request={type:"function_call",name:"wait",arguments:"{}",call_id:"next",status:"completed"};
  const proof=forkItem(undefined,request);
  const rows=stamp=>[{type:"response_item",payload:{...request,[meta]:stamp}}];
  assert.ok(forkMatches(rows(stamp(turnId)),proof,turnId,true));
  assert.ok(!forkMatches(rows(stamp(turnId)),proof,turnId,false));
  assert.ok(!forkMatches(rows(stamp("previous")),proof,turnId,true));
  assert.ok(!forkMatches(rows({...stamp(turnId),unknown:true}),proof,turnId,true));
  assert.ok(forkMatches(rows({turn_id:turnId}),proof,turnId,false));
});

test("a new task can close an abandoned call without permitting a late result",()=>{
  const {result}=fixture("interrupted");
  assert.ok(result.ok,result.reason);
  assert.ok(result.prefix.forkTextOnly);
});

test("only exact historical tool audio can accompany a fully omitted visual replay",()=>{
  const {result}=fixture("audio");
  assert.ok(result.ok,result.reason);
  const clips=result.json.input.flatMap(item=>Array.isArray(item.output)
    ? item.output.filter(p=>p.type==="input_audio") : []);
  assert.deepEqual(clips,[{type:"input_audio",audio_url:"data:audio/wav;base64,"+Buffer.alloc(8192,2).toString("base64")}]);
  for (const change of ["current audio","changed audio"]) assert.equal(fixture(change).result.ok,false,change);
});
