// Small synthetic limits exercise the actual POST worker without allocating
// hundreds of MB. Only the proxy can enable this path in production.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Worker, isMainThread, workerData } from "node:worker_threads";

const tmp=isMainThread ? mkdtempDisposableSync(join(tmpdir(),"cam-post-")) : undefined;
if (tmp) after(()=>tmp.remove());
const root=tmp?.path ?? workerData.root;
Object.assign(process.env,{HOME:root,USERPROFILE:root,CAM_DATA_DIR:join(root,"data"),CODEX_HOME:join(root,"codex"),
  CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0"});
const {checkForkPost,largeForkPost,initialForkUrls}=await import("../plugin/src/adapters/codex/fork-http.ts");
const {codexRequestReader}=await import("../plugin/src/adapters/codex/request-reader.ts");
const {requestIndex}=await import("../plugin/src/adapters/codex/request-index.ts");
const {readVerifiedThreadHistory}=await import("../plugin/src/adapters/codex/thread-index.ts");
const {writeSelection}=await import("../plugin/src/core/selection.ts");
const {sendUpstream}=await import("../plugin/src/core/engine/upstream.ts");

function fixture(stale=false,compacted=false) {
  const thread=randomUUID(), parent=randomUUID(), turn=randomUUID();
  const sessions=join(root,thread,"sessions"), dir=join(root,thread,"selection");
  mkdirSync(sessions,{recursive:true});
  const file=id=>join(sessions,"rollout-2026-12-01T00-00-00-"+id+".jsonl");
  const a=file(parent), b=file(thread);
  const row=(type,payload)=>JSON.stringify({type,payload})+"\n";
  const text=text=>({type:"input_text",text});
  const image={type:"input_image",image_url:"data:image/jpeg;base64,"+"A".repeat(65536)};
  const msg={type:"message",role:"user",id:"old",content:[text("old"),image]};
  const ask={type:"message",role:"user",id:"new",content:[text("new")]};
  if(stale) {
    ask.content.push(image);
    ask.internal_chat_message_metadata_passthrough={turn_id:"old"};
  }
  const start=id=>row("event_msg",{type:"task_started",turn_id:id})+row("turn_context",{turn_id:id,disabled_plugin_ids:[]});
  writeFileSync(a,row("session_meta",{id:parent,source:"cli"})+start("old")+row("response_item",msg)+
    row("event_msg",{type:"task_complete",turn_id:"old"}));
  const marker={type:"compaction",id:"summary",encrypted_content:"snapshot"};
  if(compacted) {
    appendFileSync(a,row("compacted",{replacement_history:[msg,marker]}));
    ask.content.push({type:"input_image",image_url:"data:image/jpeg;base64,"+"B".repeat(8192)});
  }
  const cut={thread_id:parent,end_byte_offset:statSync(a).size,end_ordinal_exclusive:compacted?6:5};
  appendFileSync(a,row("response_item",{...msg,id:"outside"}));
  writeFileSync(b,row("session_meta",{id:thread,source:"cli",history_base:cut,forked_from_id:parent})+
    start(turn)+row("response_item",ask));
  const select=auto=>writeSelection({threadId:thread,auto,autoSince:"2026-01-01T00:00:00Z",unchecked:{}},dir);
  select(true);
  const header={thread_id:thread,turn_id:turn,forked_from_thread_id:parent};
  const work={thread,fork:parent,turn,sessions,dir,forkHeader:JSON.stringify(header),historyLimit:65536,
    limit:32768,native:false,resumeGroups:false,path:"/responses"};
  const read=(items=compacted?[msg,marker,ask]:[msg,ask],from=parent)=>{
    const reader=codexRequestReader(sessions,thread,from,true,true,()=>initialForkUrls(work));
    reader.write(Buffer.from(JSON.stringify({input:items})));
    const {json}=reader.finish();
    const check=reader.check(json.input,32768);
    return {json,check};
  };
  const run=(input,props={})=>{
    const {json,check}=read(input);
    return largeForkPost({...work,...props},json,check);
  };
  const confirm=proof=>checkForkPost(proof,sessions,dir,thread,parent);
  const revoke=()=>appendFileSync(b,row("turn_context",{turn_id:turn,disabled_plugin_ids:["codex-attachment-manager"]}));
  const resume=(change={})=>{
    const id=randomUUID();
    appendFileSync(b,row("event_msg",{type:"task_complete",turn_id:turn,error:"failed"})+
      row("event_msg",{type:"task_started",turn_id:id,turn_attribution:{turn_id:id,turn_trigger:"resume_interrupted_task"}})+
      row("turn_context",{turn_id:id,disabled_plugin_ids:[],...change}));
    return {turn:id,forkHeader:JSON.stringify({...header,turn_id:id,turn_trigger:"resume_interrupted_task"})};
  };
  return {work,header,msg,ask,marker,read,run,confirm,revoke,select,resume};
}

if(isMainThread) {
  test("a streamed fork requires a complete current proof even when history is cached",async()=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{root}});
    assert.deepEqual(await once(worker,"exit"),[0]);
  });
  test("a final veto after connecting writes zero bytes and does not retry",async()=>{
    let attempts=0, bytes=0;
    const server=net.createServer(socket=>socket.on("data",data=>{bytes+=data.length;}));
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    try {
      const target={host:"127.0.0.1",port:server.address().port,secure:false,via:null};
      const out={method:"POST",path:"/responses",headers:{},body:Buffer.from("blocked"),
        beforeSend(){attempts++;throw Error("revoked");}};
      await assert.rejects(sendUpstream(target,out,AbortSignal.timeout(3000)),/revoked/);
    } finally { server.close(); await once(server,"close"); }
    assert.equal(attempts,1);
    assert.equal(bytes,0);
  });
} else {
  const f=fixture();
  const {raw,forkProof}=f.run();
  assert.match(raw.toString(),/IMG-001/);
  assert.doesNotMatch(raw.toString(),/outside|data:image/);
  f.confirm(forkProof);
  assert.throws(()=>f.run([f.ask,f.msg]));
  assert.throws(()=>f.run([f.msg,{...f.ask,id:"wrong"}]));
  assert.throws(()=>f.run(undefined,{forkHeader:JSON.stringify({...f.header,session_id:randomUUID()})}));
  assert.throws(()=>f.run(undefined,{forkHeader:JSON.stringify({...f.header,forked_from_ordinal_exclusive:6})}));
  assert.throws(()=>f.run(undefined,{limit:1}));
  assert.throws(()=>f.run(undefined,{historyLimit:0}));
  const {sessions,thread,turn}=f.work;
  const {json,check}=f.read(undefined,null);
  const index=requestIndex(thread,readVerifiedThreadHistory(sessions,thread),json.input,turn);
  assert.throws(()=>check.verify(index,index.images,[index.images[0]],[]));
  f.select(false);
  assert.throws(()=>f.confirm(forkProof));
  assert.throws(()=>f.run());
  f.select(true);
  f.revoke();
  assert.throws(()=>f.confirm(forkProof));
  assert.throws(()=>f.run());
  assert.throws(()=>fixture(true).run());
  const c=fixture(false,true);
  const compact=c.run();
  assert.deepEqual(compact.report.replaced.map(x=>x.id),["IMG-001"]);
  assert.deepEqual(JSON.parse(compact.raw).input.flatMap(item=>
    item.content?.filter?.(p=>p.type==="input_image")??[]),[c.ask.content[1]]);
  c.confirm(compact.forkProof);
  assert.throws(()=>c.run([c.msg,c.marker,{...c.ask,content:c.msg.content}]));
  assert.throws(()=>c.run([c.msg,{...c.marker,encrypted_content:"other"},c.ask]));
  assert.throws(()=>c.run(undefined,{limit:4096}));
  c.revoke();
  assert.throws(()=>c.confirm(compact.forkProof));
  assert.throws(()=>c.run());
  for (const extra of [{},{disabled_plugin_ids:["codex-attachment-manager"]},{model:"different"}]) {
    const retry=fixture(false,true);
    const props=retry.resume(extra);
    if (Object.keys(extra).length) assert.throws(()=>retry.run(undefined,props));
    else {
      const result=retry.run(undefined,props);
      retry.confirm(result.forkProof);
      assert.ok(result.raw.toString().includes(retry.ask.content[1].image_url));
      retry.select(false);
      assert.throws(()=>retry.confirm(result.forkProof));
    }
  }
}
