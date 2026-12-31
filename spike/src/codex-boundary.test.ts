// User images are protected throughout the original tool turn. A verified
// compaction can separately remove the prefix and restore the image index.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteIndexedInput } from "../../plugin/src/adapters/codex/engine.ts";
import { loadRequestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { protectPrefix } from "./codex-boundary-fixture.ts";
import { assistant, blue, line, red, startThread, THREAD, turn, upload } from "./testfixtures.ts";

test("a verified original batch keeps the 12 tool exchanges byte-stable only until the host replaces history",()=>{
  using temp=mkdtempDisposableSync(join(tmpdir(),"cam-tool-prefix-"));
  const sessions=temp.path;
  const calls=Array.from({length:12},(_,i)=>{
    const call_id="read-"+i;
    return line("response_item",{type:"function_call",name:"inspect",call_id,arguments:"{}"})+
      line("response_item",{type:"function_call_output",call_id,output:("row "+i+"\n").repeat(1000)});
  }).join("");
  const first=turn("a")+upload("screens","a",[["a.png",red],["b.png",blue]])+calls;
  const file=startThread(sessions,THREAD,{source:"cli"},0,first);
  const input=(body:string)=>body.trim().split("\n").map(s=>JSON.parse(s)).filter(r=>r.type==="response_item").map(r=>r.payload);
  const rewrite=(items:Record<string,any>[],id:string,replayUploads?:Map<string,string>)=>{
    const index=loadRequestIndex(sessions,THREAD,items,id);
    assert.ok(index.requestTurn && !index.requestAmbiguous);
    const json={input:structuredClone(items)};
    rewriteIndexedInput(json,index,{threadId:THREAD,auto:true,unchecked:{}},sessions,id,null,{replayUploads});
    return json.input;
  };
  const before=rewrite(input(first),"a");
  const proof=new Map(findImages(before).map(r=>[r.key,r.contentId]));
  assert.equal(proof.size,2);
  const user=(text:string)=>line("response_item",{type:"message",role:"user",content:[{type:"input_text",text}]});
  const next=assistant("[//]: # (cam IMG-001 screen: Panel | old)\n[//]: # (cam IMG-002 screen: Panel | new)\n\nDone","a")+
    turn("b")+user("Write a short test plan.");
  appendFileSync(file,next);
  const eligible=input(first+next);
  const early=rewrite(eligible,"b");
  const firstTool=before.findIndex(item=>item.type==="function_call");
  assert.ok(firstTool>0);
  const logs=before.filter(i=>i.type==="function_call_output");
  assert.equal(logs.length,12);
  const textBytes=logs.reduce((n,i)=>n+Buffer.byteLength(i.output),0);
  assert.equal(textBytes,74000);
  // Measured payloads, assuming 4 bytes per text token and 800 per image.
  const size=(items:typeof before)=>Buffer.byteLength(JSON.stringify({input:items}));
  const cost=(items:typeof before)=>7100+items.reduce((n,item)=>{
    const text=JSON.stringify(item,(k,v)=>k==="image_url"?"":v);
    return n+Math.ceil(Buffer.byteLength(text)/4)+800*findImages([item]).length;
  },0);
  const quoted=rewrite(eligible,"b",proof);
  const id=quoted.findIndex(item=>item.id==="screens");
  assert.ok(id>=0);
  const choose=protectPrefix("window",{
    input:cost(quoted),bytes:size(quoted),reusable:cost(before),horizon:1,output:80,prices:{fresh:20,cached:1,output:100},
    groups:[{id,start:cost(quoted.slice(0,id)),savedTokens:cost(quoted)-cost(early),savedBytes:size(quoted)-size(early),
      recall:{calls:1,input:880,output:60,probability:0}}],
  },{through:-1},[1],{tokens:4000,bytes:16000},32000,textBytes/4/logs.length);
  assert.equal(choose.reason,"anchor");
  const held=rewrite(eligible,"b",choose.omit.includes(id)?undefined:proof);
  assert.deepEqual(held.slice(0,before.length),before);
  assert.equal(findImages(early).length,0);
  assert.ok(before.findIndex((item,i)=>JSON.stringify(early[i])!==JSON.stringify(item))<firstTool);
  assert.deepEqual(early.filter(i=>i.type==="function_call_output"),logs);
  const marker={type:"compaction",id:"c1",encrypted_content:"opaque"};
  const after=user("Which version has the old layout?");
  appendFileSync(file,line("compacted",{message:"",replacement_history:[marker]})+turn("c")+after);
  const rebuilt=rewrite([marker,...input(after)],"c",proof);
  assert.equal(findImages(rebuilt).length,0);
  assert.match(JSON.stringify(rebuilt),/IMG-001.*IMG-002/);
  assert.ok(!rebuilt.some(i=>i.type==="function_call_output"));
});
