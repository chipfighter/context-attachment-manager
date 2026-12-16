// Live subscription test. The Claude side is entirely synthetic and offline.
// No real history or credentials are copied. Only image hashes and counts are recorded.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { rememberLang } from "../../plugin/src/adapters/codex/language.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { languageFileOf } from "../../plugin/src/core/language.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { Handoff } from "../../plugin/src/handoff.ts";
import { nativeSession } from "../../plugin/src/handoff-native.ts";
import { callClaudeTool } from "../../plugin/src/mcp-claude.ts";
import { applyHandoff } from "../../plugin/src/adapters/protocols/handoff.ts";
import { runProxy } from "../../plugin/src/proxy.ts";
import { AppServer } from "./appserver.ts";
import { screenshotSequences } from "./screenshot-fixtures.ts";
import { archiveThreads, runTurn, text, TEST_MODEL, TEST_EFFORT } from "./testkit.ts";
import { workspace, choose, question, tool } from "./visual-fixtures.ts";

const root = resolve(import.meta.dirname, "../..");
const hash = (text:string) => createHash("sha256").update(text).digest("hex");
const flags = process.argv.slice(2);
const free = (port:number) => new Promise<boolean>(ok => {
  const s = createServer();
  s.once("error",()=>ok(false));
  s.listen(port,"127.0.0.1",()=>s.close(()=>ok(true)));
});

