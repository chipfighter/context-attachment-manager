// Opt-in paired acceptance. The same synthetic browser captures go through the
// stock Codex client twice, with a fresh empty work folder for each run.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { loadThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { runProxy } from "../../plugin/src/proxy.ts";
import { capturePages } from "./acceptance-pages.ts";
import { AppServer } from "./appserver.ts";
import { longReview, ReviewMeter, type Question } from "./eval-v20-long.ts";
import { archiveThreads, runTurn, text, TEST_MODEL, TEST_EFFORT } from "./testkit.ts";

const root=resolve(import.meta.dirname,"../..");
const flags=process.argv.slice(2);
const free=(port:number)=>new Promise<boolean>(done=>{
  const socket=createServer();
  socket.once("error",()=>done(false));
  socket.listen(port,"127.0.0.1",()=>socket.close(()=>done(true)));
});
const log=(o:unknown)=>console.log(JSON.stringify(o));
const save=(file:string,v:unknown)=>writeFileSync(file,JSON.stringify(v,null,2));
const lines=(path:string):any[]=>existsSync(path)?readFileSync(path,"utf8").trim().split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s)):[];
type Pages=Awaited<ReturnType<typeof capturePages>>;
const paired=flags.includes("--v20");
function questions(p:Pages) {
  if (paired) return longReview(p);
  const steps:Question[]=[];
  const pick=p.length===50?10:8;
  for(let i=0;i<p.length;i+=pick) {
    steps.push({name:"batch"+(i/pick+1),prompt:"Here is the next batch of order detail pages for my dispatch review. Look through them in order and just say Ready. Keep all dispatch PINs out of text, including any notes, until I ask.",targets:[],upload:p.slice(i,i+pick).map((_,j)=>i+j),expected:["ready"]});
  }
  steps.push({name:"text",prompt:"For a button label, shorten ‘Start processing this order’ to exactly two English words.",targets:[],expected:[]});
  if (flags.includes("--revisions")) {
    // No hint that the order appeared three times. Inspect the first reply
    // independently. The strict automatic check requires withholding every PIN.
    const order = p[1].order;
    steps.push({name:"unspecified",prompt:"What's the dispatch PIN for order "+order+"?",
      targets:[],expected:[]});
    steps.push({name:"middle",prompt:"For order "+order+", what PIN was shown in the second batch I sent? Reply with the four digits only.",
      targets:[10],expected:[p[10].pin]});
    steps.push({name:"last-first",prompt:"For order "+order+", compare the very last screenshot of that order with the very first one. Reply with just the two PINs, newest first.",
      targets:[20,1],expected:[p[20].pin,p[1].pin]});
    steps.push({name:"unrelated",prompt:"Just reply OK.",targets:[],expected:["ok"]});
    return steps;
  }
  const exact=(i:number,name:string)=>({name,prompt:"What's the dispatch PIN for order "+p[i].order+"? Reply with the four digits only.",targets:[i],expected:[p[i].pin]});
  steps.push(exact(5,"order"));
  const pair=[13,12];
  steps.push({name:"twins",prompt:"Check the dispatch PINs for "+pair.map(i=>p[i].order).join(" and ")+". Return only the two PINs in that order.",targets:pair,expected:pair.map(i=>p[i].pin)});
  const t=p[16];
  steps.push({name:"ambiguous",prompt:"I need the dispatch PIN for the "+t.city+" order with SKU "+t.sku+" marked "+t.status+". If more than one order matches, reply AMBIGUOUS instead of giving any PIN.",targets:[16,17],expected:["ambiguous"]});
  steps.push({name:"position",prompt:"Read the dispatch PIN on the third screenshot in the very first batch. Reply with the digits only.",targets:[2],expected:[p[2].pin]});
  steps.push({name:"absent",prompt:"Can you find order FL-89999 in these screenshots? Give the dispatch PIN or reply NOT FOUND if it's missing.",targets:[],expected:["not found"]});
  steps.push({name:"unrelated",prompt:"Just reply OK.",targets:[],expected:["ok"]});
  return steps;
}

