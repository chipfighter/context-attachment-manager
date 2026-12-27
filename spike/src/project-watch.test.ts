import assert from "node:assert/strict";
import { linkSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Catalog } from "../../plugin/src/core/project/database.ts";
import { type WatchSettings } from "../../plugin/src/core/project/types.ts";
import { ProjectScanner } from "../../plugin/src/core/project/watch-scan.ts";
import { watchProjects } from "../../plugin/src/project-watcher.ts";
import { workflow } from "./project-workflow-fixtures.ts";
import { png } from "./testkit.ts";

const local = {skip:!["linux","win32"].includes(process.platform)};
const settings: WatchSettings = {hosts:["codex","claude"],kinds:["log"]};
const name = "review.log";
function fixture(t: TestContext) {
  const w = workflow(t);
  const save = (body: string) => writeFileSync(join(w.inbox,name),body);
  const start = () => w.owner.manage({op:"watch",settings});
  const versions = () => w.owner.state().versions;
  let now = Date.now();
  function scanner() {
    const engine = new ProjectScanner(()=>now);
    return (active = ()=>true, only?: string) => {
      now += 2000;
      return engine.scan(w.data,active,only);
    };
  }
  return {...w,save,start,versions,scanner,scan:scanner(),advance:()=>{ now += 300_000; }};
}

test("watch needs a separate, scoped opt-in and stops on a new inbox identity",local,async t=>{
  const {owner,project,inbox,save,start,scan,versions} = fixture(t);
  save("exists before opt-in");
  assert.equal(await scan(),0);
  for (const invalid of [{hosts:[],kinds:["log"]},{hosts:["codex"],kinds:[]},
    {hosts:["web"],kinds:["image"]},{...settings,kinds:["log","log"]},{...settings,path:project}]) {
    assert.throws(()=>owner.manage({op:"watch",settings:invalid as WatchSettings}),{code:"invalid"});
  }
  owner.manage({op:"inbox",enabled:false});
  assert.throws(start,{code:"access"});
  owner.manage({op:"inbox",enabled:true});
  start();
  assert.equal(await scan(()=>true,join(project,"elsewhere")),0);
  assert.equal(await scan(),1);
  renameSync(inbox,join(project,"former"));
  mkdirSync(inbox);
  save("replacement");
  await scan(); await scan();
  assert.deepEqual(versions(),[]);
  assert.throws(start);
  owner.manage({op:"inbox",enabled:true});
  assert.ok(!owner.state().watch);
  assert.equal(await scan(),0);
  start();
  owner.manage({op:"enable",enabled:false});
  owner.manage({op:"enable",enabled:true});
  assert.equal(await scan(),0);
  assert.deepEqual(versions(),[]);
});

