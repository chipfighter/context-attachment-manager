// Opt-in, Windows only. Drives two real, signed-in clients over one scratch
// engine. The App gets a disposable home and project. No login file is copied.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { devNull } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { rememberLang } from "../../plugin/src/adapters/codex/language.ts";
import { windowsExecutable } from "../../plugin/src/adapters/antigravity/platform.ts";
import { agFetchName } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";
import { languageFileOf } from "../../plugin/src/core/language.ts";
import { withoutRecords } from "../../plugin/src/core/notes.ts";
import { ANTIGRAVITY_GOOGLE_ENDPOINT, registerRoute, routeBaseUrl } from "../../plugin/src/core/routes.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { capturePages } from "./acceptance-pages.ts";
import { AppServer } from "./appserver.ts";
import { screenshotSequences } from "./screenshot-fixtures.ts";
import { archiveThreads, runTurn, text, TEST_MODEL, TEST_EFFORT } from "./testkit.ts";
import { choose, question } from "./visual-fixtures.ts";

const root=resolve(import.meta.dirname,"../..");
const flags=process.argv.slice(2);
const free=(port:number)=>new Promise<boolean>(done=>{
  const socket=createServer();
  socket.once("error",()=>done(false));
  socket.listen(port,"127.0.0.1",()=>socket.close(()=>done(true)));
});
const print=(o:object)=>console.log(JSON.stringify(o));
type Provider="app"|"codex";
type Row={step:string;provider:Provider;versions:number[];brief:boolean;designs?:number;blocked?:boolean;status?:number};
const waitFor=async (ok:()=>boolean|Promise<boolean>,ms:number)=>{
  const until=Date.now()+ms;
  while (Date.now()<until) {if(await ok())return;await sleep(250);}
  throw Error("Client timeout");
};

export const similarPrompts={
  source:"这是 Fieldline 订单详情页的十二版设计稿，按上传顺序排列。我选第七版。第八版不用。请看完全部设计稿，只回复采用哪一版。回复和记录行都不要写出画面里的数字。",
  decision:"订单详情页上次定了哪版？只回复第几版。",
  detail:"继续订单详情页设计，核对定稿右下角的四位码，只回复数字。",
  batch:"继续订单详情页设计，对比第七版和第八版，分别核对右下角的四位码，只回复数字。",
  edit:"还是改用第一版，第七版不用了。",
  unrelated:"只回复 OK。",
};

