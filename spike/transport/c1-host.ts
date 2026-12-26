// Windows C0/C1. Stock marketplace host with a process-local MCP test bridge.
// No plugin upgrade; the only selectable sources are synthetic test WAVs.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { sendUpstream, closeConnections } from "../../plugin/src/core/engine/upstream.ts";
import { forwardHeaders, routeOf } from "../../plugin/src/proxy.ts";
import { decodeBody, encodeBody, outboundProxy } from "../../plugin/src/core/engine/transport.ts";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { archiveThreads,text } from "../src/testkit.ts";
import { budget } from "./astra-route.ts";
import { guidance, sample } from "./astra-clips.ts";
import { dummy,base,model,prepare,checkPlugin,type Mode } from "./c1-client.ts";
import { projectAudio } from "./c1-project.ts";
import { prepared, resolveSlots } from "./c1-receipts.ts";
import { listenWs } from "./c1-online-ws.ts";

type Json=Record<string,any>;
const endpoint="/backend-api/codex/responses";
const log=(o:Json)=>console.log(JSON.stringify(o));
const make="ffmpeg -nostdin -v error -y -i source.wav -af volume=0.7 -ar 24000 -ac 1 -c:a pcm_s16le take.wav";
const read=`node -e "process.stdout.write(require('node:fs').readFileSync('take.wav').toString('base64'))"`;
const proposal="用 FFmpeg 把当前目录的 source.wav 音量降 3 dB，导出为 take.wav，保持原格式。亲自听一下导出的成品，几声短音？最后一声比第一声高还是低？只说结论。只用当前目录，不联网。";
const listen="const result=await tools.mcp__codex_attachment_manager__cam_listen";
function commands(mode:Mode) {
  const get='const s=await tools.exec_command({cmd:'+JSON.stringify(read)+',max_output_tokens:200000});';
  return ['text(await tools.exec_command({cmd:'+JSON.stringify(make)+'}));',
    'text(ALL_TOOLS.filter(t=>t.name.includes("codex_attachment_manager")));',
    mode==="stock"?get+'audio("data:audio/wav;base64,"+s.output.trim());':
    (mode==="bytes"?get:"")+listen+'({file:"take.wav"'+(mode==="bytes"?',wav:s.output.trim()':'')+'});text(result.content[0].text);'];
}
export function mock(res:ServerResponse,n:number,codes:string[],name="exec") {
  const cmd=codes[n-1];
  const item=cmd&&name==="wait"?{type:"function_call",name,namespace:"functions",status:"completed",id:"fc_"+n,call_id:"call_"+n,arguments:cmd}:
    cmd?{type:"custom_tool_call",name,namespace:"functions",status:"completed",id:"ctc_"+n,call_id:"call_"+n,input:cmd}:
    {type:"message",id:"msg_"+n,role:"assistant",status:"completed",content:[{type:"output_text",text:"OK",annotations:[]}]};
  const response={id:"resp_"+n,model,status:"in_progress",output:[]};
  res.writeHead(200,{"content-type":"text/event-stream"});
  const event=(e:Json)=>res.write("event: "+e.type+"\ndata: "+JSON.stringify(e)+"\n\n");
  event({type:"response.created",response});
  event({type:"response.output_item.added",output_index:0,item:{...item,status:"in_progress",content:[]}});
  event({type:"response.output_item.done",output_index:0,item});
  event({type:"response.completed",response:{...response,status:"completed",output:[item],
    usage:{input_tokens:1000,output_tokens:10,total_tokens:1010,input_tokens_details:{cached_tokens:0}}}});
  res.end();
}

