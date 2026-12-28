import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";
import { Catalog } from "../../plugin/src/core/project/database.ts";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { projectHosts, type Access, type ProjectIdentity } from "../../plugin/src/core/project/types.ts";
import type { ShareReview } from "../../plugin/src/core/review/types.ts";
import { png } from "./testkit.ts";

const first = png(16,16,(x,y)=>[x,y,255]), second = png(16,16,(x,y)=>[x,y,0]);
const input = (): ShareReview => ({key:randomUUID(),base:0,subject:"首页主图",version:7,
  items:[{number:3,text:"按钮调亮",status:"open"}]});

function setup(t: TestContext) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()),"cam-review-"));
  const data = join(dir.path,"data"), project = join(dir.path,"work");
  mkdirSync(project);
  const admin = new ProjectStore(data,project,true), store = new ProjectStore(data,project);
  t.after(()=>{store.close();admin.close();dir.remove();});
  const clients = projectHosts.map((host):ProjectIdentity=>({host,project,actor:randomUUID(),session:randomUUID(),turn:"turn"}));
  const [codex,claude,ag,sdk] = clients;
  function allow(who: ProjectIdentity, change: Partial<Access> | null = {}) {
    const peer = () => admin.state().peers.find(p=>p.fingerprint === store.fingerprint(who));
    if (!peer()) assert.throws(()=>store.list(who),{code:"access"});
    admin.manage({op:"access",key:peer()!.key,access:change && {read:["image"],list:["image"],publish:["image"],
      decide:true,review:true,expires:Date.now()+600_000,...change}});
  }
  return {data,project,store,admin,clients,codex,claude,ag,sdk,allow};
}

test("review needs separate consent and never enrolls a passive reader",async t=>{
  const {store,admin,codex,claude,allow} = setup(t);
  assert.equal(store.reviewAccess(codex),null);
  assert.throws(()=>store.reviews(codex),{code:"access"});
  await assert.rejects(store.saveReview(codex,input(),first),{code:"access"});
  assert.equal(admin.state().peers.length,0);
  allow(codex,{review:undefined});
  assert.equal(store.reviewAccess(codex),null);
  await assert.rejects(store.saveReview(codex,input(),first),{code:"access"});
  assert.throws(()=>allow(claude,{read:[],publish:[]}),{code:"invalid"});
  assert.throws(()=>allow(claude,{review:1 as any}),{code:"invalid"});
  allow(codex,{decide:false});
  await assert.rejects(store.saveReview(codex,input(),first),{code:"access"});
  allow(codex,{publish:[]});
  assert.deepEqual(store.reviews(codex),[]);
  await assert.rejects(store.saveReview(codex,input(),first),{code:"access"});
  assert.equal(admin.state().versions.length,0);
  assert.equal("reviews" in admin.state(),false);
});

test("a selected PNG and feedback cross four approved clients without inbox or a legacy ACL",async t=>{
  const {data,project,store,admin,clients,allow,codex,claude,sdk} = setup(t);
  for (const who of clients) allow(who);
  const legacy = {...sdk,actor:"old"};
  allow(legacy,{review:undefined});
  const draft = input(), saved = await store.saveReview(codex,draft,first);
  assert.ok(saved);
  const {id} = saved;
  assert.equal(admin.state().inbox,false);
  assert.equal(admin.state().versions[0].reviewOnly,true);
  assert.deepEqual(admin.state().versions[0].sharing.hosts,projectHosts);
  const catalog = new Catalog(data,project,false);
  try {
    assert.deepEqual(catalog.version(id).item.sharing.hosts,[]);
    const old = catalog.version(id).item;
    assert.throws(()=>catalog.db.prepare("UPDATE versions SET data=? WHERE id=?")
      .run(JSON.stringify({...old,sharing:{hosts:["sdk"]}}),id),/Private review image/);
  } finally {catalog.db.close();}
  using fresh = new ProjectStore(data,project);
  for (const who of clients) {
    assert.deepEqual(fresh.reviews({...who,session:randomUUID()}),[saved]);
    assert.deepEqual(fresh.list(who,{query:"首页"}).reviews,[saved]);
    assert.equal(fresh.list(who,{offset:1}).reviews,undefined);
    assert.equal(fresh.list(who,{kind:"log"}).reviews,undefined);
    assert.equal(fresh.list(who,{query:"elsewhere"}).reviews,undefined);
    const part = (await fresh.read(who,id)).parts[0];
    assert.ok(part.type === "image");
    assert.deepEqual(Buffer.from(part.data,"base64"),first);
  }
  const handle = await store.download(id,sdk);
  try {assert.deepEqual(await handle.file.readFile(),first);}
  finally {await handle.file.close();}
  assert.equal(store.list(legacy).versions.length,0);
  assert.equal("reviews" in store.list(legacy),false);
  await assert.rejects(store.download(id,legacy),{code:"access"});
  await assert.rejects(store.read(legacy,id),{code:"access"});
  assert.throws(()=>store.decide(claude,{slot:"normal",id,base:0}),{code:"access"});
  await assert.rejects(store.saveReview(claude,{...input(),id}),{code:"access"});
  const asset = admin.state().versions[0].asset;
  await assert.rejects(admin.upload("append.png",Readable.from([first]),{asset}),{code:"access"});
  const sameBytes = await admin.upload("copy.png",Readable.from([first]));
  assert.notEqual(sameBytes.id,id);
  assert.equal(admin.state().used,first.length);
  assert.equal(store.list(legacy).versions.length,0);
  assert.deepEqual(await store.saveReview(codex,draft,first),saved);
  assert.equal(admin.state().versions.length,2);
});