async function probe() {
  assert.ok(flags.includes("--online"), "Use --online only for the opt-in Codex subscription test.");
  const en = flags.includes("--en"), ws = flags.includes("--ws");
  const folder = join(root,"local","handoff-eval");
  mkdirSync(folder,{recursive:true});
  const dir = mkdtempSync(join(folder,"run-"));
  const cleanup:(()=>void)[] = [];
  const w = workspace({after:fn=>{ cleanup.push(fn); }});
  w.homes.codex = codexHome();
  const work = w.project;
  const data = w.root;
  const events = join(dir,"audit.jsonl");
  const lang = en?"en":"zh";
  rememberLang(lang,"codex",languageFileOf(data));
  let port = 0;
  for(let i=0;i<25;i++) {
    const p = randomInt(19000,37000);
    if(await free(p)&&await free(p+1)){port=p;break;}
  }
  assert.ok(port);
  const env = {CODEX_HOME:codexHome(),CAM_DATA_DIR:data,CLAUDE_CONFIG_DIR:w.homes.claude,CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0",CAM_LANG:lang};
  const started = Date.now();
  const engine = spawn(process.execPath,[import.meta.filename,"--audit","--port",String(port),"--stay",...ws?[]:["--force-http"]],{
    windowsHide:true,stdio:"ignore",env:{...process.env,...env,CAM_TEST_AUDIT:events}});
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
  const sessions:string[] = [];
  let app:AppServer|undefined;
  try {
    for(let i=0;i<40&&!(await engineHealth(port,500,undefined,data));i++) await sleep(200);
    assert.equal((await engineHealth(port,1200,undefined,data))?.pid,engine.pid);
    app = new AppServer(process.env.CAM_CLI_PATH || (process.platform==="win32"?"codex.exe":"codex"),options.flatMap(x=>["-c",x]),
      {...env,NO_PROXY:undefined,no_proxy:undefined,CODEX_THREAD_ID:undefined,CODEX_SESSION_ID:undefined,CODEX_APP_TOOLS_PIPE_PATH:undefined,
       OPENAI_API_KEY:undefined},join(dir,"app.log"));
    await app.initialize({experimentalApi:true});
    const auth = await app.request<any>("account/read",{refreshToken:false});
    assert.equal(auth.account?.type,"chatgpt","Requires a signed-in ChatGPT subscription");
    const {thread} = await app.request<any>("thread/start",{model:TEST_MODEL,cwd:work,approvalPolicy:"never",sandbox:"read-only",ephemeral:false,
      baseInstructions:"Answer the user's question concisely, using only the provided context and the read-only CAM image tool. Never access files or use other tools."});
    sessions.push(thread.id);
    await app.request("thread/name/set",{threadId:thread.id,name:"[CAM test] automatic design continuity"});
    const source = w.client("claude");
    const cases = [...screenshotSequences(randomInt(60000))];
    const samples = ["blue","persistent","warning"].map((kind,i)=>{
      const item = cases.find(c=>c.kind===kind)!;
      const n = i===2 ? item.warnings[0]-1 : i+1;
      return {image:item.pages[n].toString("base64"),code:item.codes[n]};
    });
    const picked = en ? 2 : 1;
    const foreground = en ? "Use the third version." : choose;
    if (flags.includes("--source")) {
      const prompt = en ? "These are three designs for the Aurora review page. Use the third version. Confirm the choice without mentioning any numbers on the screen." :
        "这是极光工作台审核页的三个设计稿，按上传顺序。"+choose+"请简短确认采用哪一版。不要写出画面中的任何数字，包括记录行。";
      const files = samples.map(({image},n)=>{
        const path=join(dir,"sample-"+n+".png");
        writeFileSync(path,Buffer.from(image,"base64"));
        return {type:"localImage",path};
      });
      const t=await runTurn(app,thread.id,[text(prompt),...files],180000);
      const view=nativeSession("codex",thread.id,w.homes.codex);
      const receive=new Handoff(data,w.homes);
      source.ask(en?"Continue the review page design. Read the four digits on the approved version.":"继续审核页设计，核对定稿上的四位码。");
      receive.event({event:"prompt",session:source.session,promptId:source.turn});
      const offer=await receive.prepare(source.peer,source.json);
      const refs=offer?.brief.match(/REF-[a-f0-9]{24}/g)??[];
      console.log(JSON.stringify({model:TEST_MODEL,lang,ws,sourceStatus:t.status,cam:view?.turns.at(-1)?.cam,
        uploads:view?.turns[0].uploads.length,notes:view?.turns[0].uploads.filter(x=>x.note).length,
        linked:!!offer,refs:refs.length,ms:t.ms}));
      assert.ok(offer && refs.length===3,"No automatic handoff from the physical source");
      assert.ok(offer.brief.includes(en?"Use the third version":"第二张最合适"));
      assert.ok(!offer.brief.includes(samples[picked].code));
      const ids=[refs[picked]], id="toolu_probe";
      const result=callClaudeTool("cam_view_image",{ids,sessionId:source.session},{home:w.homes.claude,dataRoot:data},
        {CLAUDE_CODE_SESSION_ID:source.session},{"claudecode/toolUseId":id});
      source.add({role:"assistant",content:[{type:"tool_use",id,name:tool,input:{ids}}],stop_reason:"tool_use"});
      source.add({role:"user",content:[{type:"tool_result",tool_use_id:id,content:result.content}]});
      const replay=await receive.prepare(source.peer,source.json);
      const wire=replay && applyHandoff("claude",source.json.messages,replay);
      assert.equal(wire?.images,1);
      assert.ok(wire!.list.at(-1)!.content[0].content[1].source.data===samples[picked].image);
      console.log(JSON.stringify({consumer:"offline Claude fixture",images:1,pixels:true}));
      return;
    }
    const topic = en?"screen: Aurora - Review page | ":"界面:极光工作台·审核页｜";
    const labels = en?["Blue bar","Red heart","Red warning"]:["蓝色顶栏","红色爱心","红色警告"];
    const notes = labels.map((label,i)=>"[//]: # (cam IMG-00"+(i+1)+" "+topic+label+")").join("\n");
    const producer = new Handoff(data,w.homes);
    source.ask(foreground,samples.map(x=>x.image));
    producer.event({event:"prompt",session:source.session,promptId:source.turn});
    await producer.prepare(source.peer,source.json);
    source.finish(notes);
    producer.event({event:"end",session:source.session,promptId:source.turn});
    assert.ok(readdirSync(join(data,"state","handoff")).some(f=>f.endsWith(".json")),"source not registered");
    const before = () => {
      try {return readFileSync(events,"utf8").trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));} catch{return [];}
    };
    console.log(JSON.stringify({lang,ws,model:TEST_MODEL,effort:TEST_EFFORT,setupMs:Date.now()-started}));
    const tasks = [
      ...(flags.includes("--pair") ? [
        {name:"pair",prompt:en?"Compare version 1 and version 3 of the previous review page design. Read the four-digit code on each.":
          "继续审核页设计，对比第一版和第三版，分别核对四位码。",pattern:new RegExp(samples[0].code+"[\\s\\S]*"+samples[2].code)},
      ] : [
        {name:"decision",prompt:en?"Which version did we approve for the review page?":question,pattern:en?/third|3/i:/二|2/},
        {name:"detail",prompt:en?"Continue the review page design. Read the four digits on the approved version.":"继续审核页设计，核对定稿上的四位码。",pattern:new RegExp(samples[picked].code)},
      ]),
      {name:"unrelated",prompt:en?"Reply with just OK.":"只回复 OK。",pattern:/OK/i},
    ];
    const results:boolean[] = [];
    for (const task of tasks) {
      if (flags.includes("--edit") && task.name==="unrelated") {
        const change = en ? "Switch to version 1 instead." : "还是改用第一版，第二版不用了。";
        const edit = await runTurn(app,thread.id,[text(change)],180000);
        assert.equal(edit.status,"completed");
        const back = new Handoff(data,w.homes);
        source.ask(en?"Which version did we approve for the review page?":question);
        back.event({event:"prompt",session:source.session,promptId:source.turn});
        const updated = await back.prepare(source.peer,source.json);
        const revised = !!updated && updated.brief.includes(en?"Switch to version 1":"改用第一版") && !updated.brief.includes("REF-");
        console.log(JSON.stringify({test:"return to origin",revisionObserved:revised,ms:edit.ms}));
        results.push(revised);
      }
      const at = before().length;
      const t = await runTurn(app,thread.id,[text(task.prompt)],180000);
      const sent = before().slice(at);
      const photos = sent.flatMap(s=>s.images);
      const view = nativeSession("codex",thread.id,w.homes.codex);
      const correct = t.status==="completed" && task.pattern.test(t.reply);
      const expected = task.name==="detail" ? [hash(samples[picked].image)] : task.name==="pair"
        ? [hash(samples[0].image),hash(samples[2].image)] : [];
      const usage=app.notifications.filter(n=>n.method==="thread/tokenUsage/updated" && n.params.turnId===t.turnId)
        .map(n=>n.params.tokenUsage.last);
      const columns = {
        test:task.name,status:t.status,correct,requests:sent.length,tools:t.tools.length,
        images:photos.length,pixels:JSON.stringify(photos)===JSON.stringify(expected),
        brief:sent.filter(s=>s.brief).length,receipt:sent.some(s=>s.receipt),delta:sent.filter(s=>s.delta).length,
        bytes:sent.reduce((a,b)=>a+b.bytes,0),ms:t.ms,
        uncached:usage.reduce((n,u)=>n+u.inputTokens-u.cachedInputTokens,0),
        cached:usage.reduce((n,u)=>n+u.cachedInputTokens,0),
        nativeOwner:!!view?.owner,cam:view?.turns.at(-1)?.cam,nativeTurns:view?.turns.length,localImages:view?.turns.flatMap(c=>c.uploads).length,
      };
      console.log(JSON.stringify(columns));
      results.push(correct && columns.pixels && (task.name==="unrelated"?columns.brief===0:columns.brief>0) && columns.localImages===0);
      if(!results.at(-1)) break;
    }
    assert.ok(results.every(Boolean),"Check aggregate counters above");
  } finally {
    try {
      if(app){
        const failed=await archiveThreads(app,sessions);
        await app.stop();
        console.log(JSON.stringify({archived:sessions.length-failed.length}));
        assert.equal(failed.length,0);
      }
    } finally {
      engine.kill();
      for(const done of cleanup) done();
    }
  }
}

if (flags.includes("--audit") && process.env.CAM_TEST_AUDIT) {
  const audit = process.env.CAM_TEST_AUDIT;
  await runProxy(undefined, raw => {
    const req=JSON.parse(raw);
    if (!Array.isArray(req.input) || req.generate===false) return;
    appendFileSync(audit,JSON.stringify({bytes:Buffer.byteLength(raw),delta:!!req.previous_response_id,
      brief:raw.includes("CAM 同项目")||raw.includes("CAM design history"),receipt:raw.includes("[CAM_REF_V1 "),
      images:findImages(req.input).map(i=>i.contentId)})+"\n");
  });
} else await probe();