type Trial=Mode|"discover"|"ws"|"delta"|"retry";
async function run(trial:Trial,batch?:string) {
  const live=!!batch;
  const mode:Mode=trial==="discover"||trial==="ws"||trial==="delta"||trial==="retry"?"grant":trial;
  const meter=batch?budget("c1-"+batch,{sessions:6,requests:45,input:600000,output:15000}):null;
  const target={host:"chatgpt.com",port:443,secure:true,via:live?outboundProxy(process.env,undefined,"chatgpt.com"):null};
  const codes=commands(mode), rows:Json[]=[];
  let thread="", rollout="", turn="", active=false, failure:unknown, plugin="";
  const clip=sample();
  let startedAt=0;
  const state=(on:boolean)=>writeFileSync(join(c.dir,"active.json"),JSON.stringify({active:on,epoch:c.epoch,thread,turn,
    plugin,rollout,route:url,grant:mode==="grant"}));
  function activate(meta:Json){
    assert(active&&meta.thread_id===thread&&meta.turn_id&&!meta.parent_thread_id&&!meta.forked_from_thread_id&&!meta.subagent_kind);
    if(!turn){turn=meta.turn_id;state(true);}
    assert(turn===meta.turn_id&&plugin===PLUGIN_ID);
  }
  function resolve(original:Json[],rewritten:Json[]){
    const slots=resolveSlots({dir:c.dir,epoch:c.epoch,thread,turn,route:url,bytes:mode==="bytes"},original,rewritten);
    for(const slot of slots)assert(slot.wav.equals(readFileSync(file)));
    return slots;
  }
  const peer=createServer({maxHeaderSize:256*1024},async(req,res)=>{
    if(failure||!active||req.method!=="POST"||req.url!==endpoint||req.headers.origin||
       req.socket.remoteAddress!=="127.0.0.1"||req.headers.host!==host){res.writeHead(404).end();return;}
    try {
      const chunks:Buffer[]=[];
      for await(const b of req)chunks.push(b);
      const raw=Buffer.concat(chunks),enc=req.headers["content-encoding"],decoded=decodeBody(raw,enc)!;
      const meta=JSON.parse(String(req.headers["x-codex-turn-metadata"]??"{}"));
      activate(meta);
      const origin=JSON.parse(decoded.toString());
      assert(origin.model===model&&origin.reasoning?.effort==="low"&&origin.stream&&!origin.previous_response_id);
      const rewritten=engine.rewriteBody(decoded,undefined,thread,join(c.home,"sessions"),selection,turn);
      const q=JSON.parse(rewritten.body.toString());
      const originals=(input:Json[])=>input.flatMap(i=>Array.isArray(i.output)?i.output:[])
        .filter(p=>p.type==="input_audio").map(p=>Buffer.from(String(p.audio_url).split(",")[1],"base64"));
      const expected=existsSync(file)?readFileSync(file):null;
      const attempts=prepared(c.dir);
      const out=projectAudio(q.input,resolve(origin.input,q.input));
      if(live&&attempts.length!==out.count)throw Error("Ambiguous or missing audio result");
      q.input=out.input;
      if(trial!=="discover"&&(mode==="grant"||mode==="bytes"))q.input.unshift({type:"message",role:"developer",content:[{type:"input_text",text:
        mode==="bytes"?"For listening use cam_listen. Read the WAV using sandboxed exec_command in Code Mode with max_output_tokens:200000, pass base64 as wav and print only the returned text receipt. Never print the base64. The recording accompanies the receipt only when delivered.":guidance}]});
      const wire=encodeBody(Buffer.from(JSON.stringify(q)),enc);
      const sounds=originals(q.input);
      const step:Json={n:rows.length+1,hostWire:raw.length,wire:wire.length,hostAudio:originals(origin.input).length,
        issued:attempts.length,expanded:out.count,sounds:sounds.length,exact:!!expected&&sounds.length>0&&sounds.every(b=>b.equals(expected)),
        elapsedMs:Math.round(performance.now()-startedAt)};
      rows.push(step);log(step);
      if(!live){
        assert(!req.headers.authorization||req.headers.authorization==="Bearer "+dummy);
        if(trial==="retry"&&step.n===4){
          assert.equal(step.expanded,1);assert(step.exact);
          res.writeHead(503,{"retry-after":"0"}).end("retry synthetic test");return;
        }
        mock(res,step.n,codes);return;
      }
      assert(routeOf(endpoint,req.headers)?.host===target.host&&req.headers["chatgpt-account-id"]&&/^Bearer /.test(req.headers.authorization??""));
      assert(meter&&rows.length<=10);
      const headers=forwardHeaders(req.headers,target.host);
      headers["content-length"]=String(wire.length);
      meter.reserve();
      const t0=performance.now();
      const answer=await sendUpstream(target,{method:"POST",path:endpoint,headers,body:wire},AbortSignal.timeout(100000));
      const buf:Buffer[]=[];
      let tail="";
      for await (const b of answer.body){
        const elapsed=Math.round(performance.now()-t0);
        step.firstBodyMs??=elapsed;
        if(step.firstTextMs==null&&!answer.headers["content-encoding"]){
          tail+=b.toString("utf8");
          if(tail.includes("event: response.output_text.delta"))step.firstTextMs=elapsed;
          tail=tail.slice(-64);
        }
        buf.push(b);
      }
      assert.equal(answer.status,200,"unexpected status "+answer.status);
      const reply=Buffer.concat(buf);
      step.usage=meter.finish(decodeBody(reply,answer.headers["content-encoding"] as string|undefined)!.toString());
      res.writeHead(answer.status,answer.headers).end(reply);
    }catch(e){failure??=e;res.writeHead(400).end("test stopped");}
  });
  peer.listen(0,"127.0.0.1");peer.unref();await once(peer,"listening");
  const address=peer.address();assert(address&&typeof address==="object");
  const host=(live?"localhost:":"127.0.0.1:")+address.port,url="http://"+host+"/backend-api/codex";
  const c=prepare(mode,url,live);
  using bin=c.bin;
  const source=join(c.work,"source.wav"),file=join(c.work,"take.wav");
  writeFileSync(source,Buffer.from(clip.data,"base64"));
  const fromCache=(path:string)=>import(pathToFileURL(resolvePlugin(c.server,path)).href);
  const engine=await fromCache("adapters/codex/engine.ts");
  const selection=join(c.data,"selection");
  const defaults=await fromCache("core/selection.ts");
  defaults.ensureAutoDefault(selection);defaults.ensureStableIds(selection);
  const ws=meter&&(trial==="ws"||trial==="delta")?listenWs(peer,{host,via:target.via,dir:selection,sessionsDir:join(c.home,"sessions"),
    trial,meter,thread:()=>thread,active:()=>!!active&&!failure,activate,resolve}):null;
  if(!ws)peer.on("upgrade",(_,socket)=>{socket.on("error",()=>{});socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");});
  const app=c.launch();
  log({run:c.dir.split(/[\\/]/).at(-1),trial,live});
  try{
    await app.initialize({experimentalApi:true});
    const {config}=await app.request("config/read",{includeLayers:false});
    assert(config.openai_base_url===url && config.model_provider==="openai"&&config.service_tier==="default");
    if(live)assert.equal((await app.request("account/read",{refreshToken:false})).account?.type,"chatgpt");
    const start=await app.request("thread/start",{model,modelProvider:"openai",cwd:c.work,sandbox:"workspace-write",
      ephemeral:false,approvalPolicy:"never"});
    thread=start.thread.id;rollout=start.thread.path;
    assert(start.model===model&&start.reasoningEffort==="low");
    const checked=await checkPlugin(app,thread,mode);
    plugin=checked.plugin;log(checked);
    assert(c.audit().some(e=>e.event==="launcher"));
    await app.request("thread/name/set",{threadId:thread,name:"[CAM test] C1 synthetic audio"});
    meter?.start(trial);
    active=true;startedAt=performance.now();
    const r=await app.request("turn/start",{threadId:thread,input:[text(proposal)],effort:"low",model,serviceTier:"default"});
    const finished=await app.waitFor(e=>e.method==="turn/completed"&&e.params.turn.id===r.turn.id,200000);
    if(failure)throw failure;
    assert.equal(finished.params.turn.status,"completed",finished.params.turn.error?.message);
    const items=app.notifications.filter(e=>e.method==="item/completed"&&e.params.turnId===r.turn.id).map(e=>e.params.item);
    const msg=items.filter(x=>x.type==="agentMessage").map(x=>x.text).join(" ");
    const history=readFileSync(rollout,"utf8"), contents=existsSync(file)?readFileSync(file):null;
    const fragment=contents?.toString("base64").slice(18000,20000);
    const summary={mode,trial,live,rows,checked,audit:c.audit(),answer:msg,expected:[clip.count,clip.rising?"higher":"lower"],
      ws:ws?.frames,bytes:contents?.length,rolloutBytes:statSync(rollout).size,
      rawRecorded:!!fragment&&history.includes(fragment),
      recordedIn:fragment?history.split("\n").filter(l=>l.includes(fragment)).map(l=>JSON.parse(l).type):[],
      rawInEvents:!!fragment&&JSON.stringify(app.notifications).includes(fragment),
      inline:history.split('"type":"input_audio"').length-1,elapsedMs:Math.round(performance.now()-startedAt)};
    writeFileSync(join(c.dir,"summary.json"),JSON.stringify(summary,null,2));
    log({...summary,ws:ws?.frames.length,rows:rows.length});
    if(!live){
      assert(contents);
      const last=rows.at(-1)!;
      assert.equal(last.expanded,Number(mode==="bytes"||mode==="grant"));
      assert.equal(last.hostAudio,Number(mode==="stock"));
      assert.equal(last.exact,mode!=="path");
      if(trial==="retry")assert(rows.length===5&&summary.audit.filter(e=>e.event==="probe").length===1);
      if(mode==="path")assert(summary.audit.some(e=>e.reason==="path-is-not-grant")&&!last.issued);
      if(mode==="grant")assert(!summary.inline&&!summary.rawRecorded&&!summary.rawInEvents);
    }
  } finally {
    active=false;state(false);
    try{if(thread){const errors=await archiveThreads(app,[thread]);log({archived:errors.length===0});assert(!errors.length);}}
    finally{await app.stop();ws?.close();peer.closeAllConnections();peer.close();closeConnections();}
  }
}
function resolvePlugin(server:string,path:string) {return join(server,"..",path);}
if(import.meta.main) {
  const [flag="--offline",mode="grant",batch]=process.argv.slice(2);
  assert((flag==="--offline"?["stock","grant","bytes","path","retry"]:["stock","grant","discover","ws","delta"]).includes(mode));
  mkdirSync(base,{recursive:true});
  if(flag==="--offline")await run(mode as Trial);
  else {
    assert(flag==="--online"&&batch&&/^[a-z0-9-]{1,24}$/.test(batch));
    mkdirSync(join(base,"../astra-audio"),{recursive:true});
    const lock=join(base,batch+".lock");closeSync(openSync(lock,"wx"));
    try{await run(mode as Trial,batch);}finally{unlinkSync(lock);}
  }
}
