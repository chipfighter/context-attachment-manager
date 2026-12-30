import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const temp = mkdtempDisposableSync(join(tmpdir(),"cam-brief-"));
const root = realpathSync.native(temp.path);
const home = join(root,"home"), project = join(root,"private-project"), data = join(root,"private-data");
const isolated = {HOME:home,USERPROFILE:home,CAM_DATA_DIR:data,CODEX_HOME:join(home,"codex")};
const previous = new Map(Object.keys(isolated).map(key=>[key,process.env[key]]));
let store;
before(async ()=>{
  Object.assign(process.env,isolated);
  for (const dir of [home,project,isolated.CODEX_HOME]) mkdirSync(dir,{mode:0o700});
  const {ProjectStore} = await import("../plugin/src/core/project/store.ts");
  store = new ProjectStore(data,project,true);
});
after(()=>{
  store?.close();
  for (const [key,value] of previous) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  temp.remove();
});

// Only the test child simulates a terminal. Spawn an isolated CLI process
// with no inherited host identity or connection settings.
const control = new URL("../plugin/src/project-control.ts",import.meta.url).href;
function run(args,{tty=true,env={},lang="en",cwd=project}={}) {
  const script = [
    'import { projectControl } from ' + JSON.stringify(control) + ';',
    tty ? 'for (const s of [process.stdin,process.stdout]) Object.defineProperty(s,"isTTY",{value:true});' : "",
    'await projectControl(["brief",...process.argv.slice(1)],process.env.CAM_DATA_DIR,process.env.TEST_LANG);',
  ].join("\n");
  const result = spawnSync(process.execPath,["--no-warnings","--input-type=module","--eval",script,"--",...args],{
    cwd,encoding:"utf8",timeout:15000,windowsHide:true,
    env:{...isolated,SystemRoot:process.env.SystemRoot,TEMP:root,TMP:root,TEST_LANG:lang,...env},
  });
  assert.ifError(result.error);
  return result;
}
function preview(args,options) {
  const {status,stdout,stderr} = run(args,options);
  assert.equal(status,0,stderr);
  assert.equal(stderr,"");
  return JSON.parse(stdout);
}
function reject(args,options) {
  const {status,stdout,stderr} = run(args,options);
  assert.equal(status,1);
  assert.equal(stdout,"");
  assert.ok(stderr.trim() && !stderr.includes(root));
  assert.doesNotMatch(stderr,/private-|V-[0-9a-f]{8}/);
  return stderr;
}
async function upload(title, content="private-content", asset, name="script.txt") {
  async function* chunks() { yield Buffer.from(content); }
  return store.upload(name,chunks(),{title,asset});
}
function choose(slot,id,base=0,note) {
  store.manage({op:"decide",slot,id,base,note});
}

test("an owner can preview only named selections, even with no enrolled host",async ()=>{
  const first = await upload("Story draft");
  const other = await upload("private-other");
  choose("Opening scene",first.id,0,"private-note");
  choose("private-unselected",other.id,0,"private-other-note");
  const state = store.state();
  assert.deepEqual(state.peers,[]);
  const args = ["--slot","Opening scene"];
  const brief = preview(args);
  assert.match(brief.notice,/No originals attached, nothing sent, no access granted/);
  assert.deepEqual(brief.selections,[
    {slot:"Opening scene",id:first.id,version:1,revision:1,kind:"log",title:first.title},
  ]);
  assert.doesNotMatch(JSON.stringify(brief),/private-|A-[0-9a-f]{8}/);
  const annotated = preview([...args,"--notes"],{lang:"zh"});
  assert.match(annotated.notice,/未附原件/);
  assert.deepEqual(annotated.selections,[{...brief.selections[0],note:"private-note"}]);
  assert.deepEqual(store.state(),state);
  assert.deepEqual(readdirSync(project),[]);
});

test("owner terminal required, no enrollment and no new project on failure",()=>{
  const args = ["--slot","Opening scene"];
  assert.match(reject(args,{tty:false}),/interactive terminal/);
  for (const key of ["CODEX_THREAD_ID","CLAUDECODE","ANTIGRAVITY_AGENT","CAM_HOST"])
    assert.match(reject(args,{env:{[key]:"agent"}}),/interactive terminal/);
  const empty = join(root,"empty");
  mkdirSync(empty);
  const before = readdirSync(data,{recursive:true});
  reject(args,{cwd:empty});
  assert.deepEqual(readdirSync(data,{recursive:true}),before);
  assert.deepEqual(store.state().peers,[]);
});

