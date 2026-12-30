import assert from "node:assert/strict";
import test from "node:test";
import { appendFileSync, fstatSync, mkdirSync, mkdtempDisposableSync, renameSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActiveRollout } from "../plugin/src/adapters/codex/active-rollout.ts";
import { readLines } from "../plugin/src/core/jsonl.ts";

const tmp = mkdtempDisposableSync(join(tmpdir(),"cam-active-"));
const home = tmp.path;
Object.assign(process.env,{HOME:home,USERPROFILE:home,CODEX_HOME:join(home,"codex"),CAM_DATA_DIR:join(home,"data"),
  CAM_NO_ENGINE:"1", CAM_AUTO_UPDATE:"0"});
test.after(()=>tmp.remove());
const {readVerifiedThreadHistory,withHistoryCache,readSocketFork,smallOpening,knownStandaloneForStats,
  lazyImageUrls,loadVerifiedThreadIndex,verifiedImages} = await import("../plugin/src/adapters/codex/thread-index.ts");
const closed = fd => assert.throws(()=>fstatSync(fd),{code:"EBADF"});

test("append reads keep exact byte boundaries and the borrowing caller cannot consume or close the handle", t=>{
  const file=join(home,"partial"), active=new ActiveRollout();
  t.after(()=>active.close());
  writeFileSync(file,"一\ntw");
  const fd=active.borrow(file,statSync(file));
  const lines=[];
  const add=(line,offset)=>lines.push([line.toString(),offset]);
  const through=readLines(fd,0,statSync(file).size,add);
  assert.equal(through,4);
  appendFileSync(file,"o\n");
  assert.equal(active.borrow(file,statSync(file)),fd);
  assert.throws(()=>readLines(fd,through,8,()=>{throw Error("caller");}),/caller/);
  assert.equal(readLines(fd,through,8,add),8);
  assert.deepEqual(lines,[["一",0],["two",4]]);
  active.close();
  closed(fd);
  assert.equal(active.borrow(file,statSync(file)),undefined);
});

test("a file replacement cannot silently reuse a previous descriptor at the same path", t=>{
  const file=join(home,"replacement"), active=new ActiveRollout();
  t.after(()=>active.close());
  writeFileSync(file,"old\n");
  const fd=active.borrow(file,statSync(file));
  renameSync(file,file+".previous");
  writeFileSync(file,"new\n");
  assert.equal(active.borrow(file,statSync(file)),undefined);
  closed(fd);
  const fresh=active.borrow(file,statSync(file));
  readLines(fresh,0,4,line=>assert.equal(line.toString(),"new"));
});

test("a reconnect can reuse only the same large page, with one owner and a bounded idle lifetime", t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const key=randomUUID(), file=join(home,"reconnect");
  writeFileSync(file,"first");
  truncateSync(file,4*1024**2);
  const first=ActiveRollout.forSession(home,key), fd=first.borrow(file,statSync(file));
  first.close();
  assert.equal(first.forCheck(file),undefined);
  assert.equal(ActiveRollout.forSession(home,randomUUID()).forCheck(file),undefined);
  assert.equal(ActiveRollout.forSession(home+"-other",key).forCheck(file),undefined);
  const second=ActiveRollout.forSession(home,key);
  first.close();
  assert.equal(second.forCheck(file),fd);
  assert.equal(ActiveRollout.forSession(home,key).forCheck(file),undefined);
  second.close();
  t.mock.timers.tick(15001);
  closed(fd);
  assert.equal(ActiveRollout.forSession(home,key).forCheck(file),undefined);
  const third=ActiveRollout.forSession(home,key);
  const changed=third.borrow(file,statSync(file));
  third.close();
  renameSync(file,file+".prior");
  writeFileSync(file,"other");
  const fourth=ActiveRollout.forSession(home,key);
  assert.equal(fourth.forCheck(file),undefined);
  closed(changed);
  const small=fourth.borrow(file,statSync(file));
  fourth.close();
  closed(small);
});

test("idle handles expire, and a saturated set falls back to ordinary path reads", t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const file=join(home,"capacity");
  writeFileSync(file,"ok\n");
  const active=Array.from({length:9},()=>new ActiveRollout());
  t.after(()=>active.forEach(lease=>lease.close()));
  const fds=active.map(lease=>lease.borrow(file,statSync(file)));
  assert.equal(fds[8],undefined);
  assert.equal(new Set(fds.slice(0,8)).size,8);
  t.mock.timers.tick(15_001);
  for (const fd of fds.slice(0,8)) closed(fd);
  assert.equal(typeof active[8].borrow(file,statSync(file)),"number");
});

