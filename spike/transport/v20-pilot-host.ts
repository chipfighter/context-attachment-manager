// Real app-server with an isolated home, dummy key and local HTTP Responses peer.
// No online mode. Test the actual tool carrier, MCP and accepted excerpts.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { mkdirSync,mkdtempDisposableSync,readFileSync } from "node:fs";
import { once } from "node:events";
import { AppServer,findBundledCodex } from "../src/appserver.ts";
import { PilotMeter, responseLimit } from "../src/eval-v20-pilot-meter.ts";
import { text, archiveThreads } from "../src/testkit.ts";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { ensureAutoDefault,ensureStableIds } from "../../plugin/src/core/selection.ts";
import { effort,fixture,model,root,settings,key } from "./v20-pilot-tools.ts";
import { systemEnv,loopbackRequest } from "./v20-replay-host.ts";

type Json=Record<string,any>;
async function mock(managed:boolean) {
  const dir=join(root,"local","v20");
  mkdirSync(dir,{recursive:true});
  using temp=mkdtempDisposableSync(join(dir,"pilot-host-"));
  const profile=join(temp.path,"profile"),home=join(temp.path,"home");
  for(const d of [profile,home])mkdirSync(d);
  const f=fixture("preflight");
  const target=f.job.followups[6].answer;
  const dummy="sk-offline-no-real-credentials";
  let thread="",step=0,turn=0,id="",failure:unknown,reads=0,images=0;
  // Each deferred tool may require discovery before the actual read.
  const scripted=[0,1,2,-1,-1,-1,3,4,-1,-1,-1,-1,...(managed?[-4,-2]:[]),-1,...(managed?[-5,-3]:[]),-1,-1];
  const meter=new PilotMeter();
  const peer=createServer(async(req,res)=>{
    try{
      if(req.method!=="POST"||!loopbackRequest(req)||(req.headers.authorization&&req.headers.authorization!=="Bearer "+dummy)){
        res.writeHead(404).end();return;
      }
      const body:Buffer[]=[];
      for await(const c of req)body.push(c);
      const original=decodeBody(Buffer.concat(body),req.headers["content-encoding"])!;
      const m=JSON.parse(String(req.headers["x-codex-turn-metadata"]??"{}"));
      const out=managed?rewriteBody(original,undefined,thread,join(home,"sessions"),selectionDirOf(cfg.data),m.turn_id,
        null,undefined,{replayBudget:{dir:selectionDirOf(cfg.data),limit:32*1024**2,
          stage:fn=>{res.once("finish",fn);},stageScreens:fn=>{res.once("finish",fn);}}}):{body:original,report:{} as Json};
      const q=JSON.parse(out.body.toString()),raw=JSON.parse(original.toString());
      const refs=findImages(q.input);
      const tools=[...(q.tools??[]),...q.input.filter((v:Json)=>v.type==="additional_tools").flatMap((v:Json)=>v.tools)];
      const all=tools.flatMap((v:Json)=>v.tools??[v]);
      if(!step){
        assert.equal(q.model,model);
        assert.equal(q.reasoning?.effort,effort);
        for(const tool of f.tools)assert(all.some((v:Json)=>v.name===tool.name),"acquisition must be directly callable");
        assert.equal(JSON.stringify(q.input).includes("mcp__"+key),managed);
      }
      const job=scripted[step++],rid="resp_"+step;
      assert(job!=null);
      const base={status:"completed",call_id:"call_"+step};
      const wire=JSON.stringify(q.input);
      const log=wire.match(/LOG-[0-9a-f]{32}/)?.[0];
      if(log)id=log;
      const latest=raw.input.at(-1);
      const value=latest?.output;
      if(turn===1&&job===-1)assert.equal(value,f.pages[2].result.output);
      if(managed&&turn===2)assert(log&&!wire.includes(target)&&!refs.length,"no joint release");
      let item:Json;
      if(job>=0){
        item={...base,type:"function_call",name:f.pages[job].call.name,id:"fc_"+step,arguments:JSON.stringify({page:f.inputs[job]})};
      }else if(job===-4||job===-5){
        const name=job===-4?"cam_read_log":"cam_view_image";
        item={...base,type:"custom_tool_call",namespace:"functions",name:"exec",id:"ctc_"+step,
          input:'text(ALL_TOOLS.filter(t=>t.name.includes("'+name+'")));'};
      }else if(job===-2||job===-3){
        assert(id);
        const name=job===-2?"cam_read_log":"cam_view_image";
        const args=job===-2?{id,start:117,count:1}:{ids:["IMG-002"]};
        const cmd="const r=await tools.mcp__"+key+"__"+name+"("+JSON.stringify(args)+");"+
          (job===-2?"text(r.content[0].text);":'for(const p of r.content) if(p.type==="image")image(p);');
        item=all.some((t:Json)=>t.name==="exec")?{...base,type:"custom_tool_call",namespace:"functions",name:"exec",id:"ctc_"+step,input:cmd}:
          {...base,type:"function_call",name:"mcp__"+key+"__"+name,id:"fc_"+step,arguments:JSON.stringify(args)};
      }else{
        if(managed&&turn===8){assert(wire.includes(target),"line lookup did not return the right row");reads++;}
        if(managed&&turn===9){assert(wire.includes(f.pages[1].result.output[0].image_url),"picture mismatch");images++;}
        item={type:"message",id:"msg_"+step,status:"completed",role:"assistant",
          content:[{type:"output_text",text:turn===1?f.job.answer:f.job.followups[turn-2].answer,annotations:[]}]};
      }
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      const emit=(e:Json)=>res.write("event: "+e.type+"\ndata: "+JSON.stringify(e)+"\n\n");
      emit({type:"response.created",response:{id:rid,model,status:"in_progress",output:[]}});
      emit({type:"response.output_item.added",output_index:0,item:{...item,status:"in_progress",content:[]}});
      emit({type:"response.output_item.done",output_index:0,item});
      emit({type:"response.completed",response:{id:rid,model,status:"completed",output:[item],
        usage:{input_tokens:1000,output_tokens:10,total_tokens:1010,input_tokens_details:{cached_tokens:0}}}});
      res.end();
    }catch(e){failure??=e;res.writeHead(400).end();}
  });
  peer.on("upgrade",(_req,socket)=>{console.log("offline upgrade");socket.on("error",()=>{});socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");});
  peer.listen(0,"127.0.0.1");
  await once(peer,"listening");
  const address=peer.address();assert(address&&typeof address==="object");
  const url="http://127.0.0.1:"+address.port;
  const cfg=settings(temp.path,home,url+"/backend-api/codex",managed);
  if(managed){ensureAutoDefault(selectionDirOf(cfg.data));ensureStableIds(selectionDirOf(cfg.data));}
  const blocked="http://127.0.0.1:1";
  const env={...Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined])),...systemEnv(),...cfg.env,
    CODEX_SQLITE_HOME:home,OPENAI_API_KEY:dummy,HOME:profile,USERPROFILE:profile,APPDATA:profile,LOCALAPPDATA:profile,
    TMP:profile,TEMP:profile,TMPDIR:profile,HTTP_PROXY:blocked,HTTPS_PROXY:blocked,ALL_PROXY:blocked,NO_PROXY:"localhost,127.0.0.1",
    http_proxy:blocked,https_proxy:blocked,all_proxy:blocked,no_proxy:"localhost,127.0.0.1"};
  const args=cfg.options.filter(s=>!s.includes("respect_system_proxy"))
    .concat("chatgpt_base_url="+JSON.stringify(url)).flatMap(v=>["-c",v]);
  const app=new AppServer(findBundledCodex(),args,env,join(temp.path,"host.log"),f.perform);
  try {
    await app.initialize({experimentalApi:true});
    const started=await app.request("thread/start",{...cfg.start,dynamicTools:f.tools});
    thread=started.thread.id;assert.equal(started.model,model);
    for(const prompt of [f.job.prompt,...f.job.followups.map(v=>v.prompt)]){
      f.setTurn(++turn);
      const result=await app.request("turn/start",{threadId:thread,input:[text(prompt)],effort});
      const r=await app.waitFor(n=>n.method==="turn/completed"&&n.params.turn.id===result.turn.id,14000);
      if(failure)throw failure;
      assert.equal(r.params.turn.status,"completed",r.params.turn.error?.message);
      for(const e of app.notifications)if(e.method==="thread/tokenUsage/updated"&&e.params.turnId===result.turn.id){
        meter.record(turn,e.params.tokenUsage);
        assert(!meter.stop(responseLimit(managed)));
      }
    }
    assert.deepEqual(f.used,[0,1,2,3,4]);
    assert.equal(meter.rows.length,managed?19:15);
    assert(!f.denied.length&&reads===Number(managed)&&images===Number(managed));
    if(managed)assert.deepEqual(readFileSync(join(cfg.data,"pilot-tools.jsonl"),"utf8").trim().split("\n").map(s=>JSON.parse(s).name),
      ["cam_read_log","cam_view_image"]);
    console.log({managed,turn,step,reads,images,ok:true});
  } catch(e) {
    console.error(readFileSync(join(temp.path,"host.log"),"utf8").slice(0,900),app.notifications.filter(n=>n.method==="error").at(0)?.params?.error?.message);
    throw e;
  } finally {
    if(thread)await archiveThreads(app,[thread]);
    await app.stop();
    peer.closeAllConnections();peer.close();
  }
}
if(import.meta.main){
  assert.equal(process.argv.length,2);
  for(const managed of [true,false])await mock(managed);
}