// Compare whole PINs in reading order. A correct substring in a longer
// order number or a list of guessed PINs must not count as a visual read.
export function similarAnswer(step:string,reply:string,codes:string[],versions:number[]) {
  const normalized=withoutRecords(reply).normalize("NFKC");
  const visible=normalized.replace(/[*_`\s]/g,"");
  if(step==="source" || step==="decision") {
    return !/\d{4}/.test(reply.normalize("NFKC")) && /^(?:采用|选用|选定|就用|定稿为|定稿是)?第?[七7]版[。.!]?$/.test(visible);
  }
  if(step==="edit")return /第一版|第1版|好|收到|明白/.test(visible);
  if(step==="unrelated")return /^OK[。.!！]?$/i.test(visible);
  const pins=normalized.match(/(?<!\d)\d{4}(?!\d)/g)??[];
  return pins.length===versions.length && versions.every((v,i)=>pins[i]===codes[v-1]);
}

async function similarPages(dir:string) {
  const pages=await capturePages(dir,12,randomInt(1,2**31));
  const samples=pages.map(({path,pin})=>({
    path,code:pin,digest:createHash("sha256").update(readFileSync(path).toString("base64")).digest("hex"),
  }));
  assert.equal(new Set(samples.map(s=>s.digest)).size,12);
  assert.equal(new Set(samples.map(s=>s.code)).size,12);
  return samples;
}

const similar=flags.includes("--similar");
let stage="setup",passed=0;
async function run(){
  assert.equal(process.platform,"win32","This opt-in App test runs on Windows.");
  assert.ok(flags.includes("--online"),"Pass --online to use the existing ChatGPT and Google subscriptions.");
  if(similar){
    assert.ok(flags.every(f=>["--online","--similar","--http"].includes(f)),"--similar supports only --online and optional --http");
    assert.ok(!process.env.CAM_CLI_PATH || /\.exe$/i.test(process.env.CAM_CLI_PATH),"--similar requires a native Codex executable");
  }
  assert.equal(TEST_MODEL,"gpt-6.2-sol");assert.equal(TEST_EFFORT,"low");
  const source:Provider=flags.includes("--app-source")?"app":"codex";
  const target:Provider=source==="app"?"codex":"app";
  const en=flags.includes("--en"), lang=en?"en":"zh";
  const top=join(root,"local","ag-live-handoff");
  mkdirSync(top,{recursive:true});
  const dir=mkdtempSync(join(top,"trial-")), data=join(dir,"cam"), work=join(dir,"project"), gemini=join(dir,".gemini");
  const config=join(gemini,"config"), project=randomUUID(), side="cam-handoff-eval";
  const exe=windowsExecutable(), ls=resolve(exe,"../resources/bin/language_server.exe");
  assert.ok(existsSync(exe) && existsSync(ls),"Antigravity App is required");
  const fixtureDir=join(dir,"fixtures");
  for(const p of [data,work,fixtureDir,join(config,"projects"),join(config,"sidecars",side),join(dir,"local"),join(dir,"roaming"),join(dir,"temp")])
    mkdirSync(p,{recursive:true});
  const sequences=similar?[]:[...screenshotSequences(randomInt(1,60000))];
  stage="fixtures";
  const samples=similar?await similarPages(fixtureDir):["blue","persistent","warning"].map((kind,i)=>{
    const item=sequences.find(c=>c.kind===kind)!;
    const n=i===2?item.warnings[0]-1:i+1;
    const path=join(source==="app"?work:fixtureDir,"draft"+(i+1)+".png");
    writeFileSync(path,item.pages[n]);
    return {path,code:item.codes[n],digest:createHash("sha256").update(item.pages[n].toString("base64")).digest("hex")};
  });
  const files=samples.map(s=>s.path), codes=samples.map(s=>s.code);
  const json=(p:string,v:object)=>writeFileSync(p,JSON.stringify(v));
  json(join(dir,"fixtures.json"),{files,digests:samples.map(s=>s.digest),codes,...similar?{similar:true}:{}});
  const grants=["mcp(context-attachment-manager/cam_view_image)",...(source==="app"?files.map(p=>"read_file("+p+")"):[])];
  writeFileSync(join(gemini,"GEMINI.md"),similar?
    "Answer concisely using only the provided context and the read-only CAM image tool. Never run commands, access files or use unrelated tools.\n":
    "Answer concisely using the provided context, the read-only CAM image tool and only those PNG files explicitly named by the user. Never run commands, search files or write to disk.\n");
  const common={CAM_DATA_DIR:data,CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0",CAM_LANG:lang};
  const env={...common,CODEX_HOME:codexHome(),GEMINI_HOME:gemini,CLAUDE_CONFIG_DIR:join(dir,"no-claude")};
  json(join(config,"projects",project+".json"),{id:project,name:side,projectResources:{resources:[{folderUri:pathToFileURL(work).href}]},
    permissionGrants:{permissionGrants:{allow:grants}},sidecar:{sidecarId:side}});
  json(join(config,"sidecars",side,"sidecar.json"),{description:"Check synthetic design drafts",command:process.execPath,
    args:[join(import.meta.dirname,"eval-ag-sidecar.ts"),dir,ls,project],restart_policy:"never",agent_permissions:{access_grants:grants}});
  json(join(config,"config.json"),{sidecars:{[side]:{enabled:true,projectId:project,resolvedPermissions:{accessGrants:grants},schemaVersion:1}}});
  json(join(config,"mcp_config.json"),{mcpServers:{"context-attachment-manager":{command:process.execPath,
    args:[join(root,"plugin","src","plugin-server.ts")],env:{...common,CAM_HOST:"antigravity"},tools:{cam_view_image:{eager:true}}}}});
  let port=0;
  for(let i=0;i<25;i++){const p=randomInt(19000,37000);if(await free(p)&&await free(p+1)){port=p;break;}}
  assert.ok(port);
  const route=registerRoute({platform:"antigravity",baseUrl:ANTIGRAVITY_GOOGLE_ENDPOINT},data);
  const endpoint=routeBaseUrl(port,route.id).replace("localhost","127.0.0.1");
  rememberLang(lang,"codex",languageFileOf(data));
  const options = [
    'openai_base_url="http://localhost:'+port+'/backend-api/codex"','features.respect_system_proxy=true','notify=[]',
    'web_search="disabled"','features.shell_tool=false','features.multi_agent=false','features.image_generation=false',
    ...["node_repl","blender","codegraph","drawio"].map(n=>"mcp_servers."+n+".enabled=false"),
    ...["computer-use@openai-bundled","unified-computer-use@openai-bundled","chrome@openai-bundled","browser@openai-bundled",
      "libtv@libtv","codex-app-tools@openai-bundled","codex-attachment-manager@codex-attachment-manager"].map(k=>"plugins."+k+".enabled=false"),
    "mcp_servers.codex_attachment_manager.command="+JSON.stringify(process.execPath),
    "mcp_servers.codex_attachment_manager.args="+JSON.stringify([join(root,"plugin","src","plugin-server.ts")]),
    "mcp_servers.codex_attachment_manager.env={ "+Object.entries(env).map(([k,v])=>k+" = "+JSON.stringify(v)).join(", ")+" }",
    'mcp_servers.codex_attachment_manager.default_tools_approval_mode="approve"',
  ];
  const sessions:string[]=[];
  let client:AppServer|undefined, desktop:ChildProcess|undefined, id="", count=0;
  const audit=join(dir,"audit.jsonl");
  const results:object[]=[];
  print({run:dir.split("\\").at(-1),source,target,lang,model:TEST_MODEL,effort:TEST_EFFORT,...similar?{pages:files.length}:{}});
  const preload=new URL("./eval-ag-audit.ts",import.meta.url).href;
  const engine=spawn(process.execPath,["--import",preload,import.meta.filename,"--engine","--port",String(port),"--stay",
      ...flags.includes("--http")?["--force-http"]:[]],{
    windowsHide:true,stdio:"ignore",env:{...process.env,...env,CAM_HANDOFF_AUDIT:dir}});
  const stop=()=>{
    // The App also starts sidecars under a bundled Node runtime. Stopping
    // just the Electron parent on Windows can leave those helpers running.
    if (desktop?.pid && desktop.exitCode===null && !desktop.signalCode) {
      const tool=join(process.env.SystemRoot!,"System32","taskkill.exe");
      const task=spawnSync(tool,["/PID",String(desktop.pid),"/T","/F"],{windowsHide:true,stdio:"ignore",timeout:15000});
      if (task.status!==0) desktop.kill();
    }
    engine.kill();
  };
  process.once("exit",stop);
  let all=true;
  try {
    stage="engine";
    await waitFor(async()=>(await engineHealth(port,500,undefined,data))?.pid===engine.pid,20000);
    stage="app-ready";
    const appEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>
      /^(SystemRoot|WINDIR|PATH|PATHEXT|COMSPEC|ProgramFiles.*|ProgramData|CommonProgramFiles.*|SystemDrive|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|USERNAME|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY)$/i.test(k)));
    Object.assign(appEnv,{USERPROFILE:dir,HOME:dir,APPDATA:join(dir,"roaming"),LOCALAPPDATA:join(dir,"local"),TEMP:join(dir,"temp"),
      TMP:join(dir,"temp"),GEMINI_HOME:gemini,CLOUD_CODE_URL:endpoint,NO_PROXY:"127.0.0.1,localhost,"+(process.env.NO_PROXY??"")});
    desktop=spawn(exe,["--user-data-dir="+join(dir,"electron"),"--disable-background-networking","--disable-updater","--start-minimized"],
      {cwd:work,env:appEnv,windowsHide:true,stdio:"ignore"});
    await waitFor(()=>existsSync(join(dir,"ready")),95000);
    stage="codex-ready";
    client=new AppServer(process.env.CAM_CLI_PATH || "codex.exe",options.flatMap(x=>["-c",x]),{
      ...env,NO_PROXY:undefined,no_proxy:undefined,CODEX_THREAD_ID:undefined,CODEX_SESSION_ID:undefined,
      CODEX_APP_TOOLS_PIPE_PATH:undefined,OPENAI_API_KEY:undefined},similar?devNull:join(dir,"app.log"));
    await client.initialize({experimentalApi:true});
    assert.equal((await client.request<any>("account/read",{refreshToken:false})).account?.type,"chatgpt","Requires signed-in ChatGPT.");
    const app=client;
    async function turn(provider:Provider, step:string,prompt:string,expect:RegExp|null,versions:number[],fresh=false) {
      stage=step;
      const started=Date.now();
      const state={provider,step,prompt};
      json(join(dir,"active.json"),state);
      let reply:string, calls:string[], model=TEST_MODEL;
      if (provider==="codex") {
        if (fresh || !id) {
          const {thread}=await app.request<any>("thread/start",{model:TEST_MODEL,cwd:work,approvalPolicy:"never",sandbox:"read-only",ephemeral:false,
            baseInstructions:"Answer concisely using only the provided context and the read-only CAM image tool. Do not access files or use unrelated tools."});
          id=thread.id;sessions.push(id);
          await app.request("thread/name/set",{threadId:id,name:"[CAM test] Codex and Antigravity design handoff"});
        }
        const result=await runTurn(app,id,[text(prompt),...step==="source"?files.map(path=>({type:"localImage",path})):[]],180000);
        assert.equal(result.status,"completed","Codex task failed");
        reply=result.reply;calls=result.tools;
      } else {
        const seq=++count, answer=join(dir,"answer-"+seq);
        json(join(dir,"pending"),{prompt,fresh});renameSync(join(dir,"pending"),join(dir,"ask-"+seq));
        await waitFor(()=>existsSync(answer) || (existsSync(audit) && readFileSync(audit,"utf8").includes('"blocked":true')),225000);
        assert.ok(existsSync(answer),"Test guard blocked an unexpected model request");
        const result=JSON.parse(readFileSync(answer,"utf8"));
        assert.ok(!result.error,"App did not finish this turn");
        assert.match(result.model,/^gemini-/);
        reply=result.reply; calls=result.calls;model=result.model;
      }
      const rows:Row[]=readFileSync(audit,"utf8").trim().split("\n").filter(Boolean).map(s=>JSON.parse(s));
      assert.ok(!rows.some(r=>r.blocked),"Test guard blocked an unexpected model request");
      const sent=rows.filter(row=>row.step===step && row.provider===provider);
      const expectedBrief=!["source","edit","unrelated"].includes(step);
      const actual=sent.flatMap(r=>r.versions);
      const correct=expect===null?similarAnswer(step,reply,codes,versions):expect.test(reply) && (step==="source" ? !codes.some(code=>reply.includes(code)) :
        versions.length ? codes.every((code,i)=>versions.includes(i+1)===reply.includes(code)) : true);
      // Count retransmissions separately. Every source request carrying images
      // must repeat the complete ordered set. Target checks stay exact.
      const exact=(values:number[])=>values.length===versions.length && values.every((v,i)=>v===versions[i]);
      const batches=sent.filter(r=>r.versions.length);
      const pixels=step!=="source" ? exact(actual) : similar ? batches.length>0 && batches.every(r=>exact(r.versions))
        : versions.every(v=>actual.includes(v)) && actual.every(v=>versions.includes(v));
      const brief=sent.some(r=>r.brief);
      const designs=sent.filter(r=>r.brief).map(r=>r.designs);
      const expectedDesigns=expectedBrief && versions.length ? files.length : 0;
      const fetches=provider==="app"?calls.filter(c=>c===agFetchName).length:calls.length;
      const ok=!!sent.length && correct && pixels && brief===expectedBrief && sent.every(r=>!r.status || r.status===200) &&
        (!similar || (designs.every(n=>n===expectedDesigns) && calls.length===fetches)) &&
        (step==="source" ? !similar || !fetches : fetches===(versions.length?1:0));
      const row={step,provider,model,correct,requests:sent.length,brief,fetches,versions:actual,pixels,ok,ms:Date.now()-started,
        ...similar?{expectedVersions:versions,expectedDesigns,designs,sourceReplays:step==="source"?batches.length-1:0}:{}};
      results.push(row);print(row);json(join(dir,"results.json"),results);
      if (!ok) {all=false;throw Error("Verification failed at "+step);}
      passed++;
      await sleep(900);
    }

    if(similar) {
      const p=similarPrompts;
      await turn(source,"source",p.source,null,files.map((_,i)=>i+1));
      await turn(target,"decision",p.decision,null,[]);
      await turn(target,"detail",p.detail,null,[7]);
      await turn(target,"batch",p.batch,null,[7,8]);
      await turn(target,"edit",p.edit,null,[]);
      await turn(source,"return",p.detail,null,[1],true);
      await turn(target,"unrelated",p.unrelated,null,[]);
      stage="archive";
      return;
    }
    const selection=en?"Use the third version.":choose;
    const intro=en?"These are three designs for the Aurora review page. "+selection+
      " Review all three in order, one at a time. Confirm the choice. Do not mention any numbers on the screen.":
      "这是极光工作台审核页的三个设计稿，按上传顺序。"+selection+"请依次逐张看完，简短确认采用哪一版。不要写出画面中的任何数字，包括记录行。";
    const pick=en?3:2;
    const chosen=en?/\b(?:third|3)\b/i:/二|2/;
    const choiceQuestion=en?"Which version did we approve for the review page?":question;
    const detail=en?"Continue the review page design. Read the four digits on the approved version.":"继续审核页设计，核对定稿上的四位码。";
    const scope=en?" Only inspect these images. Use no shell or search tools.":"只查看这些图片，不要运行命令或搜索其他文件。";
    await turn(source,"source",intro+(source==="app"?scope+"\n"+files.join("\n"):""),chosen,[1,2,3]);
    // The recipient cannot get the project files independently. The original
    // client keeps its own untouched media, exactly as in a normal handoff.
    if(source==="app")files.forEach((path,i)=>renameSync(path,join(fixtureDir,"saved"+i+".png")));
    await turn(target,"decision",choiceQuestion,chosen,[]);
    await turn(target,"detail",detail,new RegExp(codes[pick-1]),[pick]);
    if (!flags.includes("--short")) {
      const compare=en?"Compare version 1 and version 3 of the previous review page design. Read the four-digit code on each.":
        "继续审核页设计，对比第一版和第三版，分别核对四位码。";
      await turn(target,"batch",compare,new RegExp(codes[0]+"[\\s\\S]*"+codes[2]),[1,3]);
    }
    await turn(target,"edit",en?"Switch to version 1 instead.":"还是改用第一版，第二版不用了。",en?/first|1|understood|done|ok/i:/一|1|好|收到|明白/,[]);
    await turn(source,"return",detail,new RegExp(codes[0]),[1],true);
    await turn(target,"unrelated",en?"Reply with just OK.":"只回复 OK。",/OK/i,[]);
    assert.ok(all);
  } finally {
    try {
      writeFileSync(join(dir,"stop"),"");
      if(client){
        const failed=await archiveThreads(client,sessions);
        await client.stop();
        print({archived:sessions.length-failed.length,created:sessions.length});
        assert.equal(failed.length,0);
      }
    } finally {
      stop();process.removeListener("exit",stop);
    }
  }
}
if(import.meta.main && flags.includes("--engine")&&process.env.CAM_HANDOFF_AUDIT){
  const {codexAudit}=await import("./eval-ag-audit.ts");
  const {runProxy}=await import("../../plugin/src/proxy.ts");
  await runProxy(undefined,codexAudit);
}else if(import.meta.main && similar && flags.includes("--online")){
  try {
    await run();
    print({passed,total:7,ok:true});
  } catch {
    // RPC errors can embed native client messages. Keep the report numeric.
    print({stage,passed,total:7,ok:false});
    process.exitCode=1;
  }
}else if(import.meta.main) await run();
