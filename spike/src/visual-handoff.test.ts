// Exercise registration and recall through real host-shaped transcripts, never hand a source path to the engine.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Handoff } from "../../plugin/src/handoff.ts";
import { nativeSession } from "../../plugin/src/handoff-native.ts";
import { makeReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { lifetime, setHandoff } from "../../plugin/src/core/handoff/store.ts";
import { claudeSelectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { workspace, choose, images, inspect, question, notes, type Client } from "./visual-fixtures.ts";

const refs = (s: string) => s.match(/REF-[0-9a-f]{24}/g) ?? [];
function start(engine:Handoff, client:Client, prompt:string, files:string[] = []) {
  client.ask(prompt,files);
  if (client.host === "claude") engine.event({session:client.session,event:"prompt",promptId:client.turn});
  return engine.prepare(client.peer,client.json).then(offer => { offer?.delivered?.(); return offer; });
}

async function arrange(t: TestContext,from:"codex"|"claude" = "claude") {
  const w = workspace(t);
  let now = Date.now();
  const restart = () => new Handoff(w.root,w.homes,()=>now);
  const source = w.client(from), target = w.client(from === "codex" ? "claude" : "codex");
  const initial = restart();
  assert.equal(await start(initial,source,choose,images),null);
  source.finish(notes);
  assert.equal(nativeSession(from,source.session,w.homes[from])?.turns[0].complete,true);
  const engine = restart();
  return {...w,engine,source,target,restart,advance(ms:number){now+=ms;}};
}

for (const host of ["codex","claude"] as const) {
  test("automatic transfer from "+host+" survives a cold engine and has no image permission for a decision", async t=>{
    const w = await arrange(t,host);
    const answer = await start(w.engine,w.target,question);
    assert.ok(answer);
    assert.match(answer.brief,/第二张最合适/);
    assert.doesNotMatch(answer.brief,/REF-|红色按钮|蓝色按钮|iVBOR/);
    assert.equal(answer.take("forged","id"),null);
    const dir = join(w.root,"state","handoff");
    const raw = readdirSync(dir).filter(f=>f.endsWith(".json")).map(f=>readFileSync(join(dir,f),"utf8")).join("");
    assert.ok(raw);
    for (const secret of [w.project,choose,w.account.claude,"审核页","REF-",images[0]]) assert.ok(!raw.includes(secret));
  });

  test("automatic transfer from "+host+" authenticates the right call, ordered originals, expiry and turn",async t=>{
    const {engine,target,root} = await arrange(t,host);
    const offer = await start(engine,target,inspect);
    assert.ok(offer);
    const ids = refs(offer.brief);
    assert.equal(ids.length,3);
    assert.equal((await engine.prepare(target.peer,target.json))?.brief,offer.brief);
    const take = [ids[2],ids[0]];
    const callId = "call_1", itemId = target.host==="claude" ? callId : "ctc_1";
    const marker = makeReceipt(root,target.host,target.session,target.turn,take,itemId)!;
    if (target.host === "codex") target.add({type:"custom_tool_call",name:"exec",call_id:callId,id:itemId,input:"cam_view_image"});
    const active = await engine.prepare(target.peer,target.json);
    assert.ok(active);
    assert.equal(active.take(marker,"call_2"),null);
    assert.equal(active.take(marker,callId,[...take].reverse()),null);
    assert.deepEqual(active.take(marker,callId,take)?.map(i=>i.data),[images[2],images[0]]);
    target.finish();
    assert.equal(await start(engine,target,"修一下数据库迁移。"),null);
    assert.equal(active.take(marker,callId,take),null);
    target.finish();
    const next = await start(engine,target,inspect);
    assert.ok(next);
    assert.notDeepEqual(refs(next.brief),ids);
    assert.equal(next.take(marker,callId,take),null);
  });
}

test("explicit change in the other host arrives back at the original, preserving local numbering",async t=>{
  const {source,target,engine,restart} = await arrange(t);
  assert.ok(await start(engine,target,question));
  target.finish();
  await start(engine,target,"还是改用第一版，第二版不用了。");
  target.finish();
  const answer = await start(restart(),source,inspect);
  assert.ok(answer);
  assert.ok(answer.brief.indexOf("改用第一版")>answer.brief.indexOf("第二张最合适"));
  assert.match(answer.brief,/IMG-001/);
  assert.doesNotMatch(answer.brief,/REF-/);
});

test("a new source-side session can follow a peer's change, but not an ordinary same-host upload", async t=>{
  const {client,engine,target,restart} = await arrange(t);
  assert.equal(await start(engine,client("claude"),inspect),null);
  assert.ok(await start(engine,target,question));
  target.finish();
  await start(engine,target,"还是改用第一版，第二版不用了。");
  target.finish();
  const answer = await start(restart(),client("claude"),inspect);
  assert.ok(answer);
  assert.match(answer.brief,/改用第一版/);
  assert.equal(refs(answer.brief).length,3);
  assert.doesNotMatch(answer.brief,/IMG-001/);
});

test("unknown, unobserved and parallel revisions never allow the old winner", async t=>{
  for (const kind of ["unknown","parallel","unobserved"]) {
    const {client,engine,source,target,restart} = await arrange(t);
    assert.ok(await start(engine,target,question));
    target.finish();
    if(kind==="unobserved") source.ask("还是改用第一版。");
    else await start(engine,source,kind==="unknown" ? "我改主意了。" : "还是改用第一版。");
    source.finish();
    if (kind==="parallel") {
      await start(engine,target,"改用第三版。");
      target.finish();
    }
    assert.equal(await start(restart(),client("codex"),question),null,kind);
  }
});

test("no new material when starting fresh, delayed source, unrelated task, conflicting sources, or new uploads", async t=>{
  const {client,engine,target} = await arrange(t);
  for(const prompt of ["这次重新设计，不沿用之前的稿。","继续","修一下数据库迁移。"]) {
    assert.equal(await start(engine,target,prompt),null);
    target.finish();
  }
  const other = client("claude");
  assert.equal(await start(engine,other,choose,images),null);
  assert.equal(await start(engine,target,inspect),null);
  target.finish();
  other.finish(notes);
  assert.equal(await start(engine,target,inspect),null);
  target.finish();
  assert.equal(await start(engine,target,inspect,images),null);
});

test("no backfill, no alias by directory name, missing profile and no service impersonation", async t=>{
  const {client,engine,source,project,homes,target} = await arrange(t);
  const twin = join(project,"other","project");
  mkdirSync(twin,{recursive:true});
  const old = client("claude",twin);
  old.ask(choose,images); old.finish(notes);
  assert.equal(await start(engine,client("codex",twin),inspect),null);
  target.ask(inspect);
  assert.equal(await engine.prepare({...target.peer,account:"wrong-account"},target.json),null);
  const peer = client("claude");
  peer.ask(inspect);
  assert.equal(await engine.prepare(peer.peer,peer.json),null);
  appendFileSync(join(homes[source.host],".credentials.json")," ");
  assert.equal(await engine.prepare(target.peer,target.json),null);
});

test("expired, deleted, tampered or disabled origins cannot authorize new reads",async t=>{
  for(const change of ["off","expired","edited","moved","selection","new-source","end"]) {
    const w = await arrange(t);
    const offer = await start(w.engine,w.target,inspect);
    assert.ok(offer);
    const ids = refs(offer.brief).slice(1,2);
    const marker = makeReceipt(w.root,"codex",w.target.session,w.target.turn,ids,"item_x")!;
    w.target.add({type:"custom_tool_call",name:"exec",call_id:"call_x",id:"item_x",input:"cam_view_image"});
    const active = await w.engine.prepare(w.target.peer,w.target.json);
    assert.ok(active);
    assert.equal(active.take(marker,"call_x")?.[0].data,images[1]);
    if(change==="off") setHandoff(w.root,false,w.project);
    if(change==="expired") w.advance(lifetime+1);
    if(change==="edited") writeFileSync(w.source.file,readFileSync(w.source.file,"utf8").replace("第二张最合适","第一张最合适"));
    if(change==="moved") writeFileSync(w.source.file,"");
    if(change==="selection") writeSelection({threadId:w.source.session,unchecked:{},auto:false},claudeSelectionDirOf(w.root));
    if(change==="new-source") await start(w.engine,w.client("claude"),choose,images);
    if(change==="end") w.target.finish();
    assert.equal(active.take(marker,"call_x"),null,change);
  }
});

test("a delayed source never changes a miss into a hit mid-turn, including concurrent replays", async t=>{
  const w = workspace(t);
  const origin = w.client("claude"), receiver = w.client("codex");
  const engine = new Handoff(w.root,w.homes);
  await start(engine,origin,choose,images);
  assert.equal(await start(engine,receiver,question),null);
  origin.finish(notes);
  assert.equal(await engine.prepare(receiver.peer,receiver.json),null);
  receiver.finish();
  receiver.ask(inspect);
  const offers=await Promise.all([engine.prepare(receiver.peer,receiver.json),engine.prepare(receiver.peer,receiver.json)]);
  assert.ok(offers[0]?.brief);
  assert.equal(offers[0]?.brief,offers[1]?.brief);
  const file = readFileSync(origin.file);
  appendFileSync(origin.file,"invalid");
  assert.equal(await engine.prepare(receiver.peer,receiver.json),null);
  writeFileSync(origin.file,file);
  assert.equal(await engine.prepare(receiver.peer,receiver.json),null);
});

test("a design decision cannot be overwritten by a version choice for an unrelated task", async t=>{
  for (const prompt of ["现在是数据库迁移脚本。改用第一版。","不要沿用之前任何图片。第二版就这么定。"]) {
    const {engine,target,restart,client} = await arrange(t);
    assert.ok(await start(engine,target,question));
    target.finish();
    assert.equal(await start(engine,target,prompt),null);
    target.finish();
    const answer=await start(restart(),client("codex"),question);
    assert.ok(answer);
    assert.doesNotMatch(answer.brief,/改用第一版|就这么定/);
  }
});

test("one wire budget covers every fetch in the same request", async t=>{
  const {root,engine,target} = await arrange(t);
  const offer = await start(engine,target,inspect);
  assert.ok(offer);
  const ids=refs(offer.brief);
  const outputs=ids.slice(0,2).map((id,i)=>{
    const call="c"+i, item="item"+i;
    target.add({type:"custom_tool_call",name:"exec",call_id:call,id:item,input:"cam_view_image"});
    return {call,marker:makeReceipt(root,"codex",target.session,target.turn,[id],item)!};
  });
  const one=Buffer.byteLength(offer.brief)+512+images[0].length+256;
  const replay=await engine.prepare(target.peer,target.json,false,one);
  assert.ok(replay);
  assert.equal(replay.take(outputs[0].marker,outputs[0].call)?.[0].data,images[0]);
  assert.equal(replay.take(outputs[1].marker,outputs[1].call),null);
});

test("an upload marked private cannot be transferred, nor can an earlier decision survive withdrawal", async t=>{
  for (const prompt of ["这些图不要跨助手共享。第二版就这么定。", "Do not share these images. Use version 2.",
      "只在本会话使用。第二张最合适。","用第二版。先别定稿。","Use version 2. Not final yet."]) {
    const w=workspace(t), engine=new Handoff(w.root,w.homes), origin=w.client("codex");
    await start(engine,origin,prompt,images);
    origin.finish(notes);
    const cold = new Handoff(w.root,w.homes);
    assert.equal(await start(cold,w.client("claude"),question),null,prompt);
    assert.equal(await start(cold,w.client("claude"),inspect),null,prompt);
  }
  const {engine,source,target}=await arrange(t);
  assert.ok(await start(engine,target,inspect));
  target.finish();
  await start(engine,source,"别把这些图发给其他模型。");
  source.finish();
  assert.equal(await start(engine,target,question),null);
});

test("a named object cannot silently become a different design, including a same-name local upload", async t=>{
  const {engine,target}=await arrange(t);
  for(const prompt of ["海报上次定了哪版？","沿用上次海报的定稿，核对右下角的四位码。","继续之前的角色设计，核对定稿上的数字。"]) {
    assert.equal(await start(engine,target,prompt),null,prompt);
    target.finish();
  }
  target.ask("第一版就这么定。",[...images].reverse());
  target.finish(notes.replaceAll("极光工作台","银河工作台"));
  assert.equal(await start(engine,target,inspect),null);
});

test("revisions retain their design across a follow-up or a named correction but never an unrelated context", async t=>{
  for(const gap of ["这三张各自的优缺点是什么？","命名改口","讨论数据库脚本。","no delivery","no budget"]) {
    const {source,target,client,engine,restart}=await arrange(t);
    if(gap.startsWith("no ")) {
      target.ask(question);
      assert.equal(!!await engine.prepare(target.peer,target.json,false,gap==="no budget"?0:Infinity),gap==="no delivery");
    } else assert.ok(await start(engine,target,question));
    target.finish();
    if (!gap.startsWith("no ") && gap!=="命名改口") {
      await start(engine,target,gap);
      target.finish();
    }
    await start(engine,target,(gap==="命名改口"?"审核页":"还是")+"改用第一版，第二版不用了。");
    target.finish();
    const expected=gap==="命名改口" || gap.startsWith("这");
    const after=await start(restart(),expected ? source : client("codex"),question);
    assert.ok(after,gap);
    assert.equal(after.brief.includes("改用第一版"),expected,gap);
  }
});
