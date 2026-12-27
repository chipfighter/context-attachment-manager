import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { readLoop } from "../../plugin/src/core/read-loop.ts";
import { imageDigest } from "../../plugin/src/core/images.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { repeatedRead } from "../../plugin/src/adapters/codex/read-guard.ts";
import { callTool, toolsFor } from "../../plugin/src/mcp-codex.ts";
import { blue, line, red, startThread, THREAD, turn, upload } from "./testfixtures.ts";

test("allow real comparisons, bound exact loops, and ignore an unrelated prefix", () => {
  for (const [sequence, stop] of [
    ["AAA", 0], ["AAAA", 4], ["ABAB", 0], ["ABABA", 5], ["ABCABC", 0], ["ABCABCA", 7],
    ["AABBAAB", 7], ["AAABBB", 0], ["ABABC", 0], ["ABCABCD", 0], ["AABAACAADAA", 0],
  ] as const) {
    const history = ["other"];
    let first = 0;
    for (const key of sequence) {
      if (readLoop(history, key)) { first = history.length; break; }
      history.push(key);
    }
    assert.equal(first, stop, sequence);
  }
});

type Json = Record<string, any>;
const text = (text: string) => ({ type: "input_text", text });
const call = (call_id: string, input: string) => ({type:"custom_tool_call", namespace:"functions", name:"exec",
  id:"ctc_" + call_id, call_id, input});
const result = (call_id: string, output: Json[]) => ({type:"custom_tool_call_output", call_id, output});
const row = (item: Json) => line("response_item", item);
const user = (s: string) => ({type:"message",role:"user",id:s,content:[text(s)]});
const context = (id: string) => turn(id) + line("turn_context", {turn_id:id,disabled_plugin_ids:[]});
const asInput = (part: Json) => part.type === "text" ? text(part.text)
  : { type:"input_"+part.type, [part.type+"_url"]:"data:"+part.mimeType+";base64,"+part.data };
function fixture(t: TestContext) {
  const temp=mkdtempDisposableSync(join(tmpdir(),"cam-reads-"));
  const env=process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR=temp.path;
  t.after(()=>{
    if(env===undefined)delete process.env.CAM_DATA_DIR;
    else process.env.CAM_DATA_DIR=env;
    temp.remove();
  });
  const dir=join(temp.path,"selection"),sessions=join(temp.path,"sessions");
  const selection={threadId:THREAD,auto:true,autoSince:"2026-01-01T00:00:00Z",unchecked:{}};
  writeSelection(selection,dir);
  const sound = (n: number) => {
    const header=Buffer.from("52494646a402000057415645666d74201000000001000100803e0000007d0000020010006461746180020000","hex");
    return asInput({type:"audio",mimeType:"audio/wav",data:Buffer.concat([header,Buffer.alloc(640,n)]).toString("base64")});
  };
  const input=[user("start"),call("src","source()"),result("src",[sound(0),sound(1),sound(2)]),
    call("notes","notes()"),result("notes",[text("done")])];
  const file=startThread(sessions,THREAD,{session_id:THREAD},0,context("a")+input.map(row).join(""));
  const tool=toolsFor("en").find(t=>t.name==="cam_read_audio")!;
  const tools=[{type:"function",name:tool.name,parameters:tool.inputSchema}];
  const req=Buffer.from(JSON.stringify({input,tools}));
  const ids=rewriteBody(req,undefined,THREAD,sessions,dir,"a").body.toString().match(/AUD-[\da-f-]+/g)!;
  assert.equal(ids.length,3);
  const add=(s:string)=>appendFileSync(file,s);
  let seq=0, active="a";
  const nextTurn=()=>{ active="b"; add(context(active)+row(user("new"))); };
  function begin(program:string, banner="Script completed\nWall time 0.3 seconds\nOutput:\n") {
    const id="r"+(++seq);
    add(row({type:"reasoning"})+row(call(id,program)));
    const read=(name:string,args:Json,callId="inner0")=>callTool(name,args,{
      threadId:THREAD, itemId:"ctc_"+id,callId,plugin_id:PLUGIN_ID,
      "x-codex-turn-metadata":{thread_id:THREAD,session_id:THREAD,turn_id:active},
    },sessions);
    const end=(content:Json[])=>add(row(result(id,[text(banner),...content.map(asInput)])));
    return {read,end};
  }
  function hear(which:number[],program=which.join(","),range={}) {
    const {read,end}=begin(program);
    const content=which.flatMap((i,n)=>{
      const got=read("cam_read_audio",{id:ids[i],...range},"nested"+n);
      assert.equal(got.isError,false);
      return got.content;
    });
    end(content);
    return content.map(p=>p.type).join(",");
  }
  function replayId(callId:string) {
    const input=readFileSync(file,"utf8").trim().split("\n").map(s=>JSON.parse(s))
      .filter(r=>r.type==="response_item").map(r=>r.payload);
    const raw=Buffer.from(JSON.stringify({input,tools}));
    const body=rewriteBody(raw,undefined,THREAD,sessions,dir,active).body;
    const call=JSON.parse(body.toString()).input.find((r:Json)=>r.call_id===callId && r.output);
    const id=call?.output[1]?.text?.match(/AUD-[\da-f-]+/)?.[0];
    assert.ok(id);
    return id as string;
  }
  return {ids,add,begin,hear,nextTurn,dir,selection,replayId};
}

