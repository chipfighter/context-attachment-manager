// The shipped owner panel, a temporary catalog and two synthetic identities.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import type { ShareReview } from "../../plugin/src/core/review/types.ts";
import { startProjectPanel } from "../../plugin/src/project-panel.ts";
import { openBrowser } from "./project-browser.ts";
import { png } from "./testkit.ts";

function banner(warm: boolean) {
  return png(warm ? 720 : 800,320,(x,y) => {
    if (y > 235 + Math.sin(x/62)*28) return [19,59,67];
    if (y > 191 + Math.sin(x/80+1)*41) return [53,115,117];
    if (y > 150 + Math.sin(x/70+3)*34) return [101,151,156];
    if ((x-465)**2+(y-100)**2 < 44**2) return [255,246,194];
    return warm ? [245,150+Math.floor(y/4),114+Math.floor(y/4)] : [92,173,235];
  });
}

test("owner opts in per identity, inspects the exact chat selection and withdraws it", {
  skip:process.env.CAM_TEST_PROJECT_PANEL !== "1",timeout:60000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(),"cam-review-panel-"));
  const project = join(dir,"山间民宿 · 春季预订");
  mkdirSync(project);
  const store = new ProjectStore(join(dir,"data"),project,true);
  const server = await startProjectPanel(store);
  t.after(async () => {
    await server.close();
    store.close();
    await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  });
  const writer = {project,host:"codex" as const,actor:"sample",session:"a",turn:"one"};
  const reader = {...writer,host:"claude" as const,session:"b"};
  for (const who of [writer, reader]) assert.throws(()=>store.list(who),{code:"access"});
  const selected = await store.upload("春日晨光.png",Readable.from([banner(true)]));
  await store.upload(selected.title,Readable.from([banner(false)]),{asset:selected.asset});
  store.manage({op:"share",id:selected.id,sharing:{hosts:["codex","claude"]}});
  const key = store.state().peers.find(p=>p.host==="claude")!.key;
  store.manage({op:"access",key,access:{list:["image"],read:["image"],publish:[],decide:false,expires:Date.now()+86400000}});

  await using browser = await openBrowser(join(dir,"profile"),"review-panel-");
  const {send,evaluate,until,shot,viewport} = browser;
  const submit = async () => {
    await evaluate("footer.lastElementChild.click()");
    await until("!document.querySelector('dialog').open && !reload.disabled");
  };
  await viewport(1280,1024);
  await send("Emulation.setEmulatedMedia",{features:[{name:"prefers-color-scheme",value:"light"}]});
  await send("Page.navigate",{url:server.url});
  await until("document.querySelector('#pages button')");
  await evaluate("if(document.documentElement.lang==='en') language.click();pages.children[2].click()");
  const editWriter = "document.querySelector('.peer button').click()";
  const editReader = "document.querySelectorAll('.peer')[1].querySelector('button').click()";
  const review = "document.getElementById('review-access')";
  const read = "fields.querySelectorAll('td input')[1]";
  const publish = "fields.querySelectorAll('td input')[2]";
  const decide = "fields.querySelector(':scope>label input[type=checkbox]')";
  await evaluate(editWriter);
  assert.ok(await evaluate(review + ".disabled && !" + review + ".checked"));
  await evaluate(read + ".click();" + decide + ".click()");
  assert.equal(await evaluate(review + ".checked"),false);
  await evaluate(review + ".click();" + read + ".click();" + read + ".click()");
  assert.equal(await evaluate(review + ".checked"),false);
  await evaluate(review + ".click();" + publish + ".click()");
  assert.match(await evaluate("fields.innerText"),/旧版插件.*[\s\S]*原图/);
  await shot("grant");
  await submit();
  const grant = store.state().peers.find(p=>p.host==="codex")!.access!;
  assert.ok(grant.review && grant.decide && grant.publish.includes("image"));
  const request: ShareReview = {key:randomUUID(),base:0,subject:"首页主图",version:3,id:selected.id,items:[
    {number:1,text:"保留暖色的天空",status:"done"},
    {number:2,text:"把预订按钮往上移一点",status:"open"},
    {number:3,text:"再看看手机上山峰会不会被裁掉",status:"verify"},
    {number:4,text:"加上房价标签",status:"dropped"},
  ]};
  const record = await store.saveReview(writer,request);
  assert.ok(record);
  assert.equal(store.list(reader).reviews,undefined);
  await evaluate(editReader);
  assert.equal(await evaluate(review + ".checked"),false);
  await evaluate(review + ".click()");
  assert.match(await evaluate("fields.innerText"),/仅接收/);
  await submit();
  assert.equal(store.reviews(reader)[0].id,selected.id);
  const recipient = store.state().peers.find(p=>p.key===key)!.access!;
  assert.ok(recipient.review && !recipient.decide && !recipient.publish.length);

  await evaluate("pages.children[1].click()");
  assert.match(await evaluate("decisions.innerText"),/第 3 稿[\s\S]*1 项待处理[\s\S]*1 项待核对/);
  assert.deepEqual(await evaluate("[...decisions.querySelectorAll('.feedback b')].map(b=>b.textContent)"),["#2","#3","#1","#4"]);
  await evaluate("decisions.querySelector('summary').click()");
  assert.match(await evaluate("decisions.innerText"),/已完成[\s\S]*暖色[\s\S]*已取消[\s\S]*房价/);
  await shot("progress");
  await evaluate("decisions.querySelector('button').click()");
  await until("document.querySelector('.frame img')?.naturalWidth===720");
  assert.equal(await evaluate("first.value"),selected.id);
  await shot("draft");
  await evaluate("search.value='山峰';search.dispatchEvent(new Event('input'))");
  assert.equal(await evaluate("first.value"),selected.id);
  await evaluate("detail.querySelector('.views + .row button').click()");
  assert.ok(await evaluate("document.activeElement.matches('.review')"));
  await viewport(390,844);
  await evaluate("theme.click();language.click();decisions.querySelector('summary').click()");
  assert.match(await evaluate("decisions.innerText"),/Chat draft 3[\s\S]*To verify[\s\S]*Canceled/);
  await shot("mobile");
  await evaluate("decisions.querySelector('.danger').click()");
  const updated = await store.saveReview(writer,{...request,base:record.revision,items:request.items.slice(0,3)});
  await evaluate("footer.lastElementChild.click()");
  await until("problem.textContent.includes('Refresh')");
  assert.deepEqual(store.reviews(reader),[updated]);
  await evaluate("footer.firstElementChild.click();reload.click()");
  await until("!reload.disabled");
  await evaluate("decisions.querySelector('.danger').click()");
  await submit();
  assert.deepEqual(store.reviews(reader),[]);
  assert.equal(store.list(reader).versions[0].id,selected.id);

  // A chat-only original is private once withdrawn. It cannot be re-shared.
  const auto = await store.saveReview(writer,{...request,key:randomUUID(),id:undefined},banner(true));
  assert.ok(auto && store.list(reader).versions.some(v=>v.id===auto.id));
  await evaluate("reload.click()");
  await until("!reload.disabled && decisions.querySelector('.review')");
  await evaluate("decisions.querySelector('button').click()");
  assert.equal(await evaluate("first.value"),auto.id);
  assert.doesNotMatch(await evaluate("detail.innerText"),/Choose version|Add version/);
  await evaluate("pages.children[1].click();decisions.querySelector('.danger').click()");
  await submit();
  assert.ok(!store.list(reader).versions.some(v=>v.id===auto.id));
  await evaluate("pages.children[0].click()");
  assert.match(await evaluate("detail.innerText"),/Only the owner/);
  assert.doesNotMatch(await evaluate("detail.innerText"),/Edit sharing/);
  await viewport(320,700);
  await evaluate("pages.children[2].click();" + editReader + ";" + review + ".scrollIntoView({block:'start'})");
  await shot("access-small");
  await evaluate(review + ".click()");
  await submit();
  assert.throws(()=>store.reviews(reader),{code:"access"});
  assert.equal(store.list(reader).versions[0].id,selected.id);
  const latest = await store.saveReview(writer,{...request,key:randomUUID(),id:undefined},banner(true));
  assert.ok(latest);
  await evaluate("reload.click()");
  await until("!reload.disabled && pages.innerText.includes('Progress')");
  await evaluate(editWriter + ";" + review + ".click()");
  assert.match(await evaluate("fields.innerText"),/withdraws selections/);
  await submit();
  assert.equal(store.state().reviews,undefined);
  assert.deepEqual(store.state().versions.find(v=>v.id===latest.id)?.sharing.hosts,[]);
  assert.equal(store.list(writer).versions[0].id,selected.id);
  assert.deepEqual(browser.errors,[]);
});
