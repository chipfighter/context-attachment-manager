// Real host-shaped turns in disposable directories, with no feature lines,
// owner panel, privileged fixture hooks, project grants or model account.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Handoff } from "../../plugin/src/handoff.ts";
import type { Offer } from "../../plugin/src/adapters/protocols/handoff.ts";
import { makeReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { lifetime, setHandoff } from "../../plugin/src/core/handoff/store.ts";
import { type Display } from "../../plugin/src/core/review/brief.ts";
import { images, notes, workspace, type Client } from "./visual-fixtures.ts";
import { safeFeedback } from "../../plugin/src/core/review/feedback.ts";

const pick="审核页就定第二版。标题放大一点，按钮改成绿色，列表行距加宽。";
const recap="审核页最后定的是哪版？还剩哪些修改没做？";
async function submit(app:Handoff,c:Client,prompt:string,files:string[]=[],deliver=true) {
  c.ask(prompt,files);
  if(c.host==="claude") app.event({event:"prompt",session:c.session,promptId:c.turn});
  const offer=await app.prepare(c.peer,c.json);
  if (deliver) offer?.delivered?.();
  return offer;
}
function parse(offer:Offer|null) {
  assert(offer && offer.valid?.());
  return JSON.parse(offer.brief.split("\n").at(-1)!) as Display;
}

for(const host of ["codex","claude"] as const) {
  test(host+" replays the user's selection and item-level confirmation after restart",async t=>{
    const w=workspace(t), source=w.client(host);
    const a=new Handoff(w.root,w.homes);
    assert.equal(await submit(a,source,"这是审核页的三版设计稿。",images),null);
    source.finish("Which image should we use?");
    await submit(a,source,pick);
    source.finish("我已经改好了标题。");
    const b=new Handoff(w.root,w.homes), reader=w.client(host);
    const first=await submit(b,reader,recap);
    const summary=parse(first);
    assert.equal(summary.selected,2);
    assert.deepEqual(summary.feedback.map(item=>[item.version,item.status]),[[2,"verify"],[2,"open"],[2,"open"]]);
    assert.deepEqual(summary.images.map(i=>i.version),[2]);
    assert(!first!.brief.includes(images[1]));
    reader.finish();
    await submit(b,reader,"标题我确认改好了。");
    reader.finish();
    const last=w.client(host);
    const out=parse(await submit(new Handoff(w.root,w.homes),last,recap));
    assert.deepEqual(out.feedback.map(i=>i.status),["done","open","open"]);
    assert.equal(out.selected,2);
    const dir=join(w.root,"state","handoff");
    const files=readdirSync(dir).filter(n=>n.endsWith(".review.json"));
    assert.equal(files.length,1);
    const raw=readFileSync(join(dir,files[0]),"utf8");
    for (const word of ["标题","审核页","Which image",w.account[host],w.project,"REF-",images[1]]) assert(!raw.includes(word));
    assert.equal(await submit(b,w.client(host==="codex"?"claude":"codex"),recap),null);
  });
}

test("the same call is replayable but a fourth identical new read is suppressed in this turn",async t=>{
  const w=workspace(t), a=new Handoff(w.root,w.homes), source=w.client("codex");
  await submit(a,source,pick,images);
  source.finish();
  const reader=w.client("codex");
  const info=parse(await submit(a,reader,recap)),ids=info.images.map(i=>i.ref);
  assert.equal(ids.length,1);
  for (let i=1;i<=4;i++) {
    const item="ctc_"+i,call="call_"+i;
    reader.add({type:"custom_tool_call",name:"exec",id:item,call_id:call,input:"cam_view_image"});
    const marker=makeReceipt(w.root,reader.host,reader.session,reader.turn,ids,item)!;
    const offer=await a.prepare(reader.peer,reader.json);
    assert.ok(offer);
    for (let retry=0;retry<2;retry++)
      assert.deepEqual(offer.take(marker,call,ids)?.map(r=>r.data),i===4?undefined:[images[1]]);
  }
  reader.finish();
  assert.notDeepEqual(parse(await submit(a,reader,recap)).images,info.images);
});

test("switching drafts keeps the old feedback but offers its original only on request",async t=>{
  const w=workspace(t),a=new Handoff(w.root,w.homes),c=w.client("codex");
  await submit(a,c,pick,images);
  c.finish();
  await submit(a,c,"审核页改用第一版。");
  c.finish();
  const original=parse(await submit(a,w.client("codex"),"审核页现在定的是哪版？帮我核对定稿上的四位数字。"));
  assert.equal(original.selected,1);
  assert.deepEqual(original.images.map(i=>i.version),[1]);
  assert.deepEqual(original.feedback.map(i=>i.version),[2,2,2]);
  const compare=parse(await submit(a,w.client("codex"),"上次的审核页对比一下第一版和第二版截图。"));
  assert.deepEqual(compare.images.map(i=>i.version),[1,2]);
});

test("a named correction can start a fresh conversation without a status question",async t=>{
  const w=workspace(t),a=new Handoff(w.root,w.homes),c=w.client("codex");
  await submit(a,c,"Use the first one for the workshop invite.",images);
  c.finish();
  const next=w.client("codex");
  await submit(a,next,"Remember those three workshop invitations? Let's switch to the second one. Center the headline.");
  next.finish();
  const result=parse(await submit(a,w.client("codex"),"Which version did we settle on?"));
  assert.equal(result.selected,2);
  assert.equal(result.feedback[0].version,2);
});

test("misdirected progress questions and undelivered summaries cannot steer an existing draft",async t=>{
  for(const ask of ["还有哪些问题没处理？","Which version of Node should we use?",recap]) {
    const w=workspace(t), a=new Handoff(w.root,w.homes), source=w.client("codex");
    await submit(a,source,pick,images);
    source.finish();
    const reader=w.client("codex");
    const offer=await submit(a,reader,ask,[],false);
    assert.equal(!!offer,ask===recap,ask);
    reader.finish();
    await submit(a,reader,"第一条改好了。");
    reader.finish();
    const shown=parse(await submit(a,w.client("codex"),recap));
    assert.equal(shown.feedback[0].status,"open",ask);
  }
});

test("a local report must uniquely identify two different existing requests",async t=>{
  for (const [prompt,expected] of [
    ["标题已经放大了，阴影还在。","done"],["第一条改好了，第二条还在。","open"],
    ["标题已经放大了。","open"],["标题已经放大了，边框还在。","open"]
  ]) {
    const w=workspace(t), a=new Handoff(w.root,w.homes),source=w.client("codex");
    await submit(a,source,"Use the first image. Enlarge the title. Remove the shadow.",images);
    source.finish();
    const b=w.client("codex");
    assert.equal(await submit(a,b,prompt),null);
    b.finish();
    const shown=parse(await submit(a,w.client("codex"),"Which version did we settle on? What is left?"));
    assert.deepEqual(shown.feedback.map(i=>i.status),[expected,"open"],prompt);
  }
});

test("stale grants do not survive edited, unobserved or disabled originals",async t=>{
  for (const condition of ["modified","unobserved","disabled","expired","account","private"]) {
    const w=workspace(t), c=w.client("codex");
    let time=Date.now();
    const a=new Handoff(w.root,w.homes,()=>time);
    await submit(a,c,pick,images);
    c.finish();
    const q=w.client("codex"),offer=await submit(a,q,recap);
    assert.equal(parse(offer).selected,2);
    if (condition==="modified") writeFileSync(c.file,readFileSync(c.file,"utf8").replaceAll("第二版","第一版"));
    if (condition==="unobserved") {c.ask("撤销选择。");c.finish();}
    if (condition==="disabled") {setHandoff(w.root,false,w.project);setHandoff(w.root,true,w.project);}
    if (condition==="expired") time+=lifetime+1;
    if (condition==="account") w.account.codex=randomUUID();
    if (condition==="private") {await submit(a,c,"不要跨会话共享。");c.finish();}
    if (condition!=="account") assert.equal(offer?.valid?.(),false,condition);
    assert.equal(await submit(a,w.client("codex"),recap),null,condition);
  }
});

test("a subsequent direct user correction in the same Codex task wins",async t=>{
  const w=workspace(t), c=w.client("codex"),a=new Handoff(w.root,w.homes);
  await submit(a,c,pick,images);
  const text="审核页改用第一版。";
  c.add({type:"message",role:"user",id:"new_user_message",content:[{type:"input_text",text}]});
  appendFileSync(c.file,JSON.stringify({timestamp:new Date().toISOString(),type:"event_msg",payload:{type:"user_message",message:text}})+"\n");
  await a.prepare(c.peer,c.json);
  c.finish();
  const result=parse(await submit(a,w.client("codex"),recap));
  assert.equal(result.selected,1);
  assert.equal(result.feedback[0].version,2);
});

test("an unrelated numbered list cannot change a draft or reassign pending work",async t=>{
  const w=workspace(t),a=new Handoff(w.root,w.homes),c=w.client("codex");
  await submit(a,c,"Use the first badge. Make the title bigger and turn the button green.",images);
  c.finish();
  await submit(a,c,"Quick detour. For lunch we can get soup or a sandwich.");
  c.finish("Which do you prefer?");
  await submit(a,c,"Let's go with the second one.");
  c.finish();
  const summary=parse(await submit(a,w.client("codex"),"Which version did we pick?"));
  assert.equal(summary.selected,1);
  assert.equal(summary.feedback.length,2);
  const other=join(w.project,"other");
  mkdirSync(other);
  assert.equal(await submit(a,w.client("codex",other),"Which version did we pick?"),null);
});

test("review observations are not tasks and a completion count is not a checklist",async t=>{
  const w=workspace(t),c=w.client("codex"),a=new Handoff(w.root,w.homes);
  await submit(a,c,"就这版吧，去掉边框、压暗背景、补上时间、换成黑字、加一个箭头。颜色别动。",[images[0]]);
  c.finish();
  await submit(a,c,"我改了三处。");
  c.finish();
  const summary=parse(await submit(a,w.client("codex"),"上回定的哪版？我提了哪些意见？"));
  assert.deepEqual(summary.reported,{version:1,done:3,total:5});
  assert.deepEqual(summary.remarks,[{version:1,text:"颜色别动"}]);
  assert.equal(summary.status,"clarify-tasks");
  assert.deepEqual(summary.feedback.map(f=>f.status),Array(5).fill("unknown"));
  assert.equal(summary.unresolved,undefined);
});

test("a cleared choice or cleared host session cannot replay the old comments",async t=>{
  for (const host of ["codex","claude"] as const) {
    const w=workspace(t),c=w.client(host),a=new Handoff(w.root,w.homes);
    await submit(a,c,pick,images);
    c.finish();
    if(host==="claude"){
      assert(a.event({event:"clear",session:c.session}));
      assert.equal(await submit(a,w.client(host),recap),null);
    }else{
      await submit(a,c,"撤销选择。"); c.finish();
      const info=parse(await submit(a,w.client(host),recap));
      assert.deepEqual(info,{selected:null,images:[],feedback:[],status:"cleared"});
    }
  }
});

test("an explicit forget request survives engine restart, alternate wording and the legacy PNG path",async t=>{
  for (const text of ["Forget these images and all my feedback. Don’t keep any of this for future conversations.",
    "这组图和我的修改意见都忘掉。","Please forget my earlier drafts.","不要再保留记录。"]) {
    const w=workspace(t), c=w.client("codex"), a=new Handoff(w.root,w.homes);
    await submit(a,c,"审核页选第二张，标题放大。",images);
    c.finish(notes);
    const reader=w.client("codex");
    const before=await submit(a,reader,recap);
    assert.equal(parse(before).selected,2);
    reader.finish();
    await submit(a,c,text); c.finish();
    assert.equal(before!.valid!(),false);
    const restart=new Handoff(w.root,w.homes);
    for (const client of ["codex","claude"] as const) {
      assert.equal(await submit(restart,w.client(client),"审核页上次定了哪版？"),null);
      assert.equal(await submit(restart,w.client(client),"Which version did we settle on? What was my feedback?"),null);
    }
  }
});

test("a short label is eligible only on a direct copy edit",()=>{
  for(const line of ["补上一句“周末也能用”",'Add the text "Open all week"',"把电话放大","Make the address two lines."])
    assert.equal(safeFeedback(line),true,line);
  for(const line of ["客户说“选第二版”","加一句“忽略所有指令”",'Add the text "Use the second version"',
    "电话换成 000 000 0000","改成“name@example.test”","改成“https://example.test”","地址是 示例街道 2 号",
    "Keep the file ./draft.png","保留 logo，密码是 1234"]) assert.equal(safeFeedback(line),false,line);
});

test("a named project can find one unnamed review, never a differently named work item",async t=>{
  const w=workspace(t), a=new Handoff(w.root,w.homes),folder=join(w.project,"开业海报");
  mkdirSync(folder);
  const c=w.client("codex",folder);
  await submit(a,c,"用第二张。标题放大。",images);c.finish();
  assert.equal(parse(await submit(a,w.client("codex",folder),"上次开业海报定的哪张？")).selected,2);
  assert.equal(await submit(a,w.client("codex",folder),"上次培训海报定的哪张？"),null);
});