test("a worker descriptor spans a slow tool and still expires and checks the current file",t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const file=join(home,"slow-tool"), active=new ActiveRollout("worker");
  t.after(()=>active.close());
  writeFileSync(file,"first");
  const fd=active.borrow(file,statSync(file));
  t.mock.timers.tick(30_000);
  appendFileSync(file,"second");
  assert.equal(active.forCheck(file),fd);
  renameSync(file,file+".old");
  writeFileSync(file,"replacement");
  assert.equal(active.forCheck(file),undefined);
  closed(fd);
  const next=active.borrow(file,statSync(file));
  t.mock.timers.tick(120_001);
  closed(next);
});

test("same-path truncate and regrow cannot extend a stale append boundary",t=>{
  const dir=join(home,"codex/sessions"), thread=randomUUID(), page=new ActiveRollout();
  t.after(()=>page.close());
  mkdirSync(dir,{recursive:true});
  const file=join(dir,"rollout-2026-01-02T00-00-00-"+thread+".jsonl");
  const row=(type,payload)=>JSON.stringify({type,payload})+"\n";
  const head=row("session_meta",{id:thread,source:"cli"});
  const item=text=>row("response_item",{type:"message",role:"user",content:[{type:"input_text",text}]});
  const read=()=>withHistoryCache(()=>readVerifiedThreadHistory(dir,thread),page);
  writeFileSync(file,head+item("one"));
  const start=read();
  appendFileSync(file,item("two"));
  const current=read();
  assert.equal(current[0],start[0]);
  assert.equal(current.length,3);
  writeFileSync(file,head+item("new")+item("six")+item("seven"));
  const changed=read();
  assert.notEqual(current[0],changed[0]);
  assert.deepEqual(changed.slice(1).map(r=>r.payload.content[0].text),["new","six","seven"]);
});

test("large initial scan and append share a handle but never trust changed media", t=>{
  const dir=join(home,"large/sessions"), thread=randomUUID(), page=new ActiveRollout();
  t.after(()=>page.close());
  mkdirSync(dir,{recursive:true});
  const file=join(dir,"rollout-2026-01-02T00-00-00-"+thread+".jsonl");
  const row=(type,payload)=>JSON.stringify({type,payload})+"\n";
  const head=row("session_meta",{id:thread,source:"cli"});
  const event=row("event_msg",{type:"task_started",turn_id:"a"});
  const data="A".repeat(4*1024*1024);
  const body=base64=>head+event+row("response_item",{type:"message",role:"user",id:"photo",
    content:[{type:"input_image",image_url:"data:image/jpeg;base64,"+base64}]});
  writeFileSync(file,body(data));
  assert.equal(knownStandaloneForStats(thread),false);
  const index=withHistoryCache(()=>{
    const fresh=loadVerifiedThreadIndex(dir,thread);
    assert.equal(knownStandaloneForStats(thread),true);
    assert.equal(knownStandaloneForStats(randomUUID()),false);
    return fresh;
  },page);
  const fd=page.forCheck(file);
  assert.equal(typeof fd,"number");
  appendFileSync(file,row("event_msg",{type:"token_count"}));
  const image=index.images[0];
  withHistoryCache(()=>{
    const reader=lazyImageUrls(dir,thread).get(image.contentId);
    assert.equal(page.forCheck(file),fd);
    assert.ok(reader().endsWith(data));
    assert.ok(verifiedImages(index).available(image));
    // Same bytes at each end, same file, different bytes in the middle.
    writeFileSync(file,body(data.slice(0,8192)+"B"+data.slice(8193)));
    assert.throws(()=>reader(),/rollout image changed/);
    assert.ok(!verifiedImages(index).available(image));
    assert.equal(verifiedImages(index).data(image),null);
    renameSync(file,file+".old");
    writeFileSync(file,body(data.slice(0,-1)+"C"));
    assert.throws(()=>reader());
    closed(fd);
  },page);
});