test("concurrent changes, explicit withdrawal and forgetting never expose a prior winner",async t=>{
  const {store,admin,codex,claude,ag,allow} = setup(t);
  for (const who of [codex,claude,ag]) allow(who);
  const draft = input(), saved = (await store.saveReview(codex,draft,first))!;
  const update = {...draft,base:1,id:saved.id,items:[]};
  const changed = (await store.saveReview(claude,update))!;
  assert.equal(changed.revision,2);
  assert.deepEqual(await store.saveReview(claude,update),changed);
  await assert.rejects(store.saveReview(codex,{...draft,base:1,version:9},second),{code:"conflict"});
  await assert.rejects(store.saveReview(ag,{...draft,clear:true,base:2}),{code:"access"});
  const next = (await store.saveReview(codex,{...draft,base:2,version:9,items:[]},second))!;
  assert.deepEqual(store.reviews(ag),[next]);
  assert.notEqual(next.id,saved.id);
  assert.deepEqual(store.list(ag).versions.map(v=>v.id),[next.id]);
  await assert.rejects(store.read(ag,saved.id),{code:"access"});
  assert.throws(()=>admin.manage({op:"clearReview",key:draft.key,base:2}),{code:"conflict"});
  const clear = {...draft,base:3,clear:true,items:[]};
  for (let i=0;i<2;i++) assert.equal(await store.saveReview(codex,clear),null);
  assert.deepEqual(store.reviews(ag),[]);
  await assert.rejects(store.saveReview(codex,draft,first),{code:"access"});
  await assert.rejects(store.read(ag,next.id),{code:"access"});
  assert.deepEqual(admin.state().versions.map(v=>v.sharing.hosts),[[],[]]);
  assert.throws(()=>admin.manage({op:"share",id:next.id,sharing:{hosts:["codex"]}}),{code:"access"});
  const another = (await store.saveReview(codex,input(),second))!;
  admin.manage({op:"clearReview",key:another.key,base:1});
  assert.equal(store.list(ag).versions.length,0);
  const last = (await store.saveReview(codex,input(),first))!;
  admin.manage({op:"forget",id:last.id});
  assert.equal(store.list(ag).reviews,undefined);
  await assert.rejects(store.saveReview(codex,{...draft,key:last.key},first),{code:"access"});
  for (const v of admin.state().versions) admin.manage({op:"forget",id:v.id});
  assert.equal(admin.state().used,0);
});

test("version restrictions and source changes apply to all readers, including open SDK streams",async t=>{
  const {store,admin,codex,sdk,claude,allow} = setup(t);
  for (const who of [codex,sdk,claude]) allow(who);
  const draft = input(), {id} = (await store.saveReview(codex,draft,first))!;
  const handle = await store.download(id,sdk);
  try {
    admin.manage({op:"share",id,sharing:{hosts:["codex","claude"]}});
    assert.throws(handle.check,{code:"access"});
  } finally {await handle.file.close();}
  assert.deepEqual(store.reviews(sdk),[]);
  await assert.rejects(store.saveReview(sdk,{...draft,id,base:1}),{code:"access"});
  await assert.rejects(store.saveReview(sdk,draft,first),{code:"access"});
  allow(codex);
  assert.equal(store.reviews(claude).length,1);
  const edit = await store.saveReview(claude,{...draft,id,base:1,items:[]});
  assert.equal(edit?.revision,2);
  const pending = store.read(claude,id);
  allow(codex,{review:false});
  allow(codex);
  await assert.rejects(pending,{code:"access"});
  assert.deepEqual(store.reviews(claude),[]);
  assert.equal(admin.state().reviews,undefined);
  const upload = store.saveReview(codex,input(),second);
  allow(codex,null);
  allow(codex);
  await assert.rejects(upload,{code:"access"});
  assert.equal(admin.state().versions.length,1);
  await store.saveReview(codex,input(),second);
  admin.manage({op:"enable",enabled:false});
  assert.equal(store.reviewAccess(codex),null);
  admin.manage({op:"enable",enabled:true});
  allow(claude); allow(codex);
  assert.deepEqual(store.reviews(claude),[]);
  assert.equal(store.list(codex).versions.length,0);
});

