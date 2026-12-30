// Synthetic WS messages only. Compare the same post-compaction sequence
// with and without the adapter. A host reset is forced at each cut. If the
// adapter closes the connection, the next input is a full replay. A refusal
// is a failure, never counted as a successful delta. No provider or CLI.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, statSync } from "node:fs";
import { join } from "node:path";
import { source } from "./loopback-http.mjs";

const dir = join(import.meta.dirname, "../local/rebuild-trial");
mkdirSync(dir,{recursive:true});
using temp = mkdtempDisposableSync(join(dir,"ws-"));
const home = temp.path;
Object.assign(process.env, { HOME:home, USERPROFILE:home, TEMP:home, TMP:home, LOCALAPPDATA:home, APPDATA:home,
  CODEX_HOME:join(home,"codex"), CAM_DATA_DIR:join(home,"cam"), CLAUDE_CONFIG_DIR:join(home,"claude"),
  GEMINI_HOME:join(home,"gemini"), CAM_AUTO_UPDATE:"0", CAM_NO_ENGINE:"1" });
const base = join(import.meta.dirname, "..");
const { WsTurn } = await import(source(base, "adapters/codex/ws.ts"));
const { wsFrame, WsDecoder } = await import(source(base, "core/engine/ws-frames.ts"));
const { encodePngRgba } = await import(source(base,"core/thumbnail.ts"));
const { writeSelection } = await import(source(base,"core/selection.ts"));

const small = process.argv[2] === "--smoke";
const edge = small ? 32 : Number(process.argv[3] ?? 512);
const turns = small ? 6 : Number(process.argv[2] ?? 64);
assert.ok(Number.isInteger(edge) && edge >= 32 && edge <= 896);
assert.ok(Number.isInteger(turns) && turns >= 4 && turns <= 160 && turns%2 === 0 && turns*edge*edge <= 48e6);
const count = small ? 6 : 24;
const threadId=randomUUID(), sessionsDir=join(home,"sessions"), folder=join(sessionsDir,...new Date().toISOString().slice(0,10).split("-"));
mkdirSync(folder,{recursive:true});
const file=join(folder,"rollout-"+new Date().toISOString().slice(0,19).replaceAll(":","-")+"-"+threadId+".jsonl");
const row=(type,payload)=>appendFileSync(file,JSON.stringify({type,payload})+"\n");
const event=(type,turn_id)=>row("event_msg",{type,turn_id});
const ctx={threadId,sessionsDir,dir:join(home,"selection"),native:true};
writeSelection({threadId,auto:true,unchecked:{},autoSince:new Date(0).toISOString()},ctx.dir);
const pack = v=>Buffer.from(JSON.stringify(v));
const ask=(turn_id,photos=[])=>{
  event("task_started",turn_id);
  row("turn_context",{turn_id,disabled_plugin_ids:[]});
  const q={type:"message",role:"user",id:"question-"+turn_id,content:[{type:"input_text",text:"Check name "+turn_id},...photos]};
  row("response_item",q);
  return q;
};
const answer=turn=>({type:"message",role:"assistant",id:"answer-"+turn,
  status:"completed",content:[{type:"output_text",text:"Recorded "+turn}]});
const cut=n=>({type:"compaction",id:"cut"+n,encrypted_content:"synthetic-"+n});
const compact=n=>row("compacted",{replacement_history:[cut(n)]});
function build() {
  const photos=Array.from({length:16},()=>({type:"input_image",image_url:"data:image/png;base64,"+
    encodePngRgba(edge,edge,randomBytes(edge*edge*4)).toString("base64")}));
  row("session_meta",{id:threadId,source:"cli",thread_source:"user"});
  for (let i=1;i<=turns;i++) {
    const turn="old"+i;
    ask(turn,[photos[i*2%16],photos[(i*2+1)%16]]);
    row("response_item",answer(turn));
    event("task_complete",turn);
    if(i===turns/2) compact(1);
  }
}
build();
const historyBytes=statSync(file).size;
const request = (turn,input,prev)=>({type:"response.create", model:"offline",
  client_metadata:{thread_id:threadId,turn_id:turn}, input, ...(prev?{previous_response_id:prev}:{})});
const frame = (v,masked)=>wsFrame(1,pack(v),{masked});
const decode = (raw,masked)=>{
  const decoder=new WsDecoder({masked,deflate:false,maxBytes:32*1024*1024});
  const messages=decoder.push(raw);
  decoder.finish();
  assert.equal(messages.length,1);
  return messages[0].data;
};
let socket, visible, previous, stage=1;
const state={direct:[],cam:[]};
try {
  for(let i=0;i<count;i++) {
    const turn="now"+i;
    const reset=i%(count/3)===0;
    if(reset) {
      compact(++stage);
      visible=[cut(stage)];
      previous=undefined;
      socket?.close();
      socket=undefined;
    }
    const query=ask(turn);
    visible.push(query);
    const output=answer(turn), next="response-"+i;
    const fixed=frame({type:"response.completed",response:{id:next,status:"completed",output:[output]}},false);
    for (const route of i%2 ? ["cam","direct"]:["direct","cam"]) {
      const cam=route==="cam", delta=!!previous && (!cam || !!socket);
      const body=request(turn,delta?[query]:visible,delta?previous:undefined);
      const raw=frame(body,true);
      const start=performance.now();
      let sent=raw;
      if(cam){
        socket??=new WsTurn(ctx);
        const result=await socket.prepare(decode(raw,true));
        assert.equal(result.stats.delta,delta);
        sent=wsFrame(1,result.data,{masked:true});
        socket.checkSelection();
      }
      const parsed=JSON.parse(decode(sent,true));
      assert.equal(parsed.previous_response_id,delta?previous:undefined);
      const reply=decode(fixed,false);
      const close=cam && socket.observe(reply);
      const end=performance.now();
      if(close) { socket.close(); socket=undefined; }
      assert.deepEqual(parsed.input.at(-1),query);
      if(delta) {
        assert.deepEqual(parsed,body);
        state[route].push(...parsed.input);
      } else state[route]=parsed.input;
      const text=JSON.stringify(state[route]);
      assert.ok(!text.includes("data:image"));
      if(cam) {
        const ids=new Set(text.match(/IMG-\d+/g));
        for(let j=1;j<=2*turns;j++) assert.ok(ids.has("IMG-"+String(j).padStart(3,"0")));
      }
      assert.deepEqual(state[route].filter(m=>m.role!=="developer"),visible);
      state[route].push(output);
      console.log(JSON.stringify({step:i,route,cut:stage,reset,delta,extraReplay:!reset&&!delta,close,historyBytes,
        previousTurns:turns,positions:turns*2,hostBytes:raw.length,upstreamBytes:sent.length,
        verified:true,ms:+(end-start).toFixed(3)}));
    }
    previous=next;
    visible.push(output);
    row("response_item",output);
    event("task_complete",turn);
  }
} finally { socket?.close(); }
