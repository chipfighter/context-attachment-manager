// Opt-in, bounded paired trial. Run the isolated v20-pilot-host.ts first.
// Never publish an account profile, client logs or raw conversation records.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes,randomInt } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync,mkdtempSync,readFileSync,writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join,basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { buildOf, engineHealth } from "../../plugin/src/engine.ts";
import { runProxy } from "../../plugin/src/proxy.ts";
import { AppServer,findBundledCodex } from "../src/appserver.ts";
import { archiveThreads,text } from "../src/testkit.ts";
import { PilotMeter, responseLimit } from "../src/eval-v20-pilot-meter.ts";
import { effort,fixture,model,root,settings,key } from "./v20-pilot-tools.ts";

type Json=Record<string,any>;
const print=(v:Json)=>console.log(JSON.stringify(v));
const save=(file:string,v:unknown)=>writeFileSync(file,JSON.stringify(v,null,2));
function rows(file:string):Json[]{
  return existsSync(file)?readFileSync(file,"utf8").split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s)):[];
}
const free=(port:number)=>new Promise<boolean>(resolve=>{
  const s=createServer().once("error",()=>resolve(false));
  s.listen(port,"127.0.0.1",()=>s.close(()=>resolve(true)));
});
async function available(){
  for(let i=0;i<25;i++){
    const p=randomInt(19000,36500);
    if(await free(p)&&await free(p+1))return p;
  }
  throw Error("no port");
}

// Inspect only model-facing requests of this isolated test engine. Never
// capture request headers, body text, key material or images on disk.
async function monitor(){
  const f=fixture(process.env.CAM_PILOT_SEED!);
  const target=f.job.followups[6].answer;
  const originals=f.pages.flatMap(p=>findImages([p.result]).map(i=>i.contentId));
  const file=join(process.env.CAM_DATA_DIR!,"wire.jsonl");
  await runProxy(undefined,raw=>{
    const q=JSON.parse(raw);
    if(!Array.isArray(q.input)||q.generate===false)return;
    const wire=JSON.stringify(q.input);
    const audit={delta:!!q.previous_response_id,model:q.model,effort:q.reasoning?.effort,
      hasRow:wire.includes(target),excerpt:/LOG-[a-f0-9]{32}/.test(wire),
      images:findImages(q.input).map(i=>originals.indexOf(i.contentId)+1)};
    appendFileSync(file,JSON.stringify(audit)+"\n");
  });
}

