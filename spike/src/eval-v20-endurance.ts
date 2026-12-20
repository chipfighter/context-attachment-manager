// One long desktop task, real WS request encoding and a disposable
// Codex timeline. No model, credentials, browser, recordings or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { WsDecoder, wsFrameAsync } from "../../plugin/src/core/engine/ws-frames.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { copyNote } from "../../plugin/src/core/words.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { fetchToolFor } from "../../plugin/src/mcp-core.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";
import { script, type Scene } from "./eval-v20-tight-scenes.ts";
import { ledger } from "./eval-v20-ledger.ts";
import { relative } from "./eval-v20-upload.ts";

type Item = Record<string,any>;
const KiB=1024;
const bytes=(value:unknown)=>Buffer.from(JSON.stringify(value));
const opts={masked:true,deflate:true,maxBytes:64*KiB**2};
function course(large:boolean):Scene {
  return {name:"course",prompt:"检查课程站点从选课到结课的全部页面，按章节走一遍。核对右侧进度和分页，整理问题交接。",
    pages:["课程目录","课件","代码示例","视频播放","练习","自测","总览"],seed:62151,features:false,
    count:84,views:large?[[1366,768,11],[1280,720,13],[1366,768,12]]:[[440,248,12],[464,260,14],[480,270,12]],
    pairs:[],logs:Object.fromEntries(Array.from({length:21},(_,i)=>[4*i+4,36+5*(i%4)])),
    drops:["s6","s11","log16","s21","s26","s34","s40","s43","log48","s54","s62","s71","s76","log80","s84"],
    limitsKiB:[large?3072:512]};
}
const title=(text:string)=>({role:"assistant",type:"message",content:[{type:"output_text",text}]});
const screenId=(n:number)=>"IMG-"+String(n).padStart(3,"0");

// Reconstruct the effective prefix, including the assistant action preceding
// a delta. No raw content is included in the report. Prices are assumptions.
function shape(item:Item) {
  let images=0;
  const text=JSON.stringify(item,(k,v)=>{if(k!=="image_url")return v;images++;return "";});
  return {hash:createHash("sha256").update(JSON.stringify(item)).digest("hex"),at:item.call_id??item.role??"header",
    words:Math.ceil(Buffer.byteLength(text)/4),images};
}
type Shape=ReturnType<typeof shape>;
const size=(items:Shape[])=>items.reduce((x,i)=>({words:x.words+i.words,images:x.images+i.images}),{words:0,images:0});
function meter(head:Item) {
  const header=shape(head);
  let prefix:Shape[]=[];
  const requests:{name:string;kind:string;first:string;input:ReturnType<typeof size>;hit:ReturnType<typeof size>;output:number}[]=[];
  return {
    first(items:Item[]) {
      const next=[header,...items.map(shape)];
      return prefix.find((p,i)=>p.hash!==next[i]?.hash)?.at;
    },
    send(name:string,kind:string,items:Item[]) {
      const next=kind==="delta"?prefix.concat(items.map(shape)):[header,...items.map(shape)];
      let i=0;
      while(i<prefix.length&&prefix[i].hash===next[i]?.hash)i++;
      requests.push({name,kind,input:size(next),hit:size(next.slice(0,i)),first:prefix[i]?.at??"append",output:0});
      prefix=next;
    },
    complete(output:Item[]) {
      const added=output.map(shape);
      requests.at(-1)!.output=size(added).words;
      prefix.push(...added);
    },
    changes(){return requests.filter(r=>r.first!=="append");},
    price(visual:number,cold=false) {
      const amount=(v:ReturnType<typeof size>)=>v.words+v.images*visual;
      const {total,rows}=ledger(requests.map((r,i)=>({
        source:"estimate",step:i+1,status:"completed",attemptId:"e"+i,
        input:amount(r.input),output:r.output,write:0,
        cached:cold&&["reconnect","rollover"].includes(r.kind)?0:amount(r.hit),
        kind:r.name.startsWith("fetch")?"recall":"request",
      })),relative);
      const first=requests.findIndex(r=>r.name==="write");
      return {visual,cold,cost:total.cost,uncached:total.uncached,input:total.input,output:total.output,hit:total.hitRate,
        writeCost:rows[first]?.cost,peak:Math.max(...rows.map(r=>r.input!))};
    }
  };
}

