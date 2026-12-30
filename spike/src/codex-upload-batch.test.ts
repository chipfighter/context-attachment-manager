import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { autoFeatureNote, featureNote } from "../../plugin/src/core/words.ts";
import { png, rgbaPng } from "./testkit.ts";

const thread="20000000-0000-4000-8000-000000000123";
const msg=(role:string,txt:string,turn:string)=>({type:"message",role,
  internal_chat_message_metadata_passthrough:{turn_id:turn},
  content:[{type:role==="assistant"?"output_text":"input_text",text:txt}] as any[]});
const user=(s:string)=>msg("user",s,"t2");
const lines=["AB-76543","AB-76544","AB-76543","AB-76546"].map((s,i)=>
  "[//]: # (cam IMG-00"+(i+1)+" screen: Shop · Order | "+s+", packed)");
function setup(t:TestContext,count=4) {
  const root=mkdtempSync(join(tmpdir(),"cam-batch-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const sessions=join(root,"sessions"),dir=join(root,"selection");
  mkdirSync(sessions);
  const first=msg("user","Review these.","t1");
  for(let n=0;n<count;n++)first.content.push({type:"input_image",image_url:"data:image/png;base64,"+
    png(3,2,()=>[10+n,2,3]).toString("base64")});
  const reply=msg("assistant",lines.slice(0,count).join("\n")+"\n\nReady","t1");
  const cycle=(prompt?:string,opts:{auto?:boolean; suffix?:string; rawPrompt?:string; disabled?:boolean; config?:boolean;
    compact?:boolean; correction?:string}={})=>{
    const q=prompt?user(prompt):null;
    const output=opts.suffix ? msg("assistant",reply.content[0].text+opts.suffix,"t1") : reply;
    const rows:any[]=[{type:"session_meta",payload:{id:thread}}];
    const turn=(id:string)=>({type:"event_msg",payload:{type:"task_started",turn_id:id}});
    const item=(payload:any)=>({type:"response_item",payload});
    rows.push(turn("t1"),item(first));
    const marker={type:"compaction",id:"C1",encrypted_content:"opaque"};
    if(q)rows.push(item(output),...(opts.compact?[{type:"compacted",payload:{replacement_history:[marker]}}]:[]),turn("t2"),{type:"turn_context",payload:{turn_id:"t2",
      disabled_plugin_ids:opts.disabled?["codex-attachment-manager@codex-attachment-manager"]:[]}},item(q));
    const extra=opts.correction?[msg("assistant",opts.correction,"t2"),
      {type:"function_call",call_id:"c1",name:"lookup",arguments:"{}"},
      {type:"function_call_output",call_id:"c1",output:"ok"}]:[];
    rows.push(...extra.map(item));
    writeFileSync(join(sessions,"rollout-2026-10-31T01-00-00-"+thread+".jsonl"),rows.map(r=>JSON.stringify(r)).join("\n")+"\n");
    writeSelection({threadId:thread,unchecked:{},auto:opts.auto??true,autoSince:"2026-10-31T00:00:00Z",autoAt:"2026-10-31T00:00:00Z"},dir);
    const previous=opts.compact?[marker]:[first,...(opts.config?[{type:"configuration_update"}]:[]),output];
    const input=q?[...previous,opts.rawPrompt?user(opts.rawPrompt):q,...extra]:[first];
    const result=rewriteBody(Buffer.from(JSON.stringify({input})),undefined,thread,sessions,dir,q?"t2":"t1");
    return {items:JSON.parse(result.body.toString()).input as any[],report:result.report};
  };
  return {cycle,first,reply};
}

test("a batch uses one stable instruction from the first upload through the first omission",t=>{
  const {cycle}=setup(t);
  const first=cycle(),second=cycle("Change the button caption");
  assert.equal(first.items[0].role,"developer");
  assert.deepEqual(second.items[0],first.items[0]);
  assert.equal(second.items.filter(i=>i.role==="developer").length,1);
  assert.ok(first.items[0].content[0].text.length<featureNote("en").length/2);
  assert.equal(second.report.replaced.length,4);
  assert.equal(first.items[1].content.filter((p:any)=>p.type==="input_image").length,4);
  const text=JSON.stringify(second.items);
  assert.doesNotMatch(text,/data:image/);
  assert.equal(text.match(/AB-76543/g)?.length,2);
  assert.match(text,/Ready/);
  for(const n of [1,2,3,4])assert.ok(text.includes("IMG-00"+n));
});

test("manifest-only uploads are checked for conflicting versions after compaction", t=>{
  const {cycle}=setup(t);
  const result=cycle("What is the PIN for order AB-76543?",{compact:true});
  assert.ok(result.report.compacted);
  assert.deepEqual(result.report.replaced,[]);
  assert.deepEqual(result.report.revisionConflict,["IMG-001","IMG-003"]);
  assert.equal(result.items.at(-2).role,"developer");
});

test("same opaque pixels exported as RGB and RGBA do not create a conflict",t=>{
  const {cycle,first}=setup(t);
  first.content[3].image_url="data:image/png;base64,"+rgbaPng(3,2,()=>[10,2,3,255]).toString("base64");
  assert.notEqual(first.content[1].image_url,first.content[3].image_url);
  assert.equal(cycle("What is the PIN for order AB-76543?").report.revisionConflict,undefined);
});

test("a correction after the question cannot change its prefix on a full tool replay",t=>{
  const {cycle}=setup(t);
  const ask="What is the PIN for order AB-76544?";
  const prefix=cycle(ask);
  const replay=cycle(ask,{correction:"[//]: # (cam IMG-003 corrected: screen: Shop · Order | AB-76544, packed)"});
  assert.equal(replay.report.revisionConflict,undefined);
  assert.deepEqual(replay.items.slice(0,prefix.items.length),prefix.items);
});

test("unsupported identifier suffixes and explicit ambiguity handling never select a shorter record", t=>{
  const {cycle}=setup(t);
  for(const q of ["Read the PIN for order AB-76543/A.", "Read the PIN for order AB-76543.A.",
    "What is the PIN for AB-76543? If ambiguous reply UNKNOWN.", "订单 AB-76543 的发货码？有歧义就回答不确定。"]) {
    assert.equal(cycle(q).report.revisionConflict,undefined,q);
  }
});

test("empty annotations and Codex configuration items permit exact replay deduplication, while annotations and visible text survive", t=>{
  const {cycle,reply}=setup(t);
  const part=reply.content[0], original=part.text;
  part.annotations=[];part.logprobs=[];
  const sent=()=>cycle("Change the button caption",{config:true}).items.find(i=>i.role==="assistant").content[0];
  assert.equal(sent().text,"Ready");
  assert.equal(part.text,original);
  part.annotations=[{type:"source",index:1}];
  assert.equal(sent().text,original);
  part.annotations=[];part.logprobs=null;
  assert.equal(sent().text,"Ready");
  part.text=original.replace("IMG-002","IMG-001");
  assert.equal(sent().text,part.text);
});

test("ordinary, manually selected and disabled tasks do not enter batch mode",t=>{
  const {cycle}=setup(t,3);
  assert.ok([autoFeatureNote("en"),autoFeatureNote("zh")].includes(cycle().items[0].content[0].text));
  for (const opts of [{auto:false}, {disabled:true}]) {
    // Each variation has its own immutable rollout, including turn_context.
    const sample = setup(t,3);
    const before = sample.cycle("Continue", opts);
    assert.equal(before.report.historyUnavailable,undefined);
    assert.equal(before.report.replaced.length,0);
    if (opts.disabled) {
      assert.equal(before.report.disabled, true);
      assert.deepEqual(before.items, [sample.first, sample.reply, user("Continue")]);
    } else assert.ok([featureNote("en"),featureNote("zh")].includes(before.items[0].content[0].text));
    assert.equal(before.report.uploadBatch,undefined);
  }
  assert.equal(cycle("What is the PIN for order AB-76543?",{auto:false}).report.revisionConflict,undefined);
  assert.equal(cycle("What is the PIN for order AB-76543?",{disabled:true}).report.revisionConflict,undefined);
});

test("small uploads share one instruction across omission, retain visible text and keep corrections", t=>{
  for (const n of [1, 2, 3]) {
    const {cycle,reply}=setup(t,n);
    const first=cycle(), second=cycle("Continue");
    assert.equal(first.report.uploadBatch,undefined);
    assert.deepEqual(first.items[0],second.items[0]);
    assert.equal(first.items[1].content.filter((p:any)=>p.type==="input_image").length,n);
    assert.equal(second.report.replaced.length,n);
    assert.equal(second.items.filter(i=>i.role==="developer").length,1);
    assert.equal(JSON.stringify(second.items).match(/cam_view_image/g)?.length,1);
    assert.equal(second.items.find(i=>i.role==="assistant").content[0].text,"Ready");
    assert.match(reply.content[0].text,/cam IMG-001/);
    const change="[//]: # (cam IMG-001 corrected: screen: Store · Order | AB-12345)";
    const corrected=cycle("Continue",{correction:change});
    assert.ok(JSON.stringify(corrected.items).includes(change));
    assert.deepEqual(corrected.items.slice(0,second.items.length),second.items);
  }
});

test("the combined instructions cover corrections, grouping boundaries, confidentiality and ordered recall", ()=>{
  for(const lang of ["zh","en"] as const){
    const note=autoFeatureNote(lang);
    assert.ok(note.length<featureNote(lang).length/2);
    for (const pattern of [/IMG-020~IMG-023/,/警告|warnings/,/验证码|PINs/,/更正|corrected/,/评价|rated/,
        /cam_view_image/,/问题顺序|question order/,/不报候选值|before giving any candidate values/]) assert.match(note, pattern);
  }
});

test("an ambiguous request gets an ID-only clarification instruction immediately before the question",t=>{
  const {cycle}=setup(t);
  const question="What is the PIN for order AB-76543?";
  const {items,report}=cycle(question);
  assert.deepEqual(report.revisionConflict,["IMG-001","IMG-003"]);
  assert.equal(items.at(-2).role,"developer");
  assert.equal(items.at(-1).content[0].text,question);
  assert.doesNotMatch(JSON.stringify(items.at(-2)),/76543|Shop|data:image|IMG-002/);
  assert.equal(cycle("What is the PIN for order AB-76544?").report.revisionConflict,undefined);
  assert.equal(cycle("What is the latest PIN for order AB-76543?").report.revisionConflict,undefined);
  assert.equal(cycle("What is the latest PIN for order AB-76543?",{rawPrompt:question}).report.revisionConflict,undefined);
});
