import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, realpathSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempDisposableSync(join(tmpdir(),"cam-project-contract-"));
const home = realpathSync.native(tmp.path);
Object.assign(process.env,{ HOME:home, USERPROFILE:home, CAM_DATA_DIR:join(home,"state"),
  CODEX_HOME:join(home,"codex"), CLAUDE_CONFIG_DIR:join(home,"claude"), GEMINI_HOME:join(home,"gemini"), CAM_NO_ENGINE:"1" });
test.after(()=>tmp.remove());
const { ProjectStore } = await import("../plugin/src/core/project/store.ts");
const { runProjectTool, projectTools } = await import("../plugin/src/project-tools.ts");
const { projectFields } = await import("../plugin/src/project-contract.ts");
const { projectBrief } = await import("../plugin/src/project-brief.ts");
const { ClaudeFetchBindings } = await import("../plugin/src/adapters/claude/fetch-binding.ts");

const hosts = ["codex","claude","antigravity"];
const name = "cam_project_read";

test("native hook, authorization and tool declarations agree on field names", () => {
  // The Claude hook is a separate JS entry point and cannot import TS modules.
  const hook = readFileSync(new URL("../hooks/register.js",import.meta.url),"utf8");
  const hookFields = new Map([...hook.matchAll(/^\s*(cam_project_\w+):\s*\[([^\]]*)\]/gm)]
    .map(([,key,list])=>[key,[...list.matchAll(/'(\w+)'/g)].map(m=>m[1]).sort()]));
  assert.equal(hookFields.size,4);
  for (const host of hosts) for (const lang of ["en","zh"]) {
    const tools = projectTools(host,lang);
    assert.equal(tools.length,4);
    for (const {name:key,inputSchema} of tools) {
      assert.equal(inputSchema.additionalProperties,false);
      assert.deepEqual(Object.keys(inputSchema.properties).sort(),hookFields.get(key));
      assert.deepEqual(Object.keys(inputSchema.properties).sort(),[...projectFields.get(key)].sort());
    }
    const read = tools.find(x=>x.name===name);
    assert.deepEqual(read.inputSchema.required,["id"]);
    assert.equal(read.inputSchema.properties.revision.minimum,1);
    assert.match(read.description,/slot/);
  }
});

test("Claude binding does not accept a changed or stripped decision precondition",()=>{
  const session=randomUUID(), owner=randomUUID(), prompt=randomUUID();
  const binding=new ClaudeFetchBindings();
  const args={id:"v",slot:"Frame",revision:3,range:"page 4"};
  for(const actual of [args,{...args,revision:4},{...args,range:"page 5"},{id:"v"}]){
    const call=randomUUID();
    assert.equal(binding.handle({op:"project",owner,session,prompt,call,tool:name,args}).status,200);
    const result=binding.takeProject(owner,call,name,actual);
    assert.equal(!!result,actual===args);
    assert.equal(binding.takeProject(owner,call,name,args),null);
  }
});

test("a local owner brief works across three authorized hosts without granting new access", async t => {
  const dir=join(home,"story"), data=process.env.CAM_DATA_DIR;
  mkdirSync(dir);
  const store=new ProjectStore(data,dir,true);
  t.after(()=>store.close());
  async function* source(){yield Buffer.from("private\napproved line\nother\n");}
  const item=await store.upload("scene.txt",source(),{title:"Scene"});
  store.manage({op:"share",id:item.id,sharing:{hosts,limit:{firstLine:2,lastLine:2}}});
  const slot="对白";
  store.manage({op:"decide",slot,id:item.id,base:0});
  const brief=projectBrief(data,dir,["--slot",slot],"zh");
  const {id,revision,range}=brief.selections[0];
  const args={id,slot,revision,range};
  assert.equal(range,"lines 2-2");
  for (const host of hosts) {
    const who={host,actor:randomUUID(),project:dir,session:randomUUID(),turn:randomUUID(),call:randomUUID().replaceAll("-","")};
    await assert.rejects(runProjectTool(store,who,name,args), {code:"access"});
    assert.throws(()=>store.list(who),{code:"access"});
    const peer=store.state().peers.find(p=>p.host===host);
    store.manage({op:"access",key:peer.key,access:{list:["log"],read:["log"],publish:[],decide:false,expires:Date.now()+60000}});
    const list=await runProjectTool(store,who,"cam_project_list",{});
    assert.equal(JSON.parse(list.content[0].text).versions[0].range,range);
    await assert.rejects(runProjectTool(store,who,name,{id,slot,revision}), {code:"conflict"});
    const got=await runProjectTool(store,who,name,args);
    assert.equal(got.content.at(-1).text,"approved line\n");
    assert.doesNotMatch(JSON.stringify(got),/private|other/);
    await assert.rejects(runProjectTool(store,who,name,{...args,firstLine:1}),{code:"access"});
    await assert.rejects(runProjectTool(store,who,name,{...args,revision:revision+1}),{code:"conflict"});
    store.manage({op:"access",key:peer.key,access:null});
    await assert.rejects(runProjectTool(store,who,name,args),{code:"access"});
  }
});

test("an identically named decision in a second authorized project cannot satisfy the original brief", async t=>{
  const data=process.env.CAM_DATA_DIR, slot="Opening", actor=randomUUID();
  let first;
  for (const project of ["left","right"]) {
    const dir=join(home,project);
    mkdirSync(dir);
    const store=new ProjectStore(data,dir,true);
    t.after(()=>store.close());
    async function* source(){yield Buffer.from(project);}
    const {id}=await store.upload("opening.txt",source(),{title:"Opening"});
    store.manage({op:"share",id,sharing:{hosts}});
    store.manage({op:"decide",slot,id,base:0});
    const who={host:"codex",actor,project:dir,session:randomUUID(),turn:randomUUID()};
    assert.throws(()=>store.list(who),{code:"access"});
    const [{key}]=store.state().peers;
    store.manage({op:"access",key,access:{list:["log"],read:["log"],publish:[],decide:false,expires:Date.now()+60000}});
    const {revision}=projectBrief(data,dir,["--slot",slot],"en").selections[0];
    const args={id,slot,revision};
    assert.equal((await runProjectTool(store,who,name,args)).content.at(-1).text,project);
    if (first) {
      assert.equal(first.revision,revision);
      await assert.rejects(runProjectTool(store,who,name,first),{code:"missing"});
    } else first=args;
  }
});