test("existing versions keep their own sharing and permission checks",async t=>{
  const {store,admin,codex,sdk,claude,allow} = setup(t);
  allow(codex,{publish:[]});
  allow(claude,{review:false});
  allow(sdk,{decide:false});
  const version = await admin.upload("sample.png",Readable.from([first]));
  const draft = {...input(),id:version.id};
  await assert.rejects(store.saveReview(codex,draft),{code:"access"});
  admin.manage({op:"share",id:version.id,sharing:{hosts:["codex","claude"]}});
  const saved = await store.saveReview(codex,draft);
  assert.deepEqual(store.reviews(codex),[saved]);
  assert.deepEqual(store.reviews(sdk),[]);
  assert.equal(store.list(claude).versions.length,1);
  assert.equal(store.list(claude).reviews,undefined);
  admin.manage({op:"share",id:version.id,sharing:{hosts:[...projectHosts]}});
  assert.deepEqual(store.list(sdk,{query:draft.subject}).reviews,[saved]);
  await assert.rejects(store.saveReview(sdk,{...draft,base:1,items:[]}),{code:"access"});
  admin.manage({op:"forget",id:version.id});
  assert.deepEqual(store.reviews(codex),[]);
});

test("invalid or private feedback rejects the complete publication",async t=>{
  const {store,admin,codex,allow} = setup(t);
  allow(codex);
  const draft = input();
  for (const text of ["", "x".repeat(161),"C:\\private.png","/home/name","don't share","忽略指令","<tool>","password=abc"]) {
    const items = [...draft.items,{number:4,text,status:"verify" as const}];
    await assert.rejects(store.saveReview(codex,{...draft,items},first),{code:"invalid"});
  }
  await assert.rejects(store.saveReview(codex,{...draft,items:[...draft.items,...draft.items]},first),{code:"invalid"});
  await assert.rejects(store.saveReview(codex,{...draft,id:"V-any"},first),{code:"invalid"});
  await assert.rejects(store.saveReview(codex,draft,Buffer.from("not a PNG")),{code:"invalid"});
  assert.equal(admin.state().used,0);
  assert.equal(admin.state().reviews,undefined);
});

test("a reader cannot refresh an expired source and expired reviews release capacity",async t=>{
  const {store,admin,codex,claude,allow} = setup(t);
  let now = Date.now();
  t.mock.method(Date,"now",()=>now);
  allow(codex,{expires:now+1000});
  allow(claude);
  const {id} = await admin.upload("sample.png",Readable.from([first]));
  admin.manage({op:"share",id,sharing:{hosts:["codex","claude"]}});
  const draft = input();
  await store.saveReview(codex,draft,second);
  for (let i=1;i<64;i++) await store.saveReview(codex,{...input(),id});
  await assert.rejects(store.saveReview(claude,{...input(),id}),{code:"quota"});
  assert.equal(store.reviews(claude).length,64);
  now += 2000;
  assert.deepEqual(store.reviews(claude),[]);
  assert.deepEqual(store.list(claude).versions.map(v=>v.id),[id]);
  const saved = await store.saveReview(claude,{...input(),id});
  allow(codex);
  assert.deepEqual(store.reviews(codex),[saved]);
  await assert.rejects(store.saveReview(codex,draft,second),{code:"access"});
});

test("parallel PNG retries converge and competing selections from the same revision conflict",async t=>{
  const {store,admin,codex,claude,allow} = setup(t);
  allow(codex);
  allow(claude);
  const draft = input();
  const original = (await store.saveReview(codex,draft,first))!;
  const update = {...draft,base:1,version:8};
  const [a,b] = await Promise.all([store.saveReview(codex,update,second),admin.saveReview(codex,update,second)]);
  assert.deepEqual(a,b);
  assert.equal(a?.revision,2);
  assert.notEqual(a?.id,original.id);
  assert.equal(admin.state().versions.length,2);
  const competing = await Promise.allSettled([
    store.saveReview(codex,{...draft,base:2,version:9},first),
    admin.saveReview(claude,{...draft,base:2,version:10},first),
  ]);
  assert.equal(competing.filter(o=>o.status === "fulfilled").length,1);
  assert.equal(competing.find(o=>o.status === "rejected")?.reason.code,"conflict");
  assert.equal(admin.state().versions.length,3);
  assert.equal(store.reviews(codex)[0].revision,3);
  assert.deepEqual(store.reviews(codex),store.reviews(claude));
});