type Options={noEarlyReview?:boolean;fold?:boolean;again?:boolean;continuous?:boolean};
async function playback(root:string, large:boolean, cam:boolean, steps:ReturnType<typeof script>,wide:boolean,options:Options) {
  const scene=course(large),limit=(wide?64*1024:scene.limitsKiB[0])*KiB;
  if(options.continuous)scene.drops=[];
  if(options.fold||options.again)assert(wide,"counterfactuals only on complete, unconstrained traces");
  const sessionsDir=join(root,"sessions"),dir=selectionDirOf(root);
  const file=startThread(sessionsDir,THREAD,{source:"cli"});
  const controls={threadId:THREAD,sessionsDir,dir,fullLimit:limit};
  const tools:Item[]=["screenshot","inspect_layout"].map(name=>({name,type:"function",parameters:{
    type:"object",properties:{page:{type:"string"},n:{type:"integer"}},required:["page","n"]}}));
  if(cam) {
    const fetch=fetchToolFor("zh");
    tools.push({type:"function",name:fetch.name,description:fetch.description,parameters:fetch.inputSchema});
    writeSelection({threadId:THREAD,auto:true,autoSince:"2026-09-24T10:00:00Z",unchecked:{}},dir);
  }
  const header={model:"offline",store:false,tools};
  const ledgerOf=meter(header);
  const copies=new Map<string,{n:number;after:number;closed?:string}>();
  // Isolated counterfactual on this fixture's exact MCP results. Reproduce
  // the next turn's copy note at an existing rewrite only. Remove only the
  // empty WS separator that CAM added after that specific image.
  function fold(items:Item[],name:string) {
    const apply=()=>items.flatMap((item,i)=>{
      const copy=copies.get(item.call_id);
      if(copy?.closed&&Array.isArray(item.output))return [{...item,output:item.output.map((p:Item)=>
        p.type==="input_image"?{type:"input_text",text:copyNote(screenId(copy.n),"zh")}:p)}];
      if(item.role==="developer"&&item.content?.[0]?.text===""&&copies.get(items[i-1]?.call_id)?.closed)return [];
      return [item];
    });
    const first=ledgerOf.first(apply());
    const cut=raw.findIndex(i=>i.call_id===first&&Array.isArray(i.output));
    if(cut>=0&&/^s\d+$/.test(first)) {
      const current=shots+Number(/^s\d+$/.test(name));
      for(const [key,entry] of copies) {
        const prior=raw.findIndex(i=>i.call_id===key&&i.output);
        if(!entry.closed&&prior>cut&&current-entry.after>=5&&
          [...copies.values()].filter(x=>x.n===entry.n).length===1)entry.closed=name;
      }
    }
    return apply();
  }
  const raw:Item[]=[],retired=new Set<string>();
  const rows:{name:string;kind:string;client:number;decoded:number;encoded:number;images:number;credit:number}[]=[];
  let socket:WsTurn|undefined,turnId="",count=0,shots=0,logs=0,recalls=0,rejected:string|undefined;
  function record(...items:Item[]) {
    raw.push(...items);
    appendFileSync(file,items.map(i=>line("response_item",i)).join(""));
  }
  // An input must be acknowledged before the next model action exists.
  function complete(...output:Item[]) {
    assert(!rejected);
    ledgerOf.complete(output);
    if(cam)socket!.observe(bytes({type:"response.completed",response:{status:"completed",id:"r"+rows.length,output}}));
    record(...output);
  }
  function user(text:string) {
    turnId="t"+(++count);
    appendFileSync(file,turn(turnId)+line("turn_context",{turn_id:turnId,disabled_plugin_ids:[]}));
    record({type:"message",role:"user",content:[{type:"input_text",text}]});
  }
  async function send(name:string,full=false) {
    const request=(all:boolean)=>bytes({type:"response.create",...header,
      client_metadata:{thread_id:THREAD,turn_id:turnId},previous_response_id:all?undefined:"r"+rows.length,
      input:all?raw:raw.slice(-1)});
    let kind=full?(raw.at(-1)!.role==="user"?"turn":"reconnect"):"delta";
    let incoming=request(full),data:Buffer=incoming,credit=0;
    if(cam) {
      if(full)socket=new WsTurn(controls);
      let out;
      try{out=await socket!.prepare(incoming);}
      catch(error) {
        if(full||!(error instanceof Error)||error.message!=="screenshot batch due"||
          !("batch" in error)||typeof error.batch!=="string")throw error;
        kind="rollover";
        full=true;
        incoming=request(true);
        socket=new WsTurn({...controls,expectedBatch:error.batch});
        out=await socket.prepare(incoming);
      }
      socket!.checkSelection();
      data=out.data;
      credit=out.stats.verifiedHistory??0;
      if(full&&options.fold&&count===1&&copies.size) {
        const json=JSON.parse(data.toString());
        json.input=fold(json.input,name);
        data=bytes(json);
      }
    }
    const wire=await wsFrameAsync(1,data,opts);
    const decoder=new WsDecoder(opts);
    const [decoded]=await decoder.pushAsync(wire);
    decoder.finish();
    assert(data.equals(decoded.data));
    const sent=JSON.parse(data.toString()).input as Item[];
    const input=full?raw:raw.slice(-1);
    const ordered=sent.filter(item=>item.role!=="developer");
    assert.equal(ordered.length,input.length);
    let images=0;
    for(const [i,original] of input.entries()) {
      const item=ordered[i];
      if(!Array.isArray(original.output)){assert.deepEqual(item,original);continue;}
      assert.equal(item.call_id,original.call_id);
      const parts=(v:Item)=>v.output.filter((p:Item)=>p.type==="input_image");
      const now=parts(item);
      if(now.length) {
        assert(!retired.has(item.call_id),"retired item came back: "+item.call_id);
        assert.deepEqual(now,parts(original));
        images+=now.length;
      }else{
        assert(cam&&original!==raw.at(-1));
        if(count===1&&item.call_id.startsWith("fetch"))assert(copies.get(item.call_id)?.closed);
        retired.add(item.call_id);
      }
    }
    if(count===1&&full) {
      const latest=raw.findLast(i=>Array.isArray(i.output)&&i.call_id.startsWith("s"));
      if(latest)assert(!retired.has(latest.call_id));
    }
    rows.push({name,kind,client:incoming.length,decoded:data.length,encoded:wire.length,images,credit});
    if(data.length>limit)rejected=name;
    if(cam)assert(!rejected);
    if(!rejected)ledgerOf.send(name,kind,sent);
  }
  async function fetch(n:number) {
    assert(retired.has("s"+n));
    const args={ids:[screenId(n)]},call_id="fetch"+(++recalls);
    copies.set(call_id,{n,after:shots});
    complete({type:"function_call",name:"cam_view_image",call_id,arguments:JSON.stringify(args)});
    const tool=callTool("cam_view_image",args,{threadId:THREAD,callId:call_id,
      "x-codex-turn-metadata":{thread_id:THREAD,turn_id:turnId}},sessionsDir);
    assert.equal(tool.isError,false);
    const output=tool.content.map((p:Item)=>p.type==="image"
      ?{type:"input_image",image_url:"data:"+p.mimeType+";base64,"+p.data}:{type:"input_text",text:p.text});
    assert.deepEqual(output.filter((p:Item)=>p.type==="input_image"),steps.find(s=>s.call.call_id==="s"+n)!.result.output);
    record({type:"function_call_output",call_id,output});
    await send(call_id);
  }
  user(scene.prompt);
  await send("start",true);
  for(const step of steps) {
    const id=step.call.call_id;
    complete(step.call);
    record(step.result);
    await send(id,scene.drops.includes(id));
    if(rejected)break;
    if(typeof step.result.output==="string")logs++;else shots++;
    if(cam&&!options.noEarlyReview&&id==="s20")await fetch(2);
    if(cam&&!options.noEarlyReview&&id==="s42")await fetch(17);
    if(cam&&options.again&&["s26","s56"].includes(id)) {
      const n=id==="s26"?2:17;
      if(![...copies.values()].some(c=>c.n===n&&!c.closed))await fetch(n);
    }
  }
  if(!rejected) {
    const notes=scene.pages.map((page,i)=>"[//]: # (cam "+screenId(i*12+1)+"~"+screenId(i*12+12)+" 界面:"+page+"｜滚动检查分页)");
    complete(title((cam?notes.join("\n")+"\n\n":"")+"已经核对全部章节和布局日志。"));
    user("把问题整理成一封简短的邮件。");
    await send("write",true);
    if(cam)assert.equal(rows.at(-1)!.images,0);
    if(!rejected) {
      complete(title("已检查全部章节，请复核大字号下的分页效果。"));
      user("回到最早的目录页，对照第二张截图核对左侧栏。");
      await send("review",true);
      if(cam)await fetch(2);
      complete(title("左侧是浅色导航栏，当前项带有高亮。"));
      user("给出交接清单，只要文字。");
      await send("finish",true);
      if(cam)assert.equal(rows.at(-1)!.images,0);
      complete(title("检查目录高亮、进度和大字号分页。"));
    }
  }
  const recorded=readFileSync(file,"utf8").trim().split("\n").map(line=>JSON.parse(line))
    .filter(r=>r.type==="response_item").map(r=>r.payload);
  assert.deepEqual(recorded,raw);
  return {limit,shots,logs,recalls,accepted:rows.length-Number(!!rejected),rejected:rejected??null,
    reconnects:rows.filter(r=>r.kind==="reconnect").length,rollovers:rows.filter(r=>r.kind==="rollover").length,
    peakClient:Math.max(...rows.map(r=>r.client)),peakDecoded:Math.max(...rows.map(r=>r.decoded)),
    encoded:rows.reduce((n,r)=>n+r.encoded,0),oversize:rows.filter(r=>r.credit>0).length,
    folded:[...copies.values()].flatMap(c=>c.closed?[c.closed]:[]),
    changes:ledgerOf.changes(),estimates:rejected?null:[250,520,960,1500].flatMap(v=>[ledgerOf.price(v),ledgerOf.price(v,true)]),rows};
}

