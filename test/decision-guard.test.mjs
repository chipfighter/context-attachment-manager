import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const temp = mkdtempDisposableSync(join(tmpdir(),"cam-decision-"));
const root = realpathSync.native(temp.path), project = join(root,"project"), home = join(root,"home");
const data = join(root,"data"), isolated = {HOME:home,USERPROFILE:home,CODEX_HOME:join(home,"codex"),CAM_DATA_DIR:data};
const previous = new Map(Object.keys(isolated).map(key=>[key,process.env[key]]));
let owner, reader;
const who = {project,host:"codex",actor:"author",session:"session",turn:"first"};
const audio = {...who,host:"antigravity",call:"abcdef01".repeat(4)};
const sdk = {...who,host:"sdk"};
const hosts = ["codex","claude","antigravity","sdk"];
const readAccess = {list:["audio","log"],read:["audio","log"],publish:[],decide:false,expires:Date.now()+300000};
function enroll(identity,access=readAccess) {
  assert.throws(()=>reader.list(identity),{code:"access"});
  const {key} = owner.state().peers.find(peer=>peer.fingerprint===reader.fingerprint(identity));
  owner.manage({op:"access",key,access});
  return key;
}
before(async ()=>{
  Object.assign(process.env,isolated);
  for (const dir of [home,isolated.CODEX_HOME,project]) mkdirSync(dir,{mode:0o700});
  const {ProjectStore} = await import("../plugin/src/core/project/store.ts");
  owner = new ProjectStore(data,project,true);
  reader = new ProjectStore(data,project);
  for (const peer of [who,audio,sdk]) enroll(peer);
});
after(()=>{
  reader?.close();
  owner?.close();
  for (const [key,value] of previous) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  temp.remove();
});

async function version(content,{limit,name="file.txt",asset}={}) {
  async function* body() { yield Buffer.from(content); }
  const item = await owner.upload(name,body(),{asset});
  owner.manage({op:"share",id:item.id,sharing:{hosts,limit}});
  return item;
}
function choose(slot,id,base=0,note) {
  owner.manage({op:"decide",slot,id,base,note});
  return {slot,revision:base+1};
}
const conflict = {code:"conflict",message:"Selection no longer matches. Check the current project selections."};

test("exact version and revision required after editing, clearing or returning to the old version",async ()=>{
  const first = await version("first");
  const second = await version("second",{asset:first.asset});
  const slot = "Active draft";
  const initial = choose(slot,first.id);
  const read = (item,view)=>reader.read(who,item.id,view);
  assert.equal((await read(first,initial)).parts[0].text,"first");
  await assert.rejects(read(second,initial),conflict);
  await assert.rejects(read(first,{...initial,slot:"Missing"}),conflict);
  const changed = choose(slot,second.id,1);
  await assert.rejects(read(first,initial),conflict);
  await assert.rejects(read(first,changed),conflict);
  assert.equal((await read(second,changed)).parts[0].text,"second");
  const restored = choose(slot,first.id,2);
  await assert.rejects(read(first,initial),conflict);
  assert.equal((await read(first,restored)).parts[0].text,"first");
  choose(slot,first.id,3,"private note");
  await assert.rejects(read(first,restored),conflict);
  choose(slot,"",4);
  await assert.rejects(read(first,{slot,revision:5}),conflict);
  assert.equal((await read(first,{})).parts[0].text,"first");
});

test("invalid combinations cannot become unguarded requests or leak into panel and SDK views",async ()=>{
  const {id} = await version("input");
  const guard = choose("Cover",id);
  const invalid = {code:"invalid"};
  for (const bad of [
    {slot:"Cover"},{revision:1},{slot:undefined,revision:undefined},{slot:1,revision:1},
    {range:"page 1"},{...guard,range:0},{...guard,range:""},{...guard,range:undefined},
    ...[""," "," Cover","Cover ","A\nB","/tmp/test","e\u0301","x".repeat(61)].map(slot=>({...guard,slot})),
    ...[0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,"1",true,null,{},[]].map(revision=>({...guard,revision})),
    {...guard,actor:"other"},{...guard,project},{...guard,page:1},
    Object.assign([],guard),Object.create(guard),Object.assign(Object.create({actor:"other"}),guard),
  ]) await assert.rejects(reader.read(who,id,bad),invalid);
  await assert.rejects(reader.read(who,undefined,guard),invalid);
  await assert.rejects(owner.preview(id,guard),invalid);
  await assert.rejects(owner.preview(id,guard,true),invalid);
  await assert.rejects(reader.read(sdk,id,guard),invalid);
  assert.equal((await reader.read(sdk,id)).parts[0].text,"input");
  assert.equal((await owner.preview(id)).parts[0].text,"input");
});

test("authorize identity, version and exact range before checking a selection",async ()=>{
  const {id} = await version("private\nallowed\nhidden\n",{limit:{firstLine:2,lastLine:2}});
  const valid = {...choose("Limited",id),range:"lines 2-2"}, stale = {...valid,revision:2};
  const observer = {...who,actor:"observer"};
  const access = {code:"access"};
  await assert.rejects(reader.read(observer,id,stale),access);
  enroll(observer,{...readAccess,read:[]});
  for (const guard of [valid,stale,{...valid,slot:"Unknown"}]) {
    await assert.rejects(reader.read(observer,id,guard),access);
    await assert.rejects(reader.read(who,id,{...guard,firstLine:1}),access);
    await assert.rejects(reader.read(who,id,{...guard,lastLine:3}),access);
    await assert.rejects(reader.read(who,id,{...guard,format:"original"}),access);
  }
  assert.equal((await reader.read(who,id,valid)).parts[0].text,"allowed\n");
  owner.manage({op:"share",id,sharing:{hosts:[]}});
  await assert.rejects(reader.read(who,id,valid),access);
  await assert.rejects(reader.read(who,id,stale),access);
  assert.throws(()=>reader.audioProof(audio,id,stale),access);
});

