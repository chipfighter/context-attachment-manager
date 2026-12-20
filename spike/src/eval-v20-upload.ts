// Offline only. Use the production request index, renderer and local fetch
// tool with synthetic content. The fixture supplies the questions and answers.
// No application config, real conversation, model, or network is needed.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rewriteIndexedInput } from "../../plugin/src/adapters/codex/engine.ts";
import { loadRequestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { verifiedImages } from "../../plugin/src/adapters/codex/thread-index.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { planRetention, type RetentionGroup } from "../../plugin/src/core/retention.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { pageFacts } from "./acceptance-pages.ts";
import { capacityPng } from "./eval-v20-capacity.ts";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";
import { longReview, type Question } from "./eval-v20-long.ts";
import { forecastFromPast } from "./eval-v20-timing.ts";
import { followUp, reviewCue } from "./eval-v20-cue.ts";
import { predictedPlan, Predictor, type Method } from "./eval-v20-predict.ts";
import { isRoute, Router, type Route, type Observation, type Basis } from "./eval-v20-router.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

type Item = Record<string,any>;
export type Arm = "native" | "early" | "adaptive" | "retain";
export type Trial = { seed: number; imageTokens: number; maxBytes?: number; maxInput?: number;
  extraTextTurns?: number; probability?: number; horizon?: number; toolTokens?: number; reserve?: boolean;
  textRun?: boolean; method?: Method | Route; mixed?: boolean };

type Action=Question & {capture?:number; notes?:number[]};
// A separate integration check, with normal language as the only cue and
// one actual Codex tool result per screenshot. Targets stay in the scorer.
function mixedReview():Action[] {
  const tasks:Action[]=[];
  function ask(prompt:string,targets:number[]=[],upload?:number[]) {
    tasks.push({name:String(tasks.length),prompt,targets,upload,expected:["完成"]});
  }
  ask("这里是第一批订单。",[],[0,1,2]);
  ask("请核对两张图片上的订单状态。",[2,0]);
  ask("Compare the two photos again.",[0,2]);
  ask("接下来只润色说明。");
  ask("查看订单页的操作过程。");
  const frames=Array.from({length:15},(_,i)=>i+3);
  for(const capture of frames)tasks.push({name:"screen",prompt:"",capture,targets:[],expected:["完成"]});
  tasks.at(-1)!.notes=frames;
  ask("这是第二批。",[],[18,19,20]);
  ask("检查这批图片的地址。",[19,20]);
  ask("对比新图和最早的截图。",[20,3]);
  ask("只改写文案。");
  ask("请核对截图和第一批图片里的订单。",[17,1]);
  ask("再看一次这两张图。",[1,17]);
  return tasks;
}

// 20:1:100 relative pricing only. Neither the image token estimates nor the
// rendering of a message boundary can be observed in the offline harness.
export const relative = {version:1,base:{plain:20,cached:1,write:20,output:100}};
const tokenText = (s: string) => Math.ceil((s.replace(/[^\x00-\x7f]/g,"xxxx").length)/4);
const id = (i:number) => "IMG-"+String(i+1).padStart(3,"0");
const text = (value:string) => ({type:"input_text",text:value});
const picture = (base64:string) => ({type:"input_image",image_url:"data:image/png;base64,"+base64});
const assistant = (value:string) => ({ type:"message",role:"assistant",content:[{type:"output_text",text:value}] });
const inline = (items:Item[]) => findImages(items).filter(r=>r.source==="upload");

export function replayReview(arm: Arm, trial: Trial) {
  using work = mkdtempDisposableSync(join(tmpdir(),"cam-retain-"));
  const env = { CAM_DATA_DIR:process.env.CAM_DATA_DIR, CAM_LANG:process.env.CAM_LANG, CODEX_HOME:process.env.CODEX_HOME };
  try {
    Object.assign(process.env,{CAM_DATA_DIR:work.path,CAM_LANG:"zh",CODEX_HOME:work.path});
    return replay(arm,trial,work.path);
  } finally {
    for(const [key,value] of Object.entries(env)) {
      if(value===undefined) delete process.env[key]; else process.env[key]=value;
    }
  }
}

function replay(arm: Arm, trial: Trial, root: string) {
  const pages=pageFacts(trial.mixed?21:9,trial.seed);
  const tasks:Action[]=trial.mixed?mixedReview():longReview(pages);
  const extra = Array.from({length:trial.extraTextTurns??0},(_,i)=>({
    name:"text"+i,prompt:"复核进度 "+i+"，仅回复继续。",expected:["继续"],targets:[],
  }));
  if(!trial.mixed)tasks.splice(11,0,...extra);
  const originals=pages.map((_,i)=>capacityPng(i+trial.seed,32).toString("base64"));
  const sessions=join(root,"sessions");
  const file=startThread(sessions,THREAD,{source:"cli"});
  const selection={threadId:THREAD,auto:true,unchecked:{}};
  writeSelection(selection,selectionDirOf(root));
  const raw:Item[]=[], events:LedgerEvent[]=[], past:{images:number}[]=[];
  const trace:{step:number;reason:string;held:number;removed:number[];recall:number[];bytes:number}[]=[];
  const bytes = (v:unknown)=>Buffer.byteLength(JSON.stringify(v));
  const charge = (item:Item) => {
    const content=item.content??item.output;
    if(!Array.isArray(content)) return tokenText(JSON.stringify(item));
    return 4+content.reduce((s:number,b:Item)=>s+(b.type==="input_image"?trial.imageTokens:tokenText(b.text??"")),0);
  };
  const base=7000+(arm==="native"?0:trial.toolTokens??100);
  const predictor=new Predictor();
  const router=new Router();
  const inputCost=(items:Item[])=>base+items.reduce((sum,item)=>sum+charge(item),0);
  let last:Item[]=[], calls=0;
  function reusable(items:Item[]) {
    let n=0;
    while(n<last.length && n<items.length && JSON.stringify(last[n])===JSON.stringify(items[n])) n++;
    return last.length ? inputCost(items.slice(0,n)) : 0;
  }
  function record(item:Item) {
    raw.push(item);
    appendFileSync(file,line("response_item",item));
  }
  function accept(step:number,items:Item[],reply:Item,recall=false) {
    const input=inputCost(items), body=bytes({input:items});
    if(input>(trial.maxInput??Infinity) || body>(trial.maxBytes??Infinity)) return false;
    events.push({step,attemptId:String(events.length),kind:recall?"recall":"request",status:"completed",
      source:"estimate",input,cached:reusable(items),bytes:body,write:0,output:charge(reply)});
    // Only an accepted response advances the frontier. A retry uses the
    // same immutable prior input and the same assistant output.
    last=[...items,reply];
    record(reply);
    return true;
  }
  const result=(failedAt:number|null)=>({arm,failedAt,trace,...ledger(events,relative)});
  let turnId="";
  for(const [i,q] of tasks.entries()) {
    const step=i+1;
    const signal:Observation=q.capture!==undefined ? {kind:"capture",cue:"capture"} :
      {kind:q.upload?"upload":"text",cue:reviewCue(q.prompt),hint:followUp(q.prompt)};
    if(q.capture===undefined){
      turnId="t"+step;
      appendFileSync(file,turn(turnId)+line("turn_context",{turn_id:turnId,disabled_plugin_ids:[]}));
      record({type:"message",role:"user",id:"m"+step,
        content:[text(q.prompt),...(q.upload??[]).map(k=>picture(originals[k]))]});
    } else record({type:"function_call_output",call_id:"screen"+q.capture,output:[picture(originals[q.capture])]});
    const render=(hold?:ReadonlyMap<string,string>)=>{
      if(arm==="native")return raw.slice();
      const idx=loadRequestIndex(sessions,THREAD,raw,turnId);
      assert.ok(idx.requestTurn && !idx.requestAmbiguous);
      const json={input:raw.slice()};
      rewriteIndexedInput(json,idx,selection,sessions,turnId,null,{replayUploads:hold});
      return json.input;
    };
    // Only the last successful input can nominate an occurrence. Never
    // restore a retired original or treat a fetched copy as a new upload.
    const hold=new Map(inline(last).map(r=>[r.key,r.contentId]));
    const drop=render();
    let sent=drop, reason:string=arm;
    let basis:Basis|undefined;
    if((arm==="adaptive" || arm==="retain") && hold.size) {
      const keep=render(hold);
      assert.equal(keep.length,drop.length);
      const quote=trial.method && isRoute(trial.method)?{horizon:1,probability:0,defer:true}:
        trial.method?predictor.forecast(trial.method,signal):
        {...forecastFromPast(past,calls,trial.textRun),defer:true};
      const groups:RetentionGroup[]=[];
      const previous=loadRequestIndex(sessions,THREAD,raw,turnId);
      const verified=verifiedImages(previous);
      let start=base;
      for(const [at,item] of keep.entries()){
        if(item.role==="user" && item!==drop[at] && JSON.stringify(item)!==JSON.stringify(drop[at])){
          // Count the adjacent de-duplicated record with its own upload.
          const refs=inline([item]);
          assert.ok(refs.length && refs.every(r=>hold.get(r.key)===r.contentId &&
            verified.available(previous.byKey.get(r.key)!)));
          const end=at+(keep[at+1]?.role==="assistant"?2:1);
          const a=keep.slice(at,end),b=drop.slice(at,end);
          groups.push({id:at,start,savedTokens:inputCost(a)-inputCost(b),savedBytes:bytes(a)-bytes(b),
            recall:{probability:trial.probability??quote.probability,calls:1,
              input:trial.imageTokens+80,output:60}});
        }
        start+=charge(item);
      }
      if(arm==="adaptive"){
        const frame={input:inputCost(keep),reusable:reusable(keep),bytes:bytes({input:keep}),
          maxInput:trial.maxInput,maxBytes:trial.maxBytes,output:8,horizon:trial.horizon??quote.horizon,
          prices:{fresh:20,cached:1,output:100},groups};
        let decision=trial.method && isRoute(trial.method)?router.plan(trial.method,signal,frame):
          predictedPlan(frame,trial.method??"streak",quote.defer);
        reason=decision.reason;
        // A later tool result may need to coexist with the retained history.
        // Reserve one already omitted batch plus a small envelope, without
        // consulting the actual question, IDs, or future responses. A failed
        // reservation is not evidence that this request itself cannot fit.
        if (trial.reserve!==false && (trial.maxBytes || trial.maxInput)) {
          const excluded=new Set(decision.omit.flatMap(at=>inline([keep[at]]).map(r=>r.key)));
          const prior=raw.slice(0,-1).filter(m=>m.role==="user" &&
            inline([m]).some(r=>!hold.has(r.key) || excluded.has(r.key)));
          if(prior.length){
            const room=planRetention({...frame,
              maxBytes:trial.maxBytes===undefined?undefined:Math.max(0,trial.maxBytes-Math.max(...prior.map(bytes))-512),
              maxInput:trial.maxInput===undefined?undefined:Math.max(0,trial.maxInput-Math.max(...prior.map(charge))-128)});
            if(room.reason==="capacity" && room.omit.length>decision.omit.length){
              decision=room;
              reason="reserve";
            }
          }
        }
        assert.notEqual(decision.reason,"invalid");
        if("basis" in decision)basis=decision.basis;
        if(decision.reason==="infeasible")return result(step);
        for(const at of decision.omit)for(const ref of inline([keep[at]])) hold.delete(ref.key);
        sent=render(hold);
        assert.equal(inputCost(sent),decision.estimate!.input);
        assert.equal(bytes({input:sent}),decision.estimate!.bytes);
      }else sent=keep;
      assert.deepEqual(render(hold),sent);
    }
    const visible=new Set(findImages(sent).filter(r=>!r.fetchedId).map(r=>r.key));
    const index=loadRequestIndex(sessions,THREAD,raw,turnId);
    const enabled=new Set(index.images.filter(im=>visible.has(im.key)).map(im=>im.id));
    for(const k of q.upload??[]) assert.ok(enabled.has(id(k)));
    if(q.capture!==undefined)assert.ok(enabled.has(id(q.capture)));
    const removed=index.images.flatMap((im,n)=>!enabled.has(im.id)?[n+1]:[]);
    // Only the scorer consults the visual targets. An unavailable detail
    // requires one ordered batch fetch and another model input.
    const missing=q.targets.filter(k=>!enabled.has(id(k)));
    const notes=arm==="native"?"":(q.notes??q.upload??[]).map(k=>
      "[//]: # (cam "+id(k)+" 界面:商城·订单页｜"+pages[k].order+" "+pages[k].status+")").join("\n");
    const next=tasks[i+1]?.capture;
    const answer=next===undefined?assistant((notes?notes+"\n\n":"")+q.expected.join(" ")):
      {type:"function_call",name:"mcp__computer-use__screenshot",call_id:"screen"+next,arguments:"{}"};
    trace.push({step,reason,held:enabled.size,removed,recall:missing.map(n=>n+1),bytes:bytes({input:sent})});
    if(missing.length){
      const ids=missing.map(id),call_id="view"+step;
      const call={type:"function_call",name:"cam_view_image",call_id,arguments:JSON.stringify({ids})};
      if(!accept(step,sent,call))return result(step);
      const tool=callTool("cam_view_image",{ids},{threadId:THREAD,callId:call_id,
        "x-codex-turn-metadata":{thread_id:THREAD,turn_id:turnId}},sessions);
      assert.equal(tool.isError,false);
      const output=tool.content.map((p:Item)=>p.type==="image"?picture(p.data):text(p.text));
      record({type:"function_call_output",call_id,output});
      const again=render(new Map(inline(sent).map(r=>[r.key,r.contentId])));
      assert.deepEqual(again.slice(0,sent.length),sent);
      assert.deepEqual(findImages(again).filter(r=>r.fetchedId).map(r=>r.fetchedId),ids);
      assert.deepEqual(again.at(-1)!.output.filter((p:Item)=>p.type==="input_image"),
        missing.map(k=>picture(originals[k])));
      if(!accept(step,again,answer,true))return result(step);
      calls++;
    }else if(!accept(step,sent,answer))return result(step);
    past.push({images:q.capture!==undefined?1:q.upload?.length??0});
    predictor.commit(signal,missing);
    router.commit(signal,missing,charge(answer),basis);
  }
  return result(null);
}
