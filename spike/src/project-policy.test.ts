import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempDisposableSync, realpathSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { allowedView } from "../../plugin/src/core/project/policy.ts";
import type { ProjectIdentity } from "../../plugin/src/core/project/types.ts";
import { launchProjectOwner, ownerTerminal } from "../../plugin/src/project-control.ts";
import { startProjectPanel } from "../../plugin/src/project-panel.ts";
import { grant } from "./project-workflow-fixtures.ts";

test("explicit WAV sound normalizes to the same authorized read and cannot widen it",()=>{
  const limit = {start:1,end:2};
  assert.deepEqual(allowedView("audio",{sound:true},limit),allowedView("audio",{},limit));
  assert.throws(()=>allowedView("audio",{sound:true,end:3},limit),{code:"access"});
  assert.throws(()=>allowedView("audio",{sound:false}),{code:"invalid"});
  assert.throws(()=>allowedView("audio",{sound:true,frames:1}),{code:"invalid"});
  assert.deepEqual(allowedView("video",{sound:true}),{sound:true});
});

function root(t: TestContext) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()),"cam-owner-"));
  const project = join(dir.path,"work"), data = join(dir.path,"cam");
  mkdirSync(project);
  t.after(()=>dir.remove());
  return {project,data};
}

async function setup(t: TestContext) {
  const {project,data} = root(t);
  const store = new ProjectStore(data,project,true);
  const who: ProjectIdentity = {host:"codex",project,actor:"a",session:"main",turn:"1"};
  grant(store,store,who);
  const version = await store.upload("sample.log",Readable.from([Buffer.from("one\ntwo\nthree")]));
  const {id} = version;
  store.manage({op:"share",id,sharing:{hosts:["codex","sdk"]}});
  return {store,who,id,version,project,data};
}

