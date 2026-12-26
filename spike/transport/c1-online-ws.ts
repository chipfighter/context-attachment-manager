// Single-process, one-turn online probe. This hook is installed only in the
// disposable relay and never in the user's engine or in the plugin process.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { Duplex } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { connectUpstream } from "../../plugin/src/core/engine/transport.ts";
import { forwardHeaders, routeOf } from "../../plugin/src/proxy.ts";
import { WsTurn, manageSocket } from "../../plugin/src/adapters/codex/ws.ts";
import { WsRecovery } from "../../plugin/src/adapters/codex/ws-recovery.ts";
import { guidance } from "./astra-clips.ts";
import { model } from "./c1-client.ts";
import type { budget } from "./astra-route.ts";
import { projectAudio, type AudioSlot } from "./c1-project.ts";

type Json=Record<string,any>;
type Options={
  host:string; via:{host:string;port:number}|null; dir:string; sessionsDir:string;
  trial:"ws"|"delta"; meter:ReturnType<typeof budget>;
  thread:()=>string; active:()=>boolean; activate:(meta:Json)=>void;
  resolve:(original:Json[],sent:Json[])=>AudioSlot[];
};
export const hint=()=>({type:"message",role:"developer",content:[{type:"input_text",text:guidance}]});

export function listenWs(server:Server,o:Options) {
  const frames:Json[]=[], sockets=new Set<Duplex>(), recovery=new WsRecovery();
  const record=(row:Json)=>{frames.push(row);console.log(JSON.stringify(row));};
  const prepare=WsTurn.prototype.prepare, observe=WsTurn.prototype.observe;
  const flights=new WeakMap<WsTurn,{warm:boolean;input:Json[];items:Json[]}>();
  const completed=new WeakMap<WsTurn,{id:string;input:Json[]}>();
  WsTurn.prototype.prepare=async function(data) {
    assert(o.active()&&frames.length<35);
    const q=JSON.parse(data.toString());
    const warm=q.generate===false, prev=completed.get(this);
    const meta=q.client_metadata;
    assert(q.type==="response.create"&&meta.thread_id===o.thread()&&Array.isArray(q.input));
    if(q.previous_response_id)assert(q.previous_response_id===prev?.id);
    const prefix=q.previous_response_id?prev!.input:[];
    if(!warm) {
      assert(q.model===model&&q.reasoning?.effort==="low");
      o.activate(meta);
    } else assert(!q.input.length);
    const full=[...prefix,...q.input];
    const slots=warm?[]:o.resolve(full,full);
    // Even an unpaired marker requires full HTTP verification. Never send it
    // upstream on a partial match, and never reuse a slot from the prefix.
    const hasMarker=data.includes("CAM-READY-");
    if(hasMarker && !slots.length)throw Error("unbound receipt");
    let prepared;
    if(slots.length && o.trial==="ws"){
      const candidate=projectAudio(q.input,slots);
      record({ws:"guard",expanded:candidate.count,delta:!!prefix.length});
      // Production must refuse this candidate before writing any frame.
      await prepare.call(this,Buffer.from(JSON.stringify({...q,input:candidate.input})));
      throw Error("expected HTTP fallback");
    }
    prepared=await prepare.call(this,data);
    const sent=JSON.parse(prepared.data.toString());
    if(!warm&&!prepared.stats.delta)sent.input.unshift(hint());
    if(slots.length){
      assert(o.trial==="delta"&&prepared.stats.delta&&slots.length===1&&hasMarker);
      const verified=o.resolve(full,[...prefix,...sent.input]);
      assert(verified.length===1&&verified[0].marker===slots[0].marker);
      sent.input=projectAudio(sent.input,verified).input;
      const sounds=sent.input.flatMap((i:Json)=>Array.isArray(i.output)?i.output:[]).filter((p:Json)=>p.type==="input_audio");
      assert(sounds.length===1&&sounds[0].audio_url==="data:audio/wav;base64,"+slots[0].wav.toString("base64"));
    }
    const result={...prepared,data:Buffer.from(JSON.stringify(sent))};
    assert(!flights.has(this)&&o.active());
    o.meter.reserve();
    flights.set(this,{warm,input:full,items:[]});
    record({ws:"prepared",warm,delta:prepared.stats.delta,expanded:slots.length,body:result.data.length});
    return result;
  };
  WsTurn.prototype.observe=function(data){
    const event=JSON.parse(data.toString()), flight=flights.get(this);
    if(flight&&event.type==="response.output_item.done")flight.items.push(event.item);
    if(flight&&event.type==="response.completed"){
      const r=event.response;
      const usage=o.meter.finish("data: "+data.toString());
      record({ws:"complete",warm:flight.warm,usage});
      completed.set(this,{id:r.id,input:[...flight.input,...(flight.items.length?flight.items:r.output??[])]});
      flights.delete(this);
    }
    return observe.call(this,data);
  };
  const track=(s:Duplex)=>{
    sockets.add(s);
    s.on("error",()=>s.destroy());
    s.once("close",()=>sockets.delete(s));
  };
  server.on("upgrade",async (req,client,head)=>{
    track(client);
    try{
      const path="/backend-api/codex/responses",host="chatgpt.com";
      assert(req.socket.remoteAddress==="127.0.0.1"&&req.headers.host===o.host&&!req.headers.origin);
      assert(req.method==="GET"&&req.url===path&&routeOf(path,req.headers)?.host===host);
      assert(req.headers["chatgpt-account-id"]&&/^Bearer /.test(req.headers.authorization??""));
      const key=req.headers["sec-websocket-key"], offer=req.headers["sec-websocket-extensions"];
      assert(key&&req.headers["sec-websocket-version"]==="13");
      for(let n=0;n<200&&!o.active()&&!client.destroyed;n++)await sleep(25);
      const threadId=o.thread();
      assert(threadId&&o.active()&&req.headers["thread-id"]===threadId);
      const attempt=recovery.open(threadId);
      if(!attempt){
        record({ws:"426"});
        client.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const socket=await connectUpstream(o.via,host);
      if(client.destroyed||!o.active()){socket.destroy();return;}
      track(socket);
      client.once("close",()=>socket.destroy());
      socket.once("close",()=>client.destroy());
      const headers=forwardHeaders(req.headers,host);
      headers.connection="Upgrade";headers.upgrade="websocket";
      const lines=["GET "+path+" HTTP/1.1"];
      for(const [k,v] of Object.entries(headers))for(const s of Array.isArray(v)?v:[v])lines.push(k+": "+s);
      socket.write(lines.join("\r\n")+"\r\n\r\n");
      manageSocket(client,socket,head,{threadId,key,offer,dir:o.dir,sessionsDir:o.sessionsDir,...attempt,
        log:({frame,reason,delta,upBytes})=>record({ws:frame,reason,delta,upBytes})});
    }catch{record({ws:"upgrade declined"});client.destroy();}
  });
  return {frames,close(){
    WsTurn.prototype.prepare=prepare;
    WsTurn.prototype.observe=observe;
    for(const socket of sockets)socket.destroy();
  }};
}
