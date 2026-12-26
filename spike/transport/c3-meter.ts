// An observer at the isolated test engine's outbound boundary. Validate
// the one approved synthetic thread before forwarding the unmodified bytes.
// Never record client headers, utterances, tool arguments or credentials.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { sendUpstream as forward } from "../../plugin/src/core/engine/upstream.ts";
import { renderWav } from "../../plugin/src/core/media/wav.ts";
import { budget } from "./astra-route.ts";
import { model } from "./c1-client.ts";

type Json=Record<string,any>;
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
export const limit={input:1500000,output:30000,requests:100,sessions:6};
const references=new Map<number,Buffer>(), actions=new Map<string,number>(), exportsSeen=new Set<string>();
let requests=0, blocked=false;
export const sendUpstream:typeof forward=async(target,out,signal)=>{
  const dir=process.env.CAM_C3_RUN, batch=process.env.CAM_C3_BATCH;
  // The installed CLI also probes the model catalog. This fixture serves
  // only the one Responses endpoint and never forwards catalog lookups.
  if(out.method==="GET"&&out.path.startsWith("/backend-api/codex/models"))
    return {status:404,headers:{},body:Readable.from([]),proto:"http/1.1",reused:false,connectMs:0,retries:0,cancel(){}};
  assert(dir&&batch&&!blocked&&out.body&&target.host==="chatgpt.com"&&target.port===443&&target.secure);
  assert(out.method==="POST"&&out.path==="/backend-api/codex/responses");
  const state=JSON.parse(readFileSync(join(dir,"active.json"),"utf8"));
  const meta=JSON.parse(String(out.headers["x-codex-turn-metadata"]));
  assert(state.open&&meta.thread_id===state.thread&&meta.turn_id&&!meta.parent_thread_id&&!meta.forked_from_thread_id);
  assert(out.headers["chatgpt-account-id"]&&/^Bearer /.test(String(out.headers.authorization)));
  const decoded=decodeBody(out.body,out.headers["content-encoding"] as string);
  assert(decoded);
  const q=JSON.parse(decoded.toString());
  assert(q.model===model&&q.reasoning?.effort==="low"&&q.stream&&!q.previous_response_id);
  const input:Json[]=q.input;
  const path=join(dir,"project","take.wav");
  const exported=existsSync(path)?readFileSync(path):null;
  const fresh=!!exported&&!exportsSeen.has(sha(exported));
  if(exported)exportsSeen.add(sha(exported));
  const groups:Json[]=[];
  let native=0, missing=0, historical=0;
  for(const row of input){
    const old=actions.has(row.call_id)&&actions.get(row.call_id)!<state.step;
    if(typeof row.output==="string"&&row.output.includes("CAM-AUDIO-")){if(old)historical++;else missing++;}
    if(!Array.isArray(row.output))continue;
    const clips:Json[]=[];
    for(const [index,part] of row.output.entries()){
      if(part?.type==="input_text"&&/CAM-AUDIO-|Audio unavailable|No audio was delivered|未交付音频/.test(part.text)){
        if(old)historical++;else missing++;
      }
      if(part?.type!=="input_audio")continue;
      const label=row.output[index-1]?.text;
      const matched=/^Attached #(\d+) revision (\d+) \[([\d.]+),([\d.]+)\)s WAV/.exec(label);
      if(!matched){native++;continue;}
      const [,partId,revision,start,end]=matched;
      const n=Number(revision);
      assert(!old,"earlier turn material must be requested again");
      assert(Number(partId)===clips.length+1&&typeof part.audio_url==="string");
      if(!references.has(n)){
        assert(exported,"missing exported audio");
        references.set(n,exported);
      }
      const wav=Buffer.from(part.audio_url.split(",")[1],"base64");
      const reference=renderWav(references.get(n)!,{start:Number(start),end:Number(end)});
      assert(wav.equals(reference.data),"incorrect audio version or range");
      clips.push({revision:n,bytes:wav.length,first:reference.first,last:reference.last});
    }
    if(clips.length){
      const isNew=!actions.has(row.call_id);
      actions.set(row.call_id,state.step);
      groups.push({isNew,clips});
    }
  }
  const step:Json={n:++requests,turn:state.step,hint:decoded.includes("For project WAV listening"),fresh,
    exports:exportsSeen.size,groups,native,missing,historical,wire:out.body.length,decoded:decoded.length};
  const record=(v:Json)=>appendFileSync(join(dir,"out.jsonl"),JSON.stringify(v)+"\n");
  if(state.offline||requests>36||state.stop||existsSync(join(dir,"ws-blocked"))){blocked=true;throw Error("test stopped");}
  const ledger=budget(batch,limit);
  ledger.reserve();
  try{
    const answer=await forward(target,out,signal);
    const parts:Buffer[]=[];
    for await(const piece of answer.body)parts.push(piece);
    const reply=Buffer.concat(parts);
    assert.equal(answer.status,200);
    step.usage=ledger.finish(decodeBody(reply,answer.headers["content-encoding"] as string)!.toString());
    record(step);
    return {...answer,body:Readable.from([reply])};
  }catch(e){blocked=true;throw e;}
};
