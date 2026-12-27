// CAM_TEST_PROJECT_PANEL=1 runs both packaged attachment panels offline.
// Host responses and the conversation are synthetic. No owner window opens.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { panelHtml, webPanelPage } from "../../plugin/src/panel/page.ts";
import { openBrowser } from "./project-browser.ts";
import { png } from "./testkit.ts";

test("the Claude project launcher sends only the current session and open action, returning a status", async () => {
  const script = readFileSync(new URL("../../plugin/src/panel/panel-web.js", import.meta.url), "utf8");
  const messages: any[] = [], calls: any[] = [];
  const window: any = { addEventListener() {}, dispatchEvent: (event: MessageEvent) => messages.push(event.data) };
  const fetch = async (path: string, init: RequestInit) => {
    calls.push([path, init]);
    return Response.json({status:"opened", name:"private", url:"private"});
  };
  new Function("window", "location", "fetch", script)(window, {search:"?session=example"}, fetch);
  const invoke = async (action: string) => {
    window.camHost.post({id:42,method:"tools/call",params:{name:"cam_panel_project",arguments:{action,lang:"zh",session:"other"}}});
    await new Promise(resolve => setImmediate(resolve));
    return messages.at(-1).result;
  };
  assert.equal((await invoke("status")).isError, true);
  assert.deepEqual(await invoke("open"), {content:[],_meta:{project:{status:"opened"}}});
  assert.deepEqual(calls,[["/__cam/claude/project?session=example", {
    method:"POST",headers:{"x-cam-panel":"1","content-type":"application/json"},body:'{"action":"open"}',
  }]]);
});