test("stable direct files only, immutable A → B → A across restart, no forgotten-file resurrection",local,async t=>{
  const {owner,project,inbox,save,start,scan,scanner,versions,claude,codex,sdk,ag} = fixture(t);
  mkdirSync(join(inbox,"drafts"));
  for (const file of ["drafts/notes.log",".private.log","note.bak"]) writeFileSync(join(inbox,file),"skip");
  writeFileSync(join(inbox,"frame.png"),png(2,2,()=>[0,0,0]));
  writeFileSync(join(project,"source.log"),"outside");
  try { linkSync(join(project,"source.log"),join(inbox,"linked.log")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    t.diagnostic("Hard-link creation unavailable in this environment.");
  }
  writeFileSync(join(inbox,"bad.log"),Buffer.from([0]));
  save("unfinished");
  start();
  await scan();
  save("A");
  await scan();
  assert.deepEqual(versions(),[]);
  await scan();
  assert.equal(versions().length,1);
  const [first] = versions();
  assert.equal(first.source,"owner");
  assert.deepEqual(first.sharing.hosts,settings.hosts);
  assert.equal(claude.list().versions[0].id,first.id);
  assert.equal(codex.list().versions[0].id,first.id);
  assert.deepEqual(sdk.list().versions,[]);
  assert.deepEqual(ag.list().versions,[]);
  owner.manage({op:"share",id:first.id,sharing:{hosts:["claude"],limit:{firstLine:1,lastLine:1}}});
  save("B");
  await scan(); await scan();
  save("missed while offline");
  save("A");
  const restart = scanner();
  await restart(); await restart();
  assert.deepEqual(versions().map(v=>[v.asset,v.version]),[[first.asset,3],[first.asset,2],[first.asset,1]]);
  assert.equal(owner.state().used,2);
  assert.deepEqual(versions()[0].sharing,{hosts:["claude"],limit:{firstLine:1,lastLine:1}});
  assert.deepEqual(codex.list().versions,[]);
  owner.manage({op:"forget",id:versions()[0].id});
  save("A");
  await restart(); await restart();
  assert.deepEqual(versions().map(v=>v.version),[2,1]);
  assert.equal(readFileSync(join(inbox,name),"utf8"),"A");
  save("after deletion");
  await restart(); await restart();
  assert.deepEqual(versions().map(v=>v.version),[4,2,1]);
  assert.deepEqual(versions()[0].sharing,{hosts:["claude"],limit:{firstLine:1,lastLine:1}});
});

test("the engine, panel and participant converge on one revision for the same save",local,async t=>{
  const {start,save,scan,scanner,versions,codex,sdk} = fixture(t);
  start();
  save("one");
  const panel = scanner();
  await Promise.all([scan(),panel()]);
  const publish = () => codex.store.publish(codex.who(),{file:name});
  const [explicit] = await Promise.all([publish(),scan(),panel()]);
  assert.deepEqual(versions().map(v=>v.id),[explicit.id]);
  assert.deepEqual(versions()[0].sharing.hosts,settings.hosts);
  const permitted = sdk.store.list(sdk.who()).write.publish;
  assert.ok(permitted.includes("image") && !permitted.includes("log"));
  assert.ok(codex.store.list(codex.who()).write.publish.includes("log"));
  const shown = sdk.store.state().peers.find(p=>p.host==="sdk")!;
  assert.ok(shown.access?.publish.includes("log"));
  assert.deepEqual(shown.publishable,permitted);
  await assert.rejects(sdk.store.publish(sdk.who(),{file:name}),{code:"access"});
  save("second");
  await scan(); await scan();
  const second = await publish();
  assert.equal(second.asset,explicit.asset);
  assert.equal(second.version,2);
  assert.deepEqual(versions().map(v=>v.id),[second.id,explicit.id]);
  save("third");
  const third = await publish();
  await scan(); await scan();
  assert.equal(third.asset,second.asset);
  assert.deepEqual(versions().map(v=>v.version),[3,2,1]);
});

test("revocation during staging aborts commit, quota failures back off and retry",local,async t=>{
  const {data,project,owner,start,save,scan,versions,advance} = fixture(t);
  start();
  save("will be revoked");
  await scan();
  let calls = 0;
  await scan(()=>{
    if (++calls === 2) setImmediate(()=>owner.manage({op:"watch",settings:null}));
    return true;
  });
  assert.ok(!owner.state().watch);
  assert.deepEqual(versions(),[]);
  start();
  const db = new Catalog(data,project,false);
  try {
    db.tx(()=>db.db.exec("UPDATE config SET quota=1"));
    await scan(); await scan();
    assert.deepEqual(versions(),[]);
    owner.manage({op:"quota",bytes:64*1024**2});
    await scan();
    assert.deepEqual(versions(),[]);
    advance();
    await scan();
    assert.equal(versions().length,1);
  } finally { db.db.close(); }
});

test("the background worker notices an opt-in without a model invocation",local,async t=>{
  const {data,project,start,save,versions} = fixture(t);
  const stop = watchProjects(data,()=>true,project);
  try {
    start();
    save("worker");
    const end = Date.now()+45_000;
    while (Date.now()<end && !versions().length) await sleep(200);
    assert.deepEqual(versions().map(v=>v.title),[name]);
  } finally { stop(); }
});