test("socket probes never expand archives, follow additional segments or scan beyond the two-page budget",()=>{
  const dir=join(home,"fork"), day=new Date().toISOString().slice(0,10);
  const anchor=join(dir,...day.split("-"));
  mkdirSync(anchor,{recursive:true});
  const thread=randomUUID(), parent=randomUUID();
  const path=id=>join(anchor,"rollout-"+day+"T01-00-00-"+id+".jsonl");
  const row=(type,payload)=>JSON.stringify({type,payload})+"\n";
  const head=row("session_meta",{id:parent,source:"cli"});
  writeFileSync(path(parent),head+row("response_item",{type:"message",role:"user",content:"excluded"}));
  writeFileSync(path(thread),row("session_meta",{id:thread,forked_from_id:parent,
    history_base:{thread_id:parent,end_byte_offset:Buffer.byteLength(head)}}));
  const read=()=>readSocketFork(dir,thread,parent);
  assert.equal(read().length,2);
  const size=statSync(path(parent)).size;
  truncateSync(path(parent),25*1024**2);
  assert.throws(read,/large fork/);
  truncateSync(path(parent),size);
  assert.equal(read().length,2);
  renameSync(path(parent),path(parent)+".zst");
  assert.throws(read,{code:"ENOENT"});
  renameSync(path(parent)+".zst",path(parent));
  appendFileSync(path(thread),'{"type":');
  assert.throws(read,/unverified child/);
  appendFileSync(path(thread),'"event_msg","payload":{"type":"token_count"}}\n');
  assert.equal(read().length,3);
  writeFileSync(path(thread+"_"+randomUUID()),"bad");
  assert.throws(read,/paginated fork/);
});

test("bounded opening requests still require exact history and safe image dimensions",async ()=>{
  const dir=join(home,"cold"), thread=randomUUID(), turn=randomUUID();
  mkdirSync(dir);
  const file=join(dir,"rollout-2026-01-02T00-00-00-"+thread+".jsonl");
  const row=(type,payload)=>JSON.stringify({type,payload})+"\n";
  const user={type:"message",role:"user",content:[{type:"input_text",text:"ok"}]};
  const media={...user,content:[{type:"input_image",image_url:"data:image/png;base64,YQ=="}]};
  const open=extra=>row("session_meta",{id:thread,source:"cli",...extra})+
    row("event_msg",{type:"task_started",turn_id:turn})+row("response_item",user);
  const short=(query=user)=>smallOpening(dir,thread,turn,[query]);
  writeFileSync(file,open());
  assert.equal(short(),true);
  assert.equal(short(media),false);
  assert.equal(short({type:"function_call_output",output:"ok"}),false);
  assert.equal(smallOpening(dir,thread,randomUUID(),[user]),false);
  const call={type:"function_call",name:"check",call_id:"t",arguments:"{}"};
  const result={type:"function_call_output",call_id:"t",output:"complete"};
  appendFileSync(file,row("response_item",call)+row("response_item",result));
  assert.ok(smallOpening(dir,thread,turn,[user,call,result]));
  for (const change of [{call_id:"x"},{output:"different"},{output:[media]},{extra:"unknown"}])
    assert.equal(smallOpening(dir,thread,turn,[user,call,{...result,...change}]),false);
  assert.equal(smallOpening(dir,thread,turn,[user,result,call]),false);
  assert.equal(smallOpening(dir,thread,turn,[user,call]),false);
  const {encodePngRgba}=await import("../plugin/src/core/thumbnail.ts");
  for (const side of [128,512]) {
    const png=encodePngRgba(side,side,Buffer.alloc(side*side*4));
    const photo={...user,content:[{type:"input_image",image_url:"data:image/png;base64,"+png.toString("base64")}]};
    writeFileSync(file,open().replace(row("response_item",user),row("response_item",photo)));
    assert.equal(short(photo),side===128);
    assert.equal(short(),false);
    appendFileSync(file,row("event_msg",{type:"task_complete",turn_id:turn})+
      row("event_msg",{type:"task_started",turn_id:"next"})+row("response_item",user));
    assert.equal(smallOpening(dir,thread,"next",[photo,user]),side===128);
    assert.equal(smallOpening(dir,thread,"next",[photo,photo]),false);
    assert.equal(smallOpening(dir,thread,"next",[user,photo]),false);
  }
  for (const extra of [{forked_from_id:randomUUID()},{history_base:{thread_id:thread}},{source:"exec"},{parent_thread_id:randomUUID()}]) {
    writeFileSync(file,open(extra));
    assert.equal(short(),false);
  }
  for (const suffix of [row("compacted",{}),row("response_item",media),row("event_msg",{type:"task_complete"}),
    "broken", " ".repeat(257*1024)]) {
    writeFileSync(file,open()+suffix);
    assert.equal(short(),false);
  }
});