test("project access is explicit, does not follow a switched task, and recovers from cancellation", {
  skip: process.env.CAM_TEST_PROJECT_PANEL !== "1", timeout: 60000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "cam-project-entry-"));
  t.after(() => rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150}));
  await using browser = await openBrowser(join(dir,"profile"), "project-entry-");
  const {send,evaluate,until,shot,viewport} = browser;
  const pictures = [0,1,2].map(i => png(160,120,(x,y) => {
    if (y > 81 + Math.sin(x/25+i)*8) return [20,64,83];
    if (y > 58 + Math.sin(x/34+i)*16) return [65,110,130];
    if ((x-i*40-40)**2 + (y-36)**2 < 185) return [255,238,196];
    return [255-45*i,151+i*20,108+60*i];
  })).map(b => "data:image/png;base64," + b.toString("base64"));
  await send("Network.emulateNetworkConditions", {offline:true,latency:0,uploadThroughput:0,downloadThroughput:0});
  await send("Page.addScriptToEvaluateOnNewDocument", {source:`
    const pictures = ${JSON.stringify(pictures)};
    const state = { title:"雨夜剪辑", auto:true, threadId:"first", started:true, lang:"zh",
      images:pictures.map((url,i) => ({id:"IMG-00"+(i+1),source:"upload",kind:"upload",turn:1,
        checked:true,replaceable:true,bytes:20000,base64Chars:26666,inNextRequest:true,sameAs:[]})) };
    const image = id => pictures[parseInt(id.slice(-1))-1];
    const tell = data => dispatchEvent(new MessageEvent("message",{data}));
    const notify = () => tell({method:"ui/notifications/tool-result",params:{structuredContent:state}});
    const theme = (locale,theme) => tell({method:"ui/notifications/host-context-changed",params:{locale,theme}});
    let statusReply = {status:"active",name:"晨光",versions:12,decisions:2};
    let calls=[], deferred=[], launches=0;
    if (location.search) {
      window.fetch = async (path, init) => {
        if (path.includes("/panel?")) return Response.json(state);
        if (path.includes("/image?")) return Response.json({dataUrl:image(new URLSearchParams(path.split("?")[1]).get("id"))});
        if (!path.includes("/project?")) throw Error("Unexpected route");
        calls.push(JSON.parse(init.body));
        if (++launches === 1) return Response.json({error:"private"}, {status:403});
        return Response.json({status:"opened"});
      };
    } else {
      state.videoPanel=true; state.setup={usesEngine:true};
      window.postMessage = ({id,method,params}) => {
        const reply = result => tell({id,result});
        if (method==="ui/initialize") return reply({hostContext:{locale:"zh-CN",theme:"light"}});
        if (method!=="tools/call") return;
        if (params.name==="cam_panel") return reply({structuredContent:state});
        if (params.name==="cam_image") return reply({_meta:{dataUrl:image(params.arguments.id)}});
        if (params.name!=="cam_panel_project") throw Error("Unexpected tool");
        calls.push(params.arguments);
        const project = project => reply({_meta:{project}});
        if (params.arguments.action==="open" || !statusReply) return deferred.push(project);
        project(statusReply);
      };
    }
  `});
  async function load(page:string, name:string, search="") {
    const path = join(dir,name + ".html");
    writeFileSync(path,page);
    await send("Page.navigate",{url:pathToFileURL(path).href+search});
    await until("document.readyState==='complete' && !!document.getElementById('projectOpen') && location.pathname.endsWith('" + name + ".html')");
    await evaluate("notify()");
    await until("!projectOpen.hidden && document.querySelectorAll('.tile img').length===3");
  }
  const click = async (id:string) => {
    const point = await evaluate(`(() => { const el = document.getElementById("${id}");
      const r = el.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
      if (!el.contains(document.elementFromPoint(x,y))) throw Error("Blocked control: " + el.id);
      return {x,y}; })()`);
    for (const type of ["mousePressed","mouseReleased"]) await send("Input.dispatchMouseEvent",{type,...point,button:"left",clickCount:1});
  };
  await viewport(560,650);
  await load(panelHtml(),"codex");
  await click("refresh");
  await shot("header");
  assert.deepEqual(await evaluate("calls"),[]);
  await click("projectOpen");
  await until("projectStatus.innerText.includes('12') && projectName.innerText==='晨光'");
  assert.deepEqual(await evaluate("calls"),[{action:"status",lang:"zh"}]);
  await shot("active");
  assert.equal(await evaluate("getComputedStyle(projectCard,'::backdrop').backgroundColor"),"rgba(0, 0, 0, 0)");
  for (const lang of ["ja","en","zh"]) {
    await evaluate("theme('" + lang + "','light')");
    for (const width of [320,351,400,401,466,551]) {
      await viewport(width,560);
      assert.equal(await evaluate("document.body.scrollWidth<=innerWidth && projectCard.scrollWidth<=projectCard.clientWidth && document.querySelector('h1').clientWidth>=40"),true,lang+" "+width);
    }
  }
  await viewport(560,650);
  await click("projectManage");
  await until("projectManage.disabled && deferred.length===1");
  await evaluate("projectManage.click(); projectClose.click(); projectOpen.click(); projectManage.click()");
  assert.deepEqual(await evaluate("calls.slice(1)"),[{action:"open",lang:"zh"}]);
  await evaluate("deferred.shift()({status:'opened'})");
  await until("projectStatus.innerText.includes('系统浏览器')");
  await click("projectClose");
  await viewport(320,560);
  await evaluate("theme('ja-JP','dark'); statusReply={status:'pending'}");
  await click("projectOpen");
  await until("projectStatus.innerText.includes('承認待ち')");
  await shot("pending");
  await evaluate("theme('en-US','light'); statusReply={status:'denied',name:'private'}; projectReload.click()");
  await until("!projectFallback.hidden && projectManage.hidden && !projectCard.innerText.includes('private')");
  await shot("denied");
  await evaluate("statusReply=null; projectReload.click(); state.switchedFrom='another'; notify()");
  assert.equal(await evaluate("projectOpen.hidden && !projectCard.matches(':popover-open')"),true);
  await evaluate("delete state.switchedFrom; state.started=false; notify()");
  assert.equal(await evaluate("projectOpen.hidden"),true);
  await evaluate("state.threadId='next'; state.started=true; notify(); statusReply={status:'available'}");
  await click("projectOpen");
  await evaluate("deferred.shift()({status:'active',name:'private',versions:9,decisions:3})");
  assert.match(await evaluate("projectStatus.innerText"),/doesn’t have/);
  assert.equal(await evaluate("projectName.innerText"),"");
  await evaluate("projectManage.focus()");
  await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
  await until("!projectCard.matches(':popover-open')");
  assert.equal(await evaluate("document.activeElement === projectOpen"),true);
  await viewport(390,640);
  await load(webPanelPage(),"claude","?session=example");
  await click("projectOpen");
  await until("projectStatus.innerText.includes('确认项目目录')");
  assert.match(await evaluate("projectHint.innerText"),/重启.*cam_project_list.*指纹/);
  assert.deepEqual(await evaluate("calls"),[]);
  await shot("claude");
  await click("projectManage");
  await until("!projectFallback.hidden && !projectManage.disabled");
  assert.equal(await evaluate("projectCard.innerText.includes('private')"),false);
  await shot("retry");
  await click("projectManage");
  await until("projectStatus.innerText.includes('系统浏览器') && projectFallback.hidden");
  assert.deepEqual(await evaluate("calls"),[{action:"open"},{action:"open"}]);
  assert.deepEqual(browser.errors,[]);
});