export async function endurance(large:boolean,wide=false,options:Options={}) {
  const steps=script(course(large));
  async function arm(cam:boolean) {
    using temp=mkdtempDisposableSync(join(tmpdir(),"cam-course-"));
    const env={CAM_DATA_DIR:process.env.CAM_DATA_DIR,CODEX_HOME:process.env.CODEX_HOME,
      CAM_LANG:process.env.CAM_LANG,CAM_MAX_BODY_MIB:process.env.CAM_MAX_BODY_MIB};
    try {
      Object.assign(process.env,{CAM_DATA_DIR:temp.path,CODEX_HOME:temp.path,CAM_LANG:"zh"});
      delete process.env.CAM_MAX_BODY_MIB;
      return await playback(temp.path,large,cam,steps,wide,options);
    }finally{
      for(const [k,v] of Object.entries(env))if(v===undefined)delete process.env[k];else process.env[k]=v;
    }
  }
  const native=await arm(false),cam=await arm(true);
  assert.equal(native.rejected===null,wide);
  assert(!cam.rejected);
  assert.equal(cam.shots+cam.logs,steps.length);
  assert.equal(cam.recalls,(options.noEarlyReview?1:3)+(options.again?cam.folded.length:0));
  assert.equal(cam.reconnects,options.continuous?0:course(large).drops.length);
  if(large)assert(cam.oversize>0);
  return {native,cam};
}

if(import.meta.main) {
  const {buildOf}=await import("../../plugin/src/engine.ts");
  const result=await endurance(process.argv.includes("--large"),process.argv.includes("--wide"),{
    noEarlyReview:process.argv.includes("--no-early-review"),fold:process.argv.includes("--fold"),
    again:process.argv.includes("--again"),continuous:process.argv.includes("--continuous")});
  console.log(JSON.stringify({node:process.version,build:buildOf(),...result},(k,v)=>
    k==="rows"&&!process.argv.includes("--full")?undefined:v,2));
}