test("opening the owner UI needs a real confirmation before initialization and never returns the link", async t=>{
  const {project,data} = root(t);
  assert.equal(ownerTerminal({},true,true),true);
  assert.equal(ownerTerminal({},false,true),false);
  for (const key of ["CLAUDECODE","CODEX_THREAD_ID","CAM_HOST"]) assert.equal(ownerTerminal({[key]:"yes"},true,true),false);
  let yes = false, opened = 0, confirms = 0;
  let server: Awaited<ReturnType<typeof startProjectPanel>> | undefined;
  const ui = {
    async approve(dir: string, first: boolean) {
      assert.equal(dir,project); assert.equal(first,!opened); confirms++; return yes;
    },
    async start(store: ProjectStore) { return server = await startProjectPanel(store); },
    async open(url: string) { assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/#/); opened++; return true; },
  };
  try {
    assert.equal(await launchProjectOwner(data,project,false,ui),false);
    assert.equal(existsSync(data),false);
    yes = true;
    assert.equal(await launchProjectOwner(data,project,false,ui),true);
    assert.equal(await launchProjectOwner(data,project,false,ui),true);
    assert.equal(await launchProjectOwner(data,project,true,ui),true);
    assert.equal(confirms,3);
    assert.equal(opened,3);
    using check = new ProjectStore(data,project);
    assert.equal(check.state().peers.length,0);
  } finally { await server?.close(); }
});

test("a project replaced during the local confirmation never borrows the user's click",async t=>{
  const {project,data} = root(t);
  const allowed = await launchProjectOwner(data,project,true,{
    async approve() { renameSync(project,project+"-old"); mkdirSync(project); return true; },
    async open() { throw Error("unexpected"); },
    start:startProjectPanel,
  });
  assert.equal(allowed,false);
  assert.equal(existsSync(data),false);
});

test("a canceled choice releases an active slot while invalidating delayed edits", async t=>{
  const {store,who,id} = await setup(t);
  using active = store;
  for (let n=0;n<64;n++) {
    const slot = "selection "+n;
    active.decide(who,{slot,id,base:0});
  }
  const slot = "selection 0";
  assert.throws(()=>active.decide(who,{slot:"new",id,base:0}),{code:"quota"});
  active.decide(who,{slot,id:"",base:1});
  assert.equal(active.list(who).decisions.length,63);
  assert.throws(()=>active.decide(who,{slot,id,base:0}),{code:"conflict"});
  assert.throws(()=>active.decide(who,{slot,id,base:1}),{code:"conflict"});
  active.decide(who,{slot:"new",id,base:0});
  assert.throws(()=>active.decide(who,{slot,id,base:2}),{code:"quota"});
  active.decide(who,{slot:"new",id:"",base:1});
  assert.equal(active.decide(who,{slot,id,base:2}).revision,3);
  assert.equal(active.list(who).decisions.length,64);
});

test("a repeated read is bounded per actor, session, turn, version and actual range",async t=>{
  const {store,who,id,version,data,project} = await setup(t);
  using active = store;
  const first = {firstLine:1,lastLine:1};
  const same = (call:string)=>active.read({...who,call},id,first);
  for (const call of ["a","a","a","b","c"]) assert.equal((await same(call)).parts[0].type,"text");
  using other = new ProjectStore(data,project);
  const stop = await other.read({...who,call:"d"},id,first);
  assert.equal(stop.repeated,true);
  assert.equal(stop.parts.length,0);
  assert.equal((await active.read({...who,turn:"2"},id,first)).parts.length,1);
  assert.equal((await active.read({...who,session:"second"},id,first)).parts.length,1);
  const sdk = {...who,host:"sdk" as const};
  grant(active,other,sdk);
  assert.equal((await active.read(sdk,id,first)).parts.length,1);
  assert.equal((await active.read(who,id,{firstLine:2,lastLine:2})).parts.length,1);
  const updated = await active.upload("sample.log",Readable.from([Buffer.from("changed")]),{asset:version.asset});
  active.manage({op:"share",id:updated.id,sharing:{hosts:["codex"]}});
  assert.equal((await active.read(who,updated.id,first)).parts.length,1);
  active.manage({op:"share",id,sharing:{hosts:[]}});
  await assert.rejects(same("d"),{code:"access"});
});

test("one bad lookup never turns a threshold into blanket denial, and alternating loops are bounded",async t=>{
  const {store,who,id} = await setup(t);
  using active = store;
  const read = (line:number)=>active.read(who,id,{firstLine:line,lastLine:line});
  await assert.rejects(read(10),{code:"unavailable"});
  for (const n of [1,2,1,2]) assert.equal((await read(n)).parts.length,1);
  assert.equal((await read(1)).repeated,true);
  assert.equal((await read(3)).parts.length,1);
  active.manage({op:"enable",enabled:false});
  await assert.rejects(read(1),{code:"disabled"});
  active.manage({op:"enable",enabled:true});
  await assert.rejects(read(1),{code:"access"});
  assert.equal(active.state().peers.length,0);
});

test("grant and share changes invalidate a prepared view, including revoke then re-grant",async t=>{
  const {store,who,id,project,data} = await setup(t);
  using active = store;
  using admin = new ProjectStore(data,project);
  const [peer] = admin.state().peers;
  const pending = active.read(who,id);
  admin.manage({op:"access",key:peer.key,access:peer.access});
  await assert.rejects(pending,{code:"access"});
  const pending2 = active.read(who,id);
  admin.manage({op:"share",id,sharing:{hosts:["codex"],limit:{firstLine:2,lastLine:2}}});
  await assert.rejects(pending2,{code:"access"});
  const line = [{type:"text",text:"two\n"}];
  assert.deepEqual((await admin.preview(id,{},true)).parts,line);
  assert.deepEqual((await active.read(who,id)).parts,line);
  assert.notDeepEqual((await admin.preview(id)).parts,line);
  await assert.rejects(active.read(who,id,{firstLine:1}),{code:"access"});
  await assert.rejects(active.read(who,id,{format:"original"}),{code:"access"});
});

test("disabled or private project data never enters the catalog for a different client",async t=>{
  const {store,who,id,project,data} = await setup(t);
  using active = store;
  const hidden = await active.upload("draft.log",Readable.from([Buffer.from("one\ntwo\nthree")]));
  assert.equal(active.state().used,hidden.bytes);
  assert.equal(active.list(who).versions.length,1);
  const candidate = {...who,actor:"someone-else"};
  assert.throws(()=>active.list(candidate),{code:"access"});
  assert.throws(()=>active.list(who,{actor:"fake"} as any),{code:"invalid"});
  const [peer] = active.state().peers.filter(p=>p.access);
  assert.throws(()=>active.manage({op:"access",key:peer.key,access:{...peer.access!,read:[],publish:["log"]}}),{code:"invalid"});
  active.manage({op:"forget",id});
  assert.equal(active.state().used,hidden.bytes);
  assert.equal(active.list(who).versions.length,0);
  assert.throws(()=>new ProjectStore(join(project,"data"),project,true),{code:"invalid"});
  assert.throws(()=>new ProjectStore(data,data,true),{code:"invalid"});
});