test("second connection changes a decision or revokes a grant while media is in flight",async ()=>{
  const {id} = await version("pending"), other = await version("replacement");
  const slot = "Pending", view = choose(slot,id);
  // read() resolves its initial grant synchronously and then awaits the file.
  const pending = reader.read(who,id,view);
  choose(slot,other.id,1);
  const latest = choose(slot,id,2);
  view.revision = latest.revision;
  await assert.rejects(pending,conflict);
  const participant = {...who,host:"claude"};
  const key = enroll(participant);
  const withdrawn = reader.read(participant,id,latest);
  owner.manage({op:"access",key,access:null});
  choose(slot,"",3);
  await assert.rejects(withdrawn,{code:"access"});
  const current = choose(slot,id,4);
  const changedRange = reader.read(who,id,current);
  owner.manage({op:"share",id,sharing:{hosts,limit:{firstLine:1,lastLine:1}}});
  await assert.rejects(changedRange,conflict);
});

test("paging preserves the same guard without extending the approved slice",async ()=>{
  const {id} = await version(Array.from({length:204},(_,i)=>String(i+1)+"\n").join(""),
    {limit:{firstLine:2,lastLine:202}});
  const view = {...choose("Long log",id),range:"lines 2-202"};
  const page = await reader.read(who,id,view);
  assert.deepEqual(page.next,{firstLine:202,...view});
  assert.equal((await reader.read(who,id,page.next)).parts[0].text,"202\n");
  owner.manage({op:"share",id,sharing:{hosts,limit:{firstLine:2,lastLine:204}}});
  await assert.rejects(reader.read(who,id,page.next),conflict);
  const refreshed = {...page.next,range:"lines 2-204"};
  assert.equal((await reader.read(who,id,refreshed)).parts[0].text,"202\n203\n204\n");
  choose(view.slot,"",1);
  await assert.rejects(reader.read(who,id,refreshed),conflict);
});

test("a changed or dropped slice never silently moves a selection to other lines",async ()=>{
  const {id} = await version("one\ntwo\nthree\n",{limit:{firstLine:2,lastLine:2}});
  const base = choose("Range",id), view = {...base,range:"lines 2-2"};
  await assert.rejects(reader.read(who,id,base),conflict);
  assert.equal((await reader.read(who,id,view)).parts[0].text,"two\n");
  owner.manage({op:"share",id,sharing:{hosts,limit:{firstLine:3,lastLine:3}}});
  await assert.rejects(reader.read(who,id,view),conflict);
  owner.manage({op:"share",id,sharing:{hosts}});
  await assert.rejects(reader.read(who,id,view),conflict);
  assert.equal((await reader.read(who,id,base)).parts[0].text,"one\ntwo\nthree\n");
});

test("switching selection names or omitting the check cannot reset the repeat-read limit",async ()=>{
  const {id} = await version("same");
  const views = [choose("First alias",id),{},choose("Second alias",id),choose("Third alias",id)];
  const caller = {...who,turn:"comparison"};
  for (const view of views.slice(0,3))
    assert.equal((await reader.read(caller,id,view)).parts[0].text,"same");
  assert.equal((await reader.read(caller,id,views[3])).repeated,true);
  assert.equal((await reader.read({...caller,turn:"later"},id,views[3])).parts[0].text,"same");
});

test("audio proof binds the decision, and retry or pagination validates the same selection",async ()=>{
  const pcm = Buffer.alloc(44+16000*16);
  pcm.write("RIFF");
  pcm.writeUInt32LE(pcm.length-8,4);
  pcm.write("WAVEfmt ",8);
  pcm.writeUInt32LE(16,16);
  pcm.writeUInt16LE(1,20);
  pcm.writeUInt16LE(1,22);
  pcm.writeUInt32LE(8000,24);
  pcm.writeUInt32LE(16000,28);
  pcm.writeUInt16LE(2,32);
  pcm.writeUInt16LE(16,34);
  pcm.write("data",36);
  pcm.writeUInt32LE(pcm.length-44,40);
  const {id} = await version(pcm,{name:"clip.wav",limit:{start:0.25,end:15.75}});
  const range = "seconds 0.25-15.75";
  const first = {...choose("Voice",id),range}, alternate = {...choose("Alternate",id),range};
  const proof = view=>reader.audioProof(audio,id,view);
  const issued = proof(first), plain = proof({});
  assert.notEqual(issued,plain);
  assert.notEqual(issued,proof(alternate));
  assert.throws(()=>proof({slot:"Voice"}),{code:"invalid"});
  assert.throws(()=>proof({...first,start:0}),{code:"access"});
  const clip = await reader.read(audio,id,first);
  assert.equal(clip.parts[0].type,"audio");
  assert.equal(clip.media.start,0.25);
  assert.equal(clip.media.end,15.25);
  assert.deepEqual(clip.next,{start:15.25,...first});
  assert.deepEqual(await reader.read(audio,id,first),clip);
  assert.equal(proof(first),issued);
  const next = {...choose(first.slot,id,1,"changed"),range};
  assert.throws(()=>proof(first),conflict);
  await assert.rejects(reader.read(audio,id,clip.next),conflict);
  assert.notEqual(proof(next),issued);
  assert.equal(proof({}),plain);
});