test("missing, unknown or duplicate selections and ambiguous switches never produce partial output",async ()=>{
  choose("Valid",(await upload("Current")).id);
  for (const args of [[],["--notes"],["--slot"],["--slot","  "],["--slot","--notes"],
    ["--slot","x","--unknown"],["--slot","x","--notes","--notes"],
    ["--slot","Valid","--slot","private-missing"],
    ["--slot","Valid","--slot"," Valid "],
    ["--slot","é","--slot","e\u0301"]]) reject(args);
});

test("preserves a half-open time interval without reading or sending audio",async ()=>{
  const wav = Buffer.alloc(44+16000);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length-8,4);
  wav.write("WAVEfmt ",8);
  wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);
  wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(8000,24);
  wav.writeUInt32LE(16000,28);
  wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34);
  wav.write("data",36);
  wav.writeUInt32LE(16000,40);
  const sound = await upload("Room tone",wav,undefined,"tone.wav");
  const limit = {start:0.125,end:0.625};
  store.manage({op:"share",id:sound.id,sharing:{hosts:[],limit}});
  choose("Sound",sound.id);
  assert.deepEqual(preview(["--slot","Sound"]).selections,[
    {slot:"Sound",id:sound.id,version:1,revision:1,kind:"audio",title:sound.title,range:"seconds 0.125-0.625"},
  ]);
});

test("preserves caller order, page and line limits without disclosing hosts or identities",async ()=>{
  const log = await upload("Dialogue","one\ntwo\nthree\n");
  const pdf = await upload("Boards","%PDF-1.7\n%fixture\nstartxref\n9\n%%EOF",undefined,"board.pdf");
  const lines = {firstLine:2,lastLine:3}, page = {page:2};
  for (const [slot,item,limit] of [["分镜",pdf,page],["台词",log,lines]]) {
    store.manage({op:"share",id:item.id,sharing:{hosts:["codex"],limit}});
    choose(slot,item.id);
  }
  const who = {project,host:"codex",actor:"private-actor",session:"private-session",turn:"private-turn"};
  assert.throws(()=>store.list(who),{code:"access"});
  const [{key}] = store.state().peers;
  const state = store.manage({op:"access",key,access:{
    list:["log"],read:["log"],publish:[],decide:false,expires:Date.now()+60000,
  }});
  const brief = preview(["--slot","分镜","--slot","台词"]);
  assert.deepEqual(brief.selections,[
    {slot:"分镜",id:pdf.id,version:1,revision:1,kind:"pdf",title:pdf.title,range:"page 2"},
    {slot:"台词",id:log.id,version:1,revision:1,kind:"log",title:log.title,range:"lines 2-3"},
  ]);
  assert.doesNotMatch(JSON.stringify(brief),/private-|codex/);
  assert.deepEqual(store.state(),state);
  assert.deepEqual(store.list(who).versions.map(v=>v.id),[log.id]);
  store.manage({op:"access",key,access:null});
  assert.deepEqual(preview(["--slot","台词"]).selections,[brief.selections[1]]);
  assert.deepEqual(store.state().peers,[]);
  await assert.rejects(store.read(who,log.id),{code:"access"});
});

test("follows current decision, respects a rollback and never resurrects a cleared selection",async ()=>{
  const old = await upload("First");
  choose("Cut",old.id);
  const next = await upload("Second","next",old.asset);
  const args = ["--slot","Cut"];
  assert.equal(preview(args).selections[0].id,old.id);
  choose("Cut",next.id,1);
  assert.deepEqual(preview(args).selections,[
    {slot:"Cut",id:next.id,version:2,revision:2,kind:"log",title:"Second"},
  ]);
  choose("Cut",old.id,2);
  assert.deepEqual(preview(args).selections,[
    {slot:"Cut",id:old.id,version:1,revision:3,kind:"log",title:"First"},
  ]);
  store.manage({op:"enable",enabled:false});
  try { assert.match(reject(args),/paused/); }
  finally { store.manage({op:"enable",enabled:true}); }
  choose("Cut","",3);
  reject(args);
});

test("refuses embedded paths, email or UUID labels even with explicit notes",async ()=>{
  const item = await upload("Safe title");
  choose("Safe",item.id,0,"file=C:\\private-folder\\demo.txt");
  assert.ok(!("note" in preview(["--slot","Safe"]).selections[0]));
  reject(["--slot","Safe","--notes"]);
  for (const [i,title] of ["file=/private-folder/x","private-user@example.net","x-12345678-aaaa-aaaa-aaaa-123456789abc"].entries()) {
    choose("Hidden"+i,(await upload(title)).id);
    reject(["--slot","Hidden"+i]);
  }
});
