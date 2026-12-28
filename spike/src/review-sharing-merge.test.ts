import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import type { ProjectIdentity } from "../../plugin/src/core/project/types.ts";
import { localReview } from "../../plugin/src/core/review/history.ts";
import { reviewIndex } from "../../plugin/src/core/review/index.ts";
import { reviewPrompt } from "../../plugin/src/core/review/route.ts";
import type { ReviewPicture, ReviewSession, ReviewTurn } from "../../plugin/src/core/review/types.ts";
import { ReviewSharing } from "../../plugin/src/review-sharing.ts";
import { png } from "./testkit.ts";

const images = [1,2].map((n):ReviewPicture=>({
  id:"pic"+n,digest:"d"+n,supported:true,kind:"upload",data:()=>png(16,16,(x,y)=>[x,y,n]).toString("base64")
}));
const pick = "登录页选第二张，标题缩小，按钮改蓝。";
const ask = "登录页上次定了哪版？";

function setup(t: TestContext) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()),"cam-review-merge-"));
  const project = join(dir.path,"work"), root = join(dir.path,"data");
  mkdirSync(project);
  const admin = new ProjectStore(root,project,true);
  t.after(()=>{admin.close();dir.remove();});
  const store = reviewIndex(root,project)!;
  const sharing = new ReviewSharing(root,{codex:root,claude:root});
  const sdk:ProjectIdentity = {host:"sdk",project,session:randomUUID(),turn:randomUUID(),actor:randomUUID()};
  function approve(who:ProjectIdentity) {
    assert.throws(()=>admin.list(who),{code:"access"});
    const peer = admin.state().peers.find(p=>p.fingerprint===admin.fingerprint(who))!;
    admin.manage({op:"access",key:peer.key,access:{read:["image"],list:["image"],publish:["image"],
      decide:true,review:true,expires:Date.now()+120_000}});
  }
  approve(sdk);
  function client() {
    const session = randomUUID(), owner = {user:randomUUID(),account:randomUUID()};
    const view:ReviewSession = {project,owner,turns:[],stamp:"test"};
    const peer = {host:"claude" as const,session};
    const actor = store.actor("claude",owner.user,"test");
    const enroll = ()=>approve({...peer,project,turn:randomUUID(),actor:createHash("sha256")
      .update(JSON.stringify(["cam/project/v1","claude",owner.user,owner.account])).digest("hex")});
    async function turn(prompt:string,pictures:ReviewPicture[]=[],deliver=true) {
      const current:ReviewTurn = {id:randomUUID(),prompt,complete:false,pictures};
      view.turns.push(current);
      const ctx = {actor,session,peer,store,current,view,token:current.id,now:Date.now(),load:()=>null};
      const input = reviewPrompt(prompt);
      const query = localReview(ctx,input,true);
      const row = await sharing.sync(ctx,input,query,true,()=>true);
      if (row && input.query && deliver) sharing.delivered(ctx,row);
      current.complete=true;
      return row;
    }
    return {turn,enroll,view};
  }
  const row = ()=>admin.reviews(sdk)[0];
  async function edit() {
    const r = row();
    return admin.saveReview(sdk,{key:r.key,id:r.id,base:r.revision,subject:r.subject,version:r.version,
      items:[{...r.items[0],status:"done"},r.items[1],{number:3,text:"底部增加留白",status:"open"}]});
  }
  return {client,row,edit};
}

test("the source must see a peer edit before changing its exact feedback revision",async t=>{
  const {client,row,edit}=setup(t), a=client();
  a.enroll();
  await a.turn(pick,images);
  assert.equal(await a.turn(ask),undefined,"keep the source's local references when still current");
  const changed=await edit();
  assert.deepEqual(await a.turn(ask,[],false),changed);
  await a.turn("第二条不用改了。");
  assert.deepEqual(row(),changed);
  assert.deepEqual(await a.turn(ask),changed);
  await a.turn("第二条不用改了。");
  assert.deepEqual(row().items.map(i=>i.status),["done","dropped","open"]);
  assert.deepEqual(await a.turn(ask),row());
  await a.turn("第三条改好了。");
  assert.deepEqual(row().items.map(i=>i.status),["done","dropped","done"]);
  await a.turn("撤销上次的选择");
  assert.equal(row(),undefined);
});

test("only this selection's explicit feedback is published after enabling access",async t=>{
  const {client,row}=setup(t), a=client();
  await a.turn("登录页第二张，标题缩小。",images);
  assert.equal(row(),undefined);
  a.enroll();
  await a.turn("选第二张，按钮改蓝。");
  assert.deepEqual(row().items.map(i=>i.text),["按钮改蓝"]);
  assert.equal(row().items[0].number,2);
  await a.turn("第一条改好了。");
  assert.equal(row().items[0].status,"open");
  await a.turn("底部增加留白。");
  assert.deepEqual(row().items.map(i=>i.text),["按钮改蓝","底部增加留白"]);
});

test("a new local draft that cannot be published never redirects edits to the old image",async t=>{
  const {client,row}=setup(t), a=client();
  a.enroll();
  await a.turn(pick,images);
  const original=row();
  await a.turn("选这张，底部增加留白。",[{...images[0],id:"preview",kind:"view"}]);
  await a.turn("按钮改红。");
  assert.deepEqual(row(),original);
});

test("a shared reader cannot withdraw the author's review or edit it across an unrelated turn",async t=>{
  const {client,row}=setup(t), a=client(), b=client();
  a.enroll();
  b.enroll();
  await a.turn(pick,images);
  const original=row();
  assert.equal(await b.turn("还有哪些问题没处理？"),undefined);
  assert.deepEqual(await b.turn(ask),original);
  b.view.turns.push({id:randomUUID(),prompt:"换个话题，服务器怎么设置？",complete:true,pictures:[]});
  b.view.turns.push({id:randomUUID(),prompt:"好的",complete:true,pictures:[]});
  await b.turn("底部增加留白。");
  assert.deepEqual(row(),original);
  assert.deepEqual(await b.turn(ask),original);
  await b.turn("第一条改好了。");
  assert.equal(row().items[0].status,"done");
  await b.turn("撤销上次的选择");
  await b.turn("取消共享");
  assert.equal(row().items[0].status,"done");
});

test("stop sharing withdraws the author's refreshed review after a peer edit",async t=>{
  const {client,row,edit}=setup(t), a=client();
  a.enroll();
  await a.turn(pick,images);
  const changed=await edit();
  assert.deepEqual(await a.turn(ask),changed);
  await a.turn("停止共享");
  assert.equal(row(),undefined);
});

test("only explicit unsharing may revoke the source's publication without a refresh",async t=>{
  const {client,row,edit}=setup(t), a=client();
  a.enroll();
  await a.turn(pick,images);
  const changed=await edit();
  await a.turn("撤销上次的选择");
  assert.deepEqual(row(),changed);
  await a.turn("取消共享");
  assert.equal(row(),undefined);
});
