// Synthetic text-only CLI rollouts, one server-owned socket per test.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { THREAD, line, startThread, turn } from "./testfixtures.ts";

type Json = Record<string,any>;
const bytes=(v:Json)=>Buffer.from(JSON.stringify(v));
const user=(n:number)=>({type:"message",role:"user",id:"u"+n,content:[{type:"input_text",text:"Again."}],
  internal_chat_message_metadata_passthrough:{turn_id:"t"+n,content_item_kinds:["user.text"]}});
const settings=(n:number,extra:Json={})=>line("turn_context",{turn_id:"t"+n,root_turn_id:"t"+n,
  disabled_plugin_ids:[],sandbox_policy:{type:"read-only"},...extra});
const reply=(n:number,text="OK")=>({type:"message",role:"assistant",id:"m"+n,status:"completed",
  content:[{type:"output_text",text,annotations:[]}]});
const complete=(n:number,output:Json[]=[reply(n)])=>bytes({type:"response.completed",
  response:{status:"completed",id:"r"+n,output}});
const frame=(n:number,input:Json[]=[user(n)],extra:Json={})=>bytes({type:"response.create",model:"offline",
  previous_response_id:n>1?"r"+(n-1):undefined,client_metadata:{thread_id:THREAD,session_id:THREAD,turn_id:"t"+n,
    root_turn_id:"t"+n,"x-codex-turn-metadata":JSON.stringify({turn_id:"t"+n,session_id:THREAD,root_turn_id:"t"+n,
      turn_started_at_unix_ms:n,model:"offline",sandbox:"read-only"})},input,...extra});
const record=(v:Json)=>line("response_item",v);
const boundary=(n:number)=>record(reply(n))+line("event_msg",{type:"task_complete",turn_id:"t"+n})+
  line("event_msg",{type:"thread_settings_applied"})+turn("t"+(n+1));
function setup(t:TestContext,extra:Json={},first:Json[]=[user(1)]) {
  const root=mkdtempDisposableSync(join(tmpdir(),"cam-text-"));
  t.after(()=>root.remove());
  const dir=join(root.path,"selection"),sessionsDir=join(root.path,"sessions");
  const file=startThread(sessionsDir,THREAD,{source:"cli"},0,turn("t1")+settings(1)+first.map(record).join(""));
  const save=(autoAt:string)=>writeSelection({threadId:THREAD,auto:true,autoAt,unchecked:{}},dir);
  save("2026-09-24T10:00:00Z");
  const socket=new WsTurn({dir,sessionsDir,threadId:THREAD,...extra});
  const append=(data:string)=>appendFileSync(file,data);
  return {socket,append,save};
}

test("completed short text keeps the exact native deltas across user turns and remains idle between prompts",async t=>{
  const first=[{type:"additional_tools",role:"developer",tools:[{type:"function",name:"inspect"}]},
    user(1),{type:"configuration_update",reasoning:{effort:"low"}}];
  const {socket,append}=setup(t,{},first);
  for (let n=1;n<=3;n++) {
    if (n>1) append(boundary(n-1)+settings(n)+record(user(n)));
    const data=frame(n,n===1?first:undefined);
    const sent=await socket.prepare(data);
    assert(socket.busy);
    assert.equal(sent.data,data);
    assert.equal(sent.stats.delta,n>1);
    socket.checkSelection();
    socket.observe(bytes({type:"response.output_item.done",item:reply(n)}));
    assert.equal(socket.observe(complete(n)),false);
    assert(!socket.busy);
  }
});

test("an unconfirmed or mismatched answer, a changed setting and intervening records never validate a text delta",async t=>{
  const {socket,append}=setup(t);
  await socket.prepare(frame(1));
  await assert.rejects(socket.prepare(frame(2)),/concurrent/);
  socket.observe(complete(1));
  append(boundary(1)+settings(2)+record(user(2)));
  await assert.rejects(socket.prepare(frame(2,undefined,{previous_response_id:"other"})),/unknown response/);
  await assert.rejects(socket.prepare(frame(2,undefined,{model:"other"})),/unverified/);
  await assert.rejects(socket.prepare(frame(2,[{...user(2),id:"different"}])),/unverified/);
  await assert.rejects(socket.prepare(frame(2,[user(2),user(2)])),/unverified/);
  await assert.rejects(socket.prepare(frame(2,[{...user(2),content:[{type:"input_image",file_id:"file"}]}])),/unverified|HTTP/);
  for (const data of [
    boundary(1).replace('"OK"','"changed"')+settings(2),
    boundary(1)+settings(2,{disabled_plugin_ids:["codex-attachment-manager@local"]}),
    boundary(1)+settings(2,{sandbox_policy:{type:"other"}}),
    record(reply(1))+turn("t2")+settings(2),
    boundary(1)+line("compacted",{replacement_history:[]})+settings(2),
    boundary(1)+settings(2)+record({type:"function_call",name:"inspect",call_id:"a"}),
    boundary(1)+settings(2)+turn("t3"),
    boundary(1)+settings(2)+record(user(2))+line("event_msg",{type:"turn_aborted"}),
  ]) {
    const s=setup(t);
    await s.socket.prepare(frame(1));
    s.socket.observe(complete(1));
    s.append(data+record(user(2)));
    await assert.rejects(s.socket.prepare(frame(2)),/unverified/);
  }
});

test("a tool first requested after a text continuation stays in its turn and ends reuse",async t=>{
  const {socket,append}=setup(t);
  await socket.prepare(frame(1));
  socket.observe(complete(1));
  append(boundary(1)+settings(2)+record(user(2)));
  await socket.prepare(frame(2));
  const call={type:"function_call",name:"inspect",call_id:"a",arguments:"{}"};
  const result={type:"function_call_output",call_id:"a",output:"done"};
  assert(!socket.observe(complete(2,[call])));
  assert(socket.busy);
  append(record(call)+record(result));
  const next=frame(2,[result],{previous_response_id:"r2"});
  assert.equal((await socket.prepare(next)).data,next);
  assert(socket.observe(complete(3)));
  await assert.rejects(socket.prepare(frame(3,undefined,{previous_response_id:"r3"})),/unverified prefix/);
});

test("a handoff, a selection change or tool history cannot take the text shortcut",async t=>{
  const {socket,append,save}=setup(t,{handoff:async (id:string,_:Json,delta:boolean)=>
    id==="t2" && !delta ? {brief:"transfer"} : null});
  await socket.prepare(frame(1));
  socket.observe(complete(1));
  append(boundary(1)+settings(2)+record(user(2)));
  await assert.rejects(socket.prepare(frame(2)),/handoff needs full input/);
  save("2026-09-24T11:00:00Z");
  await assert.rejects(socket.prepare(frame(2)),/selection changed/);
  const call={type:"function_call",name:"inspect",call_id:"a",arguments:"{}"};
  const history=[user(1),call,{type:"function_call_output",call_id:"a",output:"text"}];
  const s=setup(t,{},history);
  await s.socket.prepare(frame(1,history));
  assert(s.socket.observe(complete(1)));
  await assert.rejects(s.socket.prepare(frame(2)),/unverified prefix/);
  const other=setup(t);
  await other.socket.prepare(frame(1));
  other.socket.observe(bytes({type:"response.output_item.done",item:reply(1,"different")}));
  assert(other.socket.observe(complete(1)));
  await assert.rejects(other.socket.prepare(frame(2)),/unverified prefix/);
});