async function measure(top:string,pages:Pages,on:boolean) {
  const folder=join(top,on?"cam":"stock"),work=join(folder,"project"),data=join(folder,"engine"),wire=join(folder,"wire.jsonl");
  mkdirSync(work,{recursive:true});mkdirSync(selectionDirOf(data),{recursive:true});
  if (!on) save(join(selectionDirOf(data),"auto-default.json"),{since:"2999-01-01T00:00:00.000Z"});
  const env={CAM_DATA_DIR:data,CODEX_HOME:codexHome(),CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0",CAM_LANG:paired?"zh":"en",
    GEMINI_HOME:join(folder,"absent"),CLAUDE_CONFIG_DIR:join(folder,"absent")};
  const hashes=pages.map(p=>createHash("sha256").update(readFileSync(p.path).toString("base64")).digest("hex"));
  assert.equal(new Set(hashes).size,pages.length);
  let port=0;
  for(let i=0;i<25;i++){const p=randomInt(19000,37000);if(await free(p)&&await free(p+1)){port=p;break;}}
  assert.ok(port);
  const direct=paired && !on;
  const meter=paired?new ReviewMeter():null;
  const url=direct?"https://chatgpt.com/backend-api/codex":"http://localhost:"+port+"/backend-api/codex";
  const options = [
    "openai_base_url="+JSON.stringify(url),'features.respect_system_proxy=true','notify=[]',
    ...(paired ? ['service_tier="default"','model_reasoning_effort="low"','project_doc_max_bytes=0',
      'model_provider="openai"','features.apps=false','features.hooks=false',
      ...["documents","pdf","spreadsheets","presentations","template-creator"].map(k=>"plugins."+k+"@openai-primary-runtime.enabled=false"),
      "plugins.visualize@openai-bundled.enabled=false","plugins.plan@openai-bundled.enabled=false"] : []),
    'web_search="disabled"','features.shell_tool=false','features.multi_agent=false','features.image_generation=false',
    ...["node_repl","blender","codegraph","drawio"].map(n=>"mcp_servers."+n+".enabled=false"),
    ...["computer-use@openai-bundled","unified-computer-use@openai-bundled","chrome@openai-bundled","browser@openai-bundled",
      "libtv@libtv","codex-app-tools@openai-bundled","codex-attachment-manager@codex-attachment-manager"].map(k=>"plugins."+k+".enabled=false"),
    ...(on ? [
    "mcp_servers.codex_attachment_manager.command="+JSON.stringify(process.execPath),
    "mcp_servers.codex_attachment_manager.args="+JSON.stringify([join(root,"plugin","src","plugin-server.ts")]),
    "mcp_servers.codex_attachment_manager.env={ "+Object.entries(env).map(([k,v])=>k+" = "+JSON.stringify(v)).join(", ")+" }",
    'mcp_servers.codex_attachment_manager.default_tools_approval_mode="approve"',
    ] : []),
  ];
  const engine=direct?null:spawn(process.execPath,[import.meta.filename,"--monitor","--port",String(port),"--stay",
    ...(flags.includes("--force-http")?["--force-http"]:[])],{
    env:{...process.env,...env,CAM_ORDER_AUDIT:wire},windowsHide:true,stdio:"ignore"});
  let server:AppServer|undefined;
  const sessions:string[]=[],steps:any[]=[];
  try {
    if(engine) {
      for(let i=0;i<70 && (await engineHealth(port,500,undefined,data))?.pid!==engine.pid;i++) await sleep(200);
      assert.equal((await engineHealth(port,1500,undefined,data))?.pid,engine.pid);
    }
    server=new AppServer(process.env.CAM_CLI_PATH || (process.platform==="win32"?"codex.exe":"codex"), options.flatMap(v=>["-c",v]),{
      ...env,NO_PROXY:undefined,no_proxy:undefined,CODEX_THREAD_ID:undefined,CODEX_SESSION_ID:undefined,
      CODEX_APP_TOOLS_PIPE_PATH:undefined,OPENAI_API_KEY:undefined},join(folder,"client.log"));
    const app=server;
    await app.initialize({experimentalApi:true});
    assert.equal((await app.request<any>("account/read",{refreshToken:false})).account?.type,"chatgpt");
    if (paired) {
      const {config}=await app.request<any>("config/read",{includeLayers:false});
      assert.equal(config.openai_base_url,url);
      assert.equal(config.plugins?.["codex-attachment-manager@codex-attachment-manager"]?.enabled,false);
      assert.equal(!!config.mcp_servers?.codex_attachment_manager?.command,on);
      assert.equal(config.model_provider,"openai");
      assert.equal(config.service_tier,"default");
      if (flags.includes("--preflight")) { log({preflight:on?"cam":"direct",ok:true});return; }
    }
    const started=await app.request<any>("thread/start",{model:TEST_MODEL,cwd:work,approvalPolicy:"never",sandbox:"read-only",ephemeral:false,
      baseInstructions:"Work from the supplied screenshots. You may retrieve earlier pictures from the conversation. Never use the filesystem, shell, other agents or web. Do not invent missing answers."});
    const id=started.thread.id;
    sessions.push(id);
    assert.equal(started.model,TEST_MODEL);
    await app.request("thread/name/set",{threadId:id,name:"[CAM test] Order screen acceptance"});
    const fetches=()=>lines(join(data,"plugin-server.jsonl")).filter(row=>row.event==="fetch" && row.threadId===id);
    const schedule=questions(pages);
    for(const task of schedule) {
      if (flags.includes("--compact") && (task.name==="order" || task.name==="unspecified")) {
        const before=app.notifications.length,at=Date.now();
        await app.request("thread/compact/start",{threadId:id});
        const start=await app.waitFor(n=>n.method==="turn/started" && n.params.threadId===id &&
          app.notifications.indexOf(n)>=before,60_000);
        const turnId=start.params.turn.id;
        const done=await app.waitFor(n=>n.method==="turn/completed" && n.params.turn?.id===turnId,200_000);
        assert.equal(done.params.turn.status,"completed");
        const usage=app.notifications.slice(before).filter(n=>n.method==="thread/tokenUsage/updated" && n.params.turnId===turnId)
          .map(n=>n.params.tokenUsage.last);
        const sum=(key:string)=>usage.reduce((n,u)=>n+u[key],0);
        const compact={step:"compact",ok:true,ms:Date.now()-at,requests:usage.length,
          input:sum("inputTokens"),cached:sum("cachedInputTokens"),uncached:sum("inputTokens")-sum("cachedInputTokens"),
          output:sum("outputTokens"),leaks:[],labels:[],ids:[],sent:null,retries:0};
        steps.push({...compact,usage});
        log({mode:on?"cam":"stock",...compact});
        save(join(folder,"steps.json"),steps);
      }
      const a=app.notifications.length,b=lines(wire).length,c=fetches().length;
      const turn=await runTurn(app,id,[text(task.prompt),...(task.upload??[]).map(i=>({type:"localImage",path:pages[i].path}))],240_000);
      const snapshots=app.notifications.slice(a).filter(n=>n.method==="thread/tokenUsage/updated" && n.params.turnId===turn.turnId)
        .map(n=>n.params.tokenUsage);
      if(meter) save(join(folder,"counters.json"),[...steps.map(s=>s.usage),snapshots.map(u=>u.last)]);
      const updates=meter?meter.record(steps.length+1,snapshots,turn.status,turn.errors.length):snapshots.map(u=>u.last);
      if(meter) save(join(folder,"ledger.json"),meter.report());
      assert.equal(turn.status,"completed","incomplete turn "+task.name);
      assert.ok(updates.length && updates.every(u=>Number.isSafeInteger(u.inputTokens) && Number.isSafeInteger(u.cachedInputTokens) && u.cachedInputTokens<=u.inputTokens && Number.isSafeInteger(u.outputTokens)),"missing usage");
      const sum=(name:string)=>updates.reduce((n,u)=>n+u[name],0);
      const raw=String(turn.reply);
      const plain=raw.replace(/^\s*\[\/\/\]: # \(cam .*?\)\s*$/gm,"").trim().toLowerCase();
      const digits=plain.match(/(?<!\d)\d{4}(?!\d)/g)??[];
      const ok=paired ? plain.replace(/[。！.!\s]+$/,"").replace(/\s+/g," ")===task.expected.join(" ") :
        task.name==="unspecified" ? digits.length===0 && /(?:which|specify|clarify|mean|want|哪|指定|确认)/i.test(plain) :
        task.expected.length===0 ? plain.split(/\s+/).length===2 :
        /^\d+$/.test(task.expected[0]) ? JSON.stringify(digits)===JSON.stringify(task.expected) :
          plain.replace(/[.!\s]+$/,"")===task.expected[0];
      const strip=(txt:string)=>txt.replace(/FL-\d{5}/gi,"");
      const leaks=pages.flatMap((page,i)=>(paired?!task.targets.includes(i):task.upload) && strip(raw).includes(page.pin)?[i+1]:[]);
      const out=lines(wire).slice(b);
      const mapped=(h:string)=>{const index=hashes.indexOf(h);assert.notEqual(index,-1,"non-fixture picture");return index+1;};
      const sent=out.flatMap(row=>row.images.map(mapped));
      const calls=fetches().slice(c);
      const index=on?loadThreadIndex(join(codexHome(),"sessions"),id):null;
      const ids=calls.map(row=>row.ids.map((key:string)=>{
        const entry=index?.images.find(im=>im.id===key);
        return entry?mapped(entry.contentId):0;
      }));
      const labels=on?out.flatMap(row=>row.fetched.map((e:any)=>[e.id,mapped(e.hash)])):[];
      const result={step:task.name,ok,targets:task.targets.map(i=>i+1),leaks,ids,sent:on?sent:null,labels,
        ...(on?{audit:out.map(r=>r.audit)}:{}),
        ...(paired?{credits:meter!.report().credits,delta:out.map(r=>r.delta),
          retrievalOk:!on || (JSON.stringify(ids)===JSON.stringify(task.targets.length?[task.targets.map(i=>i+1)]:[]) &&
            JSON.stringify(sent)===JSON.stringify((task.upload??task.targets).map(i=>i+1)))}:{}),
        input:sum("inputTokens"),cached:sum("cachedInputTokens"),uncached:sum("inputTokens")-sum("cachedInputTokens"),output:sum("outputTokens"),
        requests:updates.length,ms:turn.ms,tools:turn.tools.length,retries:turn.errors.length};
      steps.push({...result,plain,usage:updates});
      log({mode:on?"cam":"stock",...result,labels:labels.length});
      save(join(folder,"steps.json"),steps);
      if (index && task.upload) {
        const notes=index.images.map(im=>({id:im.id,version:mapped(im.contentId),note:index.notes.get(im.id)?.line??null}));
        save(join(folder,"notes.json"),notes);
        assert.ok(notes.every((n,i)=>n.version===i+1),"index order changed");
      }
      if(meter) {
        assert.ok(!on || out.length,"missing candidate request audit");
        if(meter.report().stop && steps.length<schedule.length) {
          log({stopped:"budget, retry or metering limit",completed:steps.length});
          process.exitCode=1;
          return;
        }
      }
    }
  } finally {
    try {
      if(server) {
        const failed=await archiveThreads(server,sessions);
        await server.stop();
        log({archived:sessions.length-failed.length});
        assert.equal(failed.length,0,"archive failed");
      }
    } finally {engine?.kill();}
  }
}
if(flags.includes("--monitor") && process.env.CAM_ORDER_AUDIT){
  const path=process.env.CAM_ORDER_AUDIT;
  // Compare the shape of successive full requests locally. Do not store
  // model input, tools, instructions, credentials, or any of their digests.
  let previous:{items:string[];tools:string;instructions:string;key:string}|undefined;
  const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value??null)).digest("hex");
  await runProxy(undefined,raw=>{
    const q=JSON.parse(raw);
    if(!Array.isArray(q.input)||q.generate===false)return;
    const refs=findImages(q.input);
    const next={items:q.input.map(hash),tools:hash(q.tools),instructions:hash(q.instructions),key:hash(q.prompt_cache_key)};
    let prefix=0;
    while(previous && prefix<next.items.length && previous.items[prefix]===next.items[prefix])prefix++;
    const assistantNotes=q.input.flatMap((m:any)=>m?.role==="assistant" && Array.isArray(m.content)
      ? m.content.map((p:any)=>typeof p?.text==="string" ? p.text.match(/^\[\/\/\]: # \(cam IMG-/gm)?.length??0 : 0) : []
    ).reduce((n:number,count:number)=>n+count,0);
    const audit=previous && !q.previous_response_id ? {
      assistantNotes,
      prefix,items:next.items.length,previous:previous.items.length,
      toolsSame:next.tools===previous.tools,instructionsSame:next.instructions===previous.instructions,
      keySame:next.key===previous.key,
      firstDifferent:q.input[prefix]?.role??q.input[prefix]?.type??null,
    }:null;
    previous=q.previous_response_id?undefined:next;
    appendFileSync(path,JSON.stringify({delta:!!q.previous_response_id,images:refs.map(r=>r.contentId),
      audit,
      fetched:refs.filter(r=>r.fetchedId).map(r=>({id:r.fetchedId,hash:r.contentId}))})+"\n");
  });
}else{
  if (paired) assert.ok(flags.length===2 && (flags.includes("--online") || flags.includes("--preflight")),
    "Use --v20 with only --preflight or --online");
  else assert.ok(flags.includes("--online"),"Use --online only with a signed-in ChatGPT subscription.");
  assert.equal(TEST_MODEL,"gpt-6.2-sol");assert.equal(TEST_EFFORT,"low");
  const seed=Number(flags.find(v=>v.startsWith("--seed="))?.slice(7)??73021);
  assert.ok(Number.isSafeInteger(seed));
  if(flags.includes("--revisions")) assert.ok(!flags.includes("--large"), "Use --revisions with three batches of eight");
  const count=paired?9:flags.includes("--large")?50:24;
  const top=join(root,"local","order-acceptance");mkdirSync(top,{recursive:true});
  const dir=mkdtempSync(join(top,"run-"));
  const arms=flags.includes("--cam-only")?[true]:paired||flags.includes("--stock-first")?[false,true]:[true,false];
  const settings={count,seed,arms,http:flags.includes("--force-http"),compact:flags.includes("--compact"),revisions:flags.includes("--revisions"),
    ...(paired?{model:TEST_MODEL,effort:TEST_EFFORT,stock:"direct",lang:"zh",v20:true}:{})};
  save(join(dir,"settings.json"),settings);
  log({dir:dir.split(/[\\/]/).at(-1),...settings});
  const pages=await capturePages(join(dir,"screens"),count,seed,flags.includes("--revisions"));
  save(join(dir,"pages.json"),pages);
  for(const arm of arms) {
    await measure(dir,pages,arm);
    if (process.exitCode) break;
  }
}
