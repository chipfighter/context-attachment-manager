// Test-only observer. Never changes outgoing inputs, response content, or
// the policy. Advance the fixed mix only once its actual audio reached Astra.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { sendUpstream as forward } from "../../plugin/src/core/engine/upstream.ts";
import { budget } from "./astra-route.ts";
import { model } from "./c1-client.ts";
import { audioCompletion } from "../../plugin/src/core/engine/audio-completion.ts";

export const c4Limit={input:3200000,output:40000,requests:180,sessions:5};
const ids=new Map<string,number>();
let count=0,blocked=false;
type Json=Record<string,any>;
export const sendUpstream:typeof forward=async(target,out,signal)=>{
  const dir=process.env.CAM_C3_RUN,batch=process.env.CAM_C3_BATCH;
  if(out.method==="GET"&&out.path.startsWith("/backend-api/codex/models"))
    return {status:404,headers:{},body:Readable.from([]),proto:"http/1.1",reused:false,connectMs:0,retries:0,cancel(){}};
  assert(dir&&batch&&batch.startsWith("c4-")&&!blocked&&out.body&&target.host==="chatgpt.com"&&target.port===443&&target.secure);
  assert(out.method==="POST"&&out.path==="/backend-api/codex/responses");
  const state=JSON.parse(readFileSync(join(dir,"active.json"),"utf8"));
  const meta=JSON.parse(String(out.headers["x-codex-turn-metadata"]));
  assert(state.open&&meta.thread_id===state.thread&&meta.turn_id&&!meta.parent_thread_id&&!meta.forked_from_thread_id);
  assert(out.headers["chatgpt-account-id"]&&/^Bearer /.test(String(out.headers.authorization)));
  const decoded=decodeBody(out.body,out.headers["content-encoding"] as string);
  assert(decoded);
  const q=JSON.parse(decoded.toString());
  assert(q.model===model&&q.reasoning?.effort==="low"&&q.stream&&!q.previous_response_id);
  const reference=(i:number)=>readFileSync(join(dir,"reference",i+".wav"));
  const groups:{id:number;clips:number[]}[]=[];
  let fresh=0;
  const stage:string[]=[];
  for(const row of q.input as Json[]){
    if(!Array.isArray(row.output))continue;
    const clips:number[]=[];
    for(const [i,p] of row.output.entries()){
      if(p.type!=="input_audio")continue;
      const label=/^Attached #(\d+) revision (\d+) /.exec(row.output[i-1]?.text);
      assert(label&&Number(label[1])===clips.length+1);
      const index=Number(label[2]);
      assert(Number.isSafeInteger(index)&&index>=1&&index<=24);
      const wav=Buffer.from(p.audio_url.split(",")[1],"base64");
      assert(wav.equals(reference(index)),"wrong original in the actual request");
      clips.push(index);
    }
    if(!clips.length)continue;
    const id=ids.get(row.call_id)??ids.size+1;
    if(!ids.has(row.call_id)){fresh++;stage.push(row.call_id);}
    const expected=state.targets[id-1];
    assert(expected&&expected.length===clips.length&&expected.every((n:number,i:number)=>n===clips[i]),
      "incomplete or misordered comparison");
    groups.push({id,clips});
  }
  assert(fresh<=1&&count<35);
  const heard=ids.size+fresh;
  if(fresh)assert(readFileSync(join(dir,"project","take.wav")).equals(reference(heard)));
  const step:Json={n:++count,heard,fresh,groups,wire:out.body.length,json:decoded.length,
    hint:decoded.includes("For project WAV listening"),encoding:out.headers["content-encoding"]??"identity"};
  const ledger=budget(batch,c4Limit);
  ledger.reserve();
  const started=performance.now();
  try{
    const answer=await forward(target,out,signal);
    const parts:Buffer[]=[];
    for await(const b of answer.body){step.firstMs??=Math.round(performance.now()-started);parts.push(b);}
    const reply=Buffer.concat(parts);
    assert.equal(answer.status,200);
    const body=decodeBody(reply,answer.headers["content-encoding"] as string)!.toString();
    step.usage=ledger.finish(body);
    const observer=audioCompletion(answer.headers["content-type"] as string,answer.headers["content-encoding"] as string);
    for(const chunk of parts)observer.push(chunk);
    step.observed=(await observer.finish()).ok;
    if(!step.observed&&count<=2){
      const seen=new Map<string,number>();
      const tag=(id:unknown)=>{
        if(typeof id!=="string")return typeof id;
        if(!seen.has(id))seen.set(id,seen.size+1);
        return seen.get(id);
      };
      const safe=(s:unknown)=>typeof s==="string"&&/^[a-z_.-]{1,72}$/.test(s)?s:undefined;
      const frames=body.split(/\r?\n/).filter(l=>l.startsWith("data:")).map(l=>{
        try{
          const v=JSON.parse(l.slice(5)),r=v.response;
          return JSON.stringify([safe(v.type),safe(v.status),tag(v.response_id),tag(r?.id),
            safe(r?.status),safe(r?.object),safe(r?.type),v.error!=null,r?.error!=null]);
        }catch{return "non-json";}
      });
      step.protocol={mime:answer.headers["content-type"],end:/\r?\n\r?\n$/.test(body),frames:[...new Set(frames)]};
    }
    step.events=[...new Set(body.split(/\r?\n/).filter(l=>l.startsWith("event:")).map(l=>l.slice(6).trim()).filter(l=>/^[a-zA-Z0-9_.]+$/.test(l)))];
    step.responseEncoding=answer.headers["content-encoding"]??"identity";
    step.elapsedMs=Math.round(performance.now()-started);
    const done=body.split(/\r?\n/).filter(l=>l.startsWith("data:")&&l.includes('"response.output_item.done"'))
      .map(l=>JSON.parse(l.slice(5)).item);
    const texts:string[]=done.flatMap(item=>item?.type==="custom_tool_call"?[item.input]:
      item?.type==="message"?item.content?.map((p:Json)=>p.text)??[]:[]);
    step.scores=texts.flatMap(t=>Array.from(t.matchAll(/(?:^|\n)\s*(?:\/\/\s*)?(\d{1,2})\s+([123?][HL?][RV?-])(?=\s|$|[。，])/gi),m=>[Number(m[1]),m[2].toUpperCase()]));
    for(const id of stage)ids.set(id,heard);
    appendFileSync(join(dir,"out.jsonl"),JSON.stringify(step)+"\n");
    if(fresh&&heard<24){
      writeFileSync(join(dir,"project","take.wav"),reference(heard+1));
      const clips=state.targets[heard].map((r:number)=>r===heard+1?{file:"take.wav"}:{file:"take.wav",revision:r});
      writeFileSync(join(dir,"project","listen.json"),JSON.stringify({clips}));
    }
    return {...answer,body:Readable.from([reply])};
  }catch(e){blocked=true;throw e;}
};
