// In-memory transport only. Exercise the real decoder, worker and final veto.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { after, test } from "node:test";

const temp=mkdtempDisposableSync(join(tmpdir(),"cam-ws-opening-"));
after(()=>temp.remove());
const home=temp.path;
Object.assign(process.env,{HOME:home,USERPROFILE:home,CAM_DATA_DIR:join(home,"data"),
  CODEX_HOME:join(home,"codex"),CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0"});
delete process.env.CAM_MAX_BODY_MIB;
const {WsDecoder,wsFrame}=await import("../plugin/src/core/engine/ws-frames.ts");
const {writeSelection}=await import("../plugin/src/core/selection.ts");
const {ForkChannel}=await import("../plugin/src/adapters/codex/fork-channel.ts");
const {manageSocket}=await import("../plugin/src/adapters/codex/ws.ts");
const MiB=1024**2;

test("a larger first message never increases the next message budget in the same read",async()=>{
  for (const deflate of [false,true]) {
    const options={masked:true,deflate,maxBytes:1024};
    const frame=wsFrame(1,Buffer.alloc(2048,65),options);
    const decoder=new WsDecoder(options);
    await decoder.pushAsync(frame.subarray(0,5),2048);
    const first=await decoder.pushAsync(frame.subarray(5),2048);
    assert.equal(first[0].data.length,2048);
    await assert.rejects(decoder.pushAsync(frame));
    await assert.rejects(new WsDecoder(options).pushAsync(Buffer.concat([frame,frame]),2048));
    const small=wsFrame(1,Buffer.alloc(768,65),options);
    const ping=wsFrame(9,Buffer.from("hi"),{masked:true,deflate:false});
    const combined=Buffer.concat([small,ping,small]);
    await assert.rejects(new WsDecoder(options).pushAsync(combined,2048,true),/concurrent/);
    const single=await new WsDecoder(options).pushAsync(Buffer.concat([ping,small]),2048,true);
    assert.deepEqual(single.map(m=>m.opcode),[9,1]);
  }
});

test("a compacted fork can prewarm, shrink an oversized history once and send only a tool receipt", {timeout:30_000},async t=>{
  const sessionsDir=join(home,"sessions"),dir=join(home,"selection");
  mkdirSync(sessionsDir);
  const parent=randomUUID(),threadId=randomUUID(),turn=randomUUID();
  const file=id=>join(sessionsDir,"rollout-2026-01-02T00-00-00-"+id+".jsonl");
  const append=(type,payload,id=threadId)=>appendFileSync(file(id),JSON.stringify({type,payload})+"\n");
  const marker={type:"compaction",id:"marker",encrypted_content:"opaque"};
  append("session_meta",{id:parent,source:"cli"},parent);
  append("compacted",{replacement_history:[marker]},parent);
  append("session_meta",{id:threadId,source:"cli",forked_from_id:parent,
    history_base:{thread_id:parent,end_byte_offset:statSync(file(parent)).size,end_ordinal_exclusive:2}});
  const start=turn_id=>{
    append("event_msg",{type:"task_started",turn_id});
    append("turn_context",{turn_id,disabled_plugin_ids:[]});
  };
  start("old");
  const input=[marker];
  for (let i=0;i<9;i++) {
    const item={type:"message",role:"user",id:"upload-"+i,content:[{
      type:"input_image",image_url:"data:image/jpeg;base64,"+String.fromCharCode(65+i).repeat(4*MiB)}]};
    append("response_item",item);
    input.push(item);
  }
  append("event_msg",{type:"task_complete",turn_id:"old"});
  start(turn);
  const prompt={type:"message",role:"user",id:"ask",content:[{type:"input_text",text:"next"}]};
  append("response_item",prompt);
  input.push(prompt);
  writeSelection({threadId,unchecked:{},auto:true,inheritedFrom:parent,autoSince:new Date(0).toISOString()},dir);
  const header=turn_id=>({thread_id:threadId,turn_id,forked_from_thread_id:parent,
    history_initialization:"warm_fork",request_kind:turn_id?"turn":"prewarm",forked_from_ordinal_exclusive:2});
  const workerFork=new ForkChannel({threadId,sessionsDir,dir,parent,header:header(""),multiTurn:true});
  t.after(()=>workerFork.close());
  await workerFork.open();
  const writes=[],logs=new EventEmitter();
  const client=new Duplex({read(){},write(_,__,done){done();}});
  const server=new Duplex({read(){},write(chunk,_,done){writes.push(chunk);done();}});
  t.after(()=>{client.destroy();server.destroy();});
  manageSocket(client,server,Buffer.alloc(0),{threadId,sessionsDir,dir,workerFork,
    key:"dGhlIHNhbXBsZSBub25jZQ==",offer:"permessage-deflate",fallback(){},log:row=>logs.emit("row",row)});
  server.push(Buffer.from("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"+
    "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\nSec-WebSocket-Extensions: permessage-deflate\r\n\r\n"));
  const send=async(turn_id,input,previous_response_id)=>{
    const payload={type:"response.create",model:"offline",input,previous_response_id,
      client_metadata:{thread_id:threadId,turn_id,"x-codex-turn-metadata":JSON.stringify(header(turn_id))},
      ...(!turn_id?{generate:false}:{})};
    const next=once(logs,"row");
    const frame=wsFrame(1,Buffer.from(JSON.stringify(payload)),{masked:true,deflate:true});
    client.push(frame.subarray(0,9));
    client.push(frame.subarray(9));
    return (await next)[0];
  };
  const complete=(id,output)=>server.push(wsFrame(1,Buffer.from(JSON.stringify({
    type:"response.completed",response:{id,status:"completed",output}})),{masked:false}));
  assert.equal((await send("",[])).frame,"warmup");
  complete("warm",[]);
  const first=await send(turn,input,"warm");
  assert.equal(first.delta,false,JSON.stringify(first));
  assert.ok(first.decodedBytes>32*MiB && first.rewrite.decodedAfter<32*MiB);
  assert.equal(first.wireImages,0);
  const call={type:"function_call",call_id:"c",name:"tool",arguments:"{}"};
  const receipt={type:"function_call_output",call_id:"c",output:"done"};
  complete("r1",[call]);
  append("response_item",call);
  append("response_item",receipt);
  const second=await send(turn,[receipt],"r1");
  assert.equal(second.delta,true);
  const decoder=new WsDecoder({masked:true,deflate:true,maxBytes:32*MiB});
  const sent=writes.flatMap(chunk=>decoder.push(chunk)).map(m=>JSON.parse(m.data));
  assert.equal(sent.length,3);
  assert.equal(sent[1].previous_response_id,"warm");
  assert.doesNotMatch(JSON.stringify(sent[1]),/data:image/);
  assert.equal(sent[2].previous_response_id,"r1");
  assert.deepEqual(sent[2].input,[receipt]);
  assert.ok(second.requestBytes<2048 && second.upBytes<2048);
  // The next data header alone must fail, before accepting any payload.
  const tooLarge=Buffer.alloc(14);
  tooLarge[0]=0x81;
  tooLarge[1]=0xff;
  tooLarge.writeBigUInt64BE(BigInt(32*MiB+1),2);
  const blocked=once(logs,"row");
  client.push(tooLarge);
  assert.equal((await blocked)[0].frame,"fallback");
  assert.equal(writes.length,3);
});