async function arm(parent:string,seed:string,managed:boolean,online:boolean) {
  const mode=managed?"cam":"native",folder=join(parent,mode);
  const port=managed?await available():0;
  const url=managed?"http://localhost:"+port+"/backend-api/codex":"https://chatgpt.com/backend-api/codex";
  const cfg=settings(folder,codexHome(),url,managed);
  const wire=join(cfg.data,"wire.jsonl"),tools=join(cfg.data,"pilot-tools.jsonl");
  const f=fixture(seed),meter=new PilotMeter(),turns:Json[]=[];
  const limit=responseLimit(managed);
  const proxy=managed?spawn(process.execPath,[import.meta.filename,"--monitor","--port",String(port),"--stay"],{
    env:{...process.env,...cfg.env,CAM_PILOT_SEED:seed},windowsHide:true,stdio:"ignore"}):null;
  let app:AppServer|undefined,thread="",reason:string|undefined;
  const persist=()=>save(join(folder,"report.json"),{mode,model,effort,turns,reason,total:meter.total(),rows:meter.rows});
  try{
    if(proxy){
      for(let i=0;i<60&&(await engineHealth(port,500,undefined,cfg.data))?.pid!==proxy.pid;i++)await sleep(200);
      const health=await engineHealth(port,1000,undefined,cfg.data);
      assert.equal(health?.pid,proxy.pid);
      assert.equal(health?.build,buildOf());
    }
    const client=app=new AppServer(findBundledCodex(),cfg.options.flatMap(a=>["-c",a]),
      {...cfg.env,OPENAI_API_KEY:undefined,OPENAI_BASE_URL:undefined,CODEX_THREAD_ID:undefined,
        CODEX_SESSION_ID:undefined,CODEX_APP_TOOLS_PIPE_PATH:undefined,NO_PROXY:undefined,no_proxy:undefined},
      join(folder,"client.log"),f.perform);
    await client.initialize({experimentalApi:true});
    assert.equal((await client.request("account/read",{refreshToken:false})).account?.type,"chatgpt");
    const {config}=await client.request("config/read",{includeLayers:false});
    assert.equal(config.openai_base_url,url);
    assert.equal(config.model_provider,"openai");
    assert.equal(config.service_tier,"default");
    assert.equal(config.model_reasoning_effort,effort);
    assert.equal(config.plugins?.["codex-attachment-manager@codex-attachment-manager"]?.enabled,false);
    assert.equal(!!config.mcp_servers?.[key]?.command,managed);
    assert(!Object.entries(config.mcp_servers??{}).some(([k,v])=>k!==key&&(v as Json).enabled!==false),"other MCP enabled");
    print({mode,route:managed?"isolated proxy":"direct",model,effort,tier:config.service_tier,ready:true});
    if(!online)return;
    const started=await client.request("thread/start",{...cfg.start,dynamicTools:f.tools});
    thread=started.thread.id;
    save(join(folder,"session.json"),{thread,model:started.model,effort:started.reasoningEffort,tier:started.serviceTier});
    assert.equal(started.model,model);
    assert.equal(started.modelProvider,"openai");
    assert.equal(started.reasoningEffort,effort);
    assert(!started.serviceTier||started.serviceTier==="default");
    await client.request("thread/name/set",{threadId:thread,name:"[CAM test] 自提柜界面复核"});
    for(const [i,task] of [f.job,...f.job.followups].entries()){
      const n=i+1;
      f.setTurn(n);
      if(i)await sleep(2000);
      const before=client.notifications.length,first=rows(wire).length,offset=rows(tools).length;
      const previous=meter.rows.length,at=Date.now();
      const {turn}=await client.request("turn/start",{threadId:thread,input:[text(task.prompt)],effort,model,serviceTier:"default"});
      let interrupted=false;
      const interrupt=(why:string)=>{
        reason??=why;
        if(!interrupted){
          interrupted=true;
          void client.request("turn/interrupt",{threadId:thread,turnId:turn.id},5000).catch(()=>{});
        }
      };
      const done=await client.waitFor(event=>{
        const p=event.params;
        if(p.threadId!==thread||(p.turnId??p.turn?.id)!==turn.id)return false;
        if(event.method==="thread/tokenUsage/updated"){
          try{
            meter.record(n,p.tokenUsage);
            persist();
            if(meter.stop(limit))interrupt("budget");
          }catch{interrupt("unreconciled counters");}
        }
        if(event.method==="error")interrupt("retry or server error");
        if(event.method==="model/rerouted")interrupt("model rerouted");
        return event.method==="turn/completed";
      },150000).catch(async e=>{interrupt("timeout");await sleep(350);throw e;});
      const events=client.notifications.slice(before).filter(e=>(e.params.turnId??e.params.turn?.id)===turn.id);
      const msgs=events.filter(e=>e.method==="item/completed").map(e=>e.params.item);
      const messages=msgs.filter(s=>s.type==="agentMessage").map(s=>s.text).join("\n");
      const plain=messages.replace(/^\s*\[\/\/\]: # \(cam .*?\)\s*$/gm,"").trim();
      const sent=rows(wire).slice(first),mcp=rows(tools).slice(offset).map(r=>r.name);
      const last=done.params.turn;
      const item={step:n,status:last.status,ms:Date.now()-at,responses:meter.rows.length-previous,
        used:[...f.used],denied:f.denied.length,mcp,sent,plain,messages,
        tools:msgs.filter(s=>!["reasoning","userMessage","agentMessage"].includes(s.type)).map(s=>[s.type,s.status]),
        retries:events.filter(e=>e.method==="error").length};
      turns.push(item);
      if(last.status!=="completed"||item.retries||!item.responses)reason??="failed or unmetered";
      if(managed&&(!sent.length||sent.some(s=>s.images.includes(0)||s.model&&s.model!==model||s.effort&&s.effort!==effort)))
        reason??="unverified delivery";
      if(n===1&&(f.used.length!==3||managed&&(!sent.some(s=>s.hasRow)||!sent.some(s=>s.images.includes(2)))))
        reason??="acquisition incomplete";
      if(n===2&&managed&&(!sent.some(s=>s.hasRow)||sent.some(s=>s.images.length||s.excerpt)))
        reason??="expected original log without screenshots";
      if(n===4&&f.used.length!==5)reason??="second batch incomplete";
      if(f.denied.length)reason??="unexpected acquisition";
      if(meter.stop(limit))reason??="budget";
      persist();
      print({mode,step:n,status:item.status,responses:item.responses,used:f.used.length,mcp,reason,...meter.total()});
      if(reason)break;
    }
    return {complete:turns.length===10&&!reason,total:meter.total()};
  } finally {
    try{
      if(app){
        const errors=thread?await archiveThreads(app,[thread]):[];
        await app.stop();
        if(thread)print({mode,archived:!errors.length});
        assert(!errors.length,"archive failed");
      }
    }finally{proxy?.kill();if(online)persist();}
  }
}

if(import.meta.main){
  const arg=process.argv[2];
  if(arg==="--monitor"&&process.env.CAM_PILOT_SEED&&process.env.CAM_DATA_DIR)await monitor();
  else {
    assert(process.argv.length===3&&["--preflight","--online"].includes(arg),"Choose --preflight or --online");
    const online=arg==="--online";
    const top=join(root,"local","v20");mkdirSync(top,{recursive:true});
    const parent=mkdtempSync(join(top,online?"pilot-paid-":"pilot-check-"));
    const seed=randomBytes(16).toString("hex");
    save(join(parent,"settings.json"),{seed,model,effort,online,build:buildOf()});
    print({run:basename(parent),online,build:buildOf()});
    const a=await arm(parent,seed,true,online);
    if(!online||a?.complete){
      const b=await arm(parent,seed,false,online);
      if(online&&a&&b)print({complete:b.complete,credits:a.total.credits+b.total.credits});
      if(online&&!b?.complete)process.exitCode=1;
    } else {print({stop:"no second arm"});process.exitCode=1;}
  }
}
