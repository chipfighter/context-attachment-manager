import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteIndexedInput } from "../../plugin/src/adapters/codex/engine.ts";
import { loadRequestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import type { Selection } from "../../plugin/src/core/selection.ts";
import { assistant, blue, line, red, startThread, THREAD, turn, upload } from "./testfixtures.ts";

test("the upload trial needs host evidence for the whole message, never trusts request fields",()=>{
  using root=mkdtempDisposableSync(join(tmpdir(),"cam-retain-"));
  const history=turn("a")+upload("one","a",[["1.png",red]])+
    assistant("[//]: # (cam IMG-001 screen: Orders | AB-4456 old)\n\nOK","a")+
    turn("b")+upload("two","b",[["2.png",red],["3.png",blue]])+
    assistant("[//]: # (cam IMG-002 screen: Orders | AB-4456 old)\n[//]: # (cam IMG-003 screen: Orders | AB-4456 new)\n\nOK","b")+
    turn("c")+line("response_item",{type:"message",role:"user",content:[{type:"input_text",text:"PIN for order AB-4456?"}]});
  const input=history.trim().split("\n").map(s=>JSON.parse(s)).filter(r=>r.type==="response_item").map(r=>r.payload);
  startThread(root.path,THREAD,{},0,history);
  const index=loadRequestIndex(root.path,THREAD,input,"c");
  assert.ok(index.requestTurn && !index.requestAmbiguous);
  const refs=findImages(input);
  const host=new Map(refs.slice(1).map(r=>[r.key,r.contentId]));
  function send(replayUploads?: Map<string,string>, auto=true, current=index) {
    const json={input:structuredClone(input),replayUploads:Object.fromEntries(host)};
    const unchecked:Selection["unchecked"]=auto?{}:{"two#0":{id:"IMG-002",at:"now"}};
    const {report}=rewriteIndexedInput(json,current,{threadId:THREAD,auto,unchecked},root.path,"c",null,{replayUploads});
    const sent=findImages(json.input);
    return {sent:sent.map(r=>r.key),content:sent.map(r=>r.contentId),report};
  }
  const baseline=send();
  assert.deepEqual(baseline.sent,[]);
  assert.deepEqual(send(new Map([...host].slice(1))).sent,[]);
  assert.deepEqual(send(new Map(host).set("two#0","wrong-content")).sent,[]);
  const held=send(host);
  assert.deepEqual(held.sent,["two#0","two#1"]);
  assert.deepEqual(held.report.revisionConflict,baseline.report.revisionConflict);
  assert.ok(held.report.revisionConflict.includes("IMG-003"));
  assert.equal(held.report.replaced[0].mode,"plain");
  assert.equal(held.report.replaced[0].sameAs,null);
  // Removing the first part renumbers the outgoing wire slots. Check the
  // actual original and the excluded ID, independent of that numbering.
  const manual=send(host,false);
  assert.deepEqual(manual.content,[refs[0].contentId,refs[2].contentId]);
  assert.deepEqual(manual.report.replaced.map((r:{id:string})=>r.id),["IMG-002"]);
  assert.deepEqual(send(host,true,{...index,requestAmbiguous:true}).sent,[]);
  assert.deepEqual(send(host,true,{...index,compaction:{before:0,notes:new Map()}}).sent,[]);
  assert.deepEqual(send(host),held);
  assert.deepEqual(send(),baseline);
});