test("a comparison is one outer result, repeated pairs stop, new members and a new user action remain available", t=>{
  const {hear,add,nextTurn}=fixture(t);
  for(let n=0;n<2;n++){
    assert.equal(hear([1,2]),"audio,audio");
    assert.equal(hear([0]),"audio");
  }
  assert.equal(hear([1,2]),"text,text");
  assert.equal(hear([0]),"text");
  assert.equal(hear([1,2,0]),"audio,audio,audio");
  for(let i=0;i<3;i++) assert.equal(hear([1]),"audio");
  assert.equal(hear([1]),"text");
  add(row(user("listen again")));
  for(let i=0;i<3;i++) assert.equal(hear([1]),"audio");
  nextTurn();
  assert.equal(hear([1]),"audio");
});

test("full-span aliases count once, equal PCM at different positions does not, and transport retries do not consume reads", t=>{
  const {hear,ids,begin}=fixture(t);
  const first=begin("listen");
  let got: Json;
  for(let i=0;i<9;i++){
    got=first.read("cam_read_audio",{id:ids[0]});
    assert.equal(got.content[0].type,"audio");
  }
  first.end(got!.content);
  assert.equal(hear([0],"listen",{startMs:0,endMs:20}),"audio");
  assert.equal(hear([0],"listen"),"audio");
  assert.equal(hear([0],"listen"),"text");
  for (let i=0;i<10;i++) assert.equal(hear([0],"listen",{startMs:i,endMs:i+5}),"audio");
});

test("failed, discarded or altered outputs and compaction break the chain", t=>{
  const {hear,ids,begin,add}=fixture(t);
  for(const output of [[],[{type:"text",text:"another observation"}],[{type:"audio",mimeType:"audio/wav",data:"AAAA"}]]) {
    for(let i=0;i<2;i++)assert.equal(hear([0]),"audio");
    const {read,end}=begin("0");
    assert.equal(read("cam_read_audio",{id:ids[0]}).content[0].type,"audio");
    end(output);
    assert.equal(hear([0]),"audio");
    add(line("compacted",{replacement_history:[user("summary")]}));
  }
  for(let i=0;i<3;i++)assert.equal(hear([0]),"audio");
  add(line("compacted",{replacement_history:[user("second summary")]}));
  assert.equal(hear([0]),"audio");
});

test("image batches preserve order, missing entries and later access checks", t=>{
  const {add,begin,dir,selection}=fixture(t);
  add(upload("img","a",[["a.png",red],["b.png",blue]]));
  function view(...ids:string[]) {
    const {read,end}=begin("review");
    const result=read("cam_view_image",{ids});
    end(result.content);
    return [result.isError,...result.content.map((p:Json)=>p.type)];
  }
  assert.deepEqual(view(),[true,"text"]);
  const pair=[false,"text","image","text","image"];
  for(let i=0;i<3;i++)assert.deepEqual(view("IMG-001","IMG-002"),pair);
  assert.deepEqual(view("IMG-001","IMG-002"),[false,"text"]);
  assert.deepEqual(view("IMG-002","IMG-001"),pair);
  for(let i=0;i<5;i++)assert.deepEqual(view("IMG-001","IMG-009"),[false,"text","image","text"]);
  writeSelection({...selection,auto:false},dir);
  assert.deepEqual(view("IMG-001"),[true,"text"]);
});

test("a re-numbered replay of one verified source counts, a different result after a stop resets the guard", t=>{
  const {ids,begin,replayId}=fixture(t);
  function read(id:string, forwarded?:Json[]) {
    const {read,end}=begin("listen('"+id+"')","Script completed\nWall time: 0.05 seconds\nOutput:\n");
    const response=read("cam_read_audio",{id});
    end(forwarded??response.content);
    return response.content[0].type;
  }
  assert.equal(read(ids[0]),"audio");
  assert.equal(read(ids[0]),"audio");
  const alias=replayId("r1");
  assert.notEqual(ids[0],alias);
  assert.equal(read(alias),"audio");
  assert.equal(read(replayId("r2"),[{type:"text",text:"new information"}]),"text");
  assert.equal(read(ids[0]),"audio");
});

test("a single long Code Mode operation has a separate bound, even after history rotation", t=>{
  const {ids,begin}=fixture(t);
  const {read}=begin("loop()");
  for(let n=0;n<98;n++){
    const result=read("cam_read_audio",{id:ids[0]},"inner"+n);
    assert.equal(result.content[0].type,n<6?"audio":"text");
  }
  assert.equal(read("cam_read_audio",{id:ids[1]},"new").content[0].type,"audio");
});

test("a previously stopped script can ask for a different comparison or a different audio range", t=>{
  const {hear,begin,ids}=fixture(t);
  for(let n=0;n<3;n++)assert.equal(hear([0]),"audio");
  assert.equal(hear([0]),"text");
  assert.equal(hear([0,1]),"audio,audio");
  assert.equal(hear([0],"0",{startMs:1,endMs:3}),"audio");
  const {read}=begin("0");
  assert.equal(read("cam_read_audio",{id:ids[0],startMs:1,endMs:99}).isError,true);
});

test("mixed outputs cannot drop an entire text-only read and count it as delivered", t=>{
  const {selection,dir}=fixture(t);
  const items: Json[]=[];
  const image={type:"image",mimeType:"image/png",data:red.toString("base64")};
  for(let i=0;i<5;i++){
    const item=call("mixed"+i,"logAndImage()");
    const index={items,fetch:{item,turn:"a",start:0}};
    assert.equal(repeatedRead(index,selection,dir,"log",["log"],[{type:"text",text:"page"}],"repeat"),false);
    assert.equal(repeatedRead(index,selection,dir,"img",["img"],[image],"repeat"),false);
    const part=asInput(image);
    imageDigest(part,image.data,image.mimeType);
    items.push(item,result(item.call_id,[part]));
  }
});
