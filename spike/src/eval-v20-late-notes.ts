// Render the actual full and incremental WS payloads. All CAM records are
// generated in the FINAL assistant reply, after the last tool result.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { fetchToolFor } from "../../plugin/src/mcp-core.ts";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";
import { relative } from "./eval-v20-upload.ts";
import { script, type Scene, type Step } from "./eval-v20-tight-scenes.ts";
import { auditReplay } from "./eval-v20-tight-wire.ts";
import { propose, quote, take, type Trial } from "./eval-v20-natural.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

type Item = Record<string,any>;
type Arm = "native" | "refresh" | "confirmed";
type Work = Omit<Scene,"features"|"limitsKiB"> & { kib:number; range?:boolean };
export const work: Work[] = [
  {name:"labels",prompt:"检查批量打印标签时的换页与边距。对比最后两张预览，先不要打印。",
    pages:["选择模板","条码位置","上一页","翻页预览"],seed:412,count:6,views:[[336,210,29],[320,240,24]],
    pairs:[],logs:{1:136,2:191,3:118,4:175,5:125},drops:["s4","s6"],kib:211},
  {name:"caption",prompt:"在字幕校对页检查双语字幕的时间轴和行距，整理重叠问题。",
    pages:["编辑轨道","中文字幕","双语字幕","导出预览"],seed:461,count:8,views:[[320,180,30],[360,202,27]],
    pairs:[3],logs:{1:51,2:211,4:153,5:102,7:220},drops:["s4","log5","s8"],kib:225},
  {name:"returns",prompt:"走一遍退换货入口的不同状态，按页面核对每个字段，停在提交前。",
    pages:["选择商品","退换原因","填写信息","核对资料"],seed:617,count:10,views:[[180,360,35],[192,340,32]],
    pairs:[2,8],logs:{1:122,3:143,6:183,8:174,9:291},drops:["s3","s6","log8","s10"],kib:283},
  {name:"catalog",prompt:"连续查看目录滚动时各屏是否有行被遮挡，记下检查范围。",
    pages:["目录滚动"],seed:1584,count:9,views:[[324,196,29]],range:true,
    pairs:[],logs:{1:319,2:96,4:210,6:245,8:151},drops:["s3","log4","s7","s9"],kib:250},
  {name:"log-last",prompt:"检查本地构建面板里的发布状态，然后只读诊断日志。",
    pages:["构建前","重新构建","完成"],seed:215,count:3,views:[[352,210,28]],
    pairs:[],logs:{3:680},drops:["s3","log3"],kib:184},
  {name:"ordinary",prompt:"比较上传前后两张预览图。",pages:["默认预览","大字预览"],seed:990,count:2,
    views:[[280,168,31]],pairs:[],logs:{1:22},drops:[],kib:2048},
];

const opts = { masked:true,deflate:true,maxBytes:32*1024**2 };
const bytes = (x:unknown) => Buffer.from(JSON.stringify(x));
const reply = (text:string) => ({type:"message",role:"assistant",content:[{type:"output_text",text}]});
const tokens = (item:Item) => {
  let count=0;
  const plain=JSON.stringify(item,(k,v)=>{ if(k!=="image_url")return v; count++; return ""; });
  return Math.ceil(Buffer.byteLength(plain)/4) + count*520;
};
const size = (items:Item[])=>items.reduce((s,i)=>s+tokens(i),0);
function header(cam:boolean) {
  const fetch=fetchToolFor("zh");
  const tools:Item[]=["screenshot","inspect_layout"].map(name=>({type:"function",name,parameters:{
    type:"object",properties:{page:{type:"string"},n:{type:"integer"}},required:["page","n"]}}));
  if(cam)tools.push({type:"function",name:fetch.name,description:fetch.description,parameters:fetch.inputSchema});
  return {model:"offline",store:false,instructions:"遵循用户要求，逐项检查页面，完成后说明发现的问题。",tools};
}

async function run(root:string, job:Work, steps:Step[], arm:Arm, wide:boolean, trial?:Trial) {
  const cam=arm!=="native";
  const sessionsDir=join(root,"sessions"), dir=selectionDirOf(root), empty=join(root,"no-receipts");
  const file=startThread(sessionsDir,THREAD,{source:"cli"});
  if(cam)for(const path of [dir,empty])writeSelection({threadId:THREAD,auto:true,unchecked:{},autoSince:"2026-09-24T10:00:00Z"},path);
  const limit=(wide?2048:job.kib)*1024;
  const head=header(cam), base=tokens(head);
  const events:LedgerEvent[]=[];
  const rows:{label:string;full:boolean;images:number;bytes:number;encoded:number;first:string;cached:number}[]=[];
  const raw:Item[]=[], omitted=new Set<string>();
  const extra:{label:string;groups:number;warm:number;costIfNeeded:number;urgentBytes:number}[]=[];
  let prefix:Item[]=[], socket:WsTurn|undefined, id="", no=0;
  function record(...items:Item[]) {
    raw.push(...items);
    appendFileSync(file,items.map(i=>line("response_item",i)).join(""));
  }
  function user(text:string) {
    id="t"+(++no);
    appendFileSync(file,turn(id)+line("turn_context",{turn_id:id,disabled_plugin_ids:[]}));
    record({type:"message",role:"user",content:[{type:"input_text",text}]});
  }
  function common(items:Item[]) {
    let n=0;
    while(n<prefix.length&&JSON.stringify(prefix[n])===JSON.stringify(items[n]))n++;
    return {n,cached:prefix.length?base+size(prefix.slice(0,n)):0};
  }
  // Compare two possible rewrites of the very same full request. No
  // completion (and thus no receipt) for the one that was not selected.
  async function consider(label:string,mode:Trial,request:Buffer,normal:Buffer) {
    function value(data:Buffer) {
      const input=JSON.parse(data.toString()).input as Item[];
      const parts=(i:Item)=>i.output.filter((p:Item)=>p.type==="input_image");
      const groups=input.filter(i=>Array.isArray(i.output)&&parts(i).length);
      const lengths=groups.map(i=>bytes(parts(i)).length);
      const {n,cached}=common(input);
      return {input,groups,lengths,n,price:quote(base+size(input),cached,data.length,lengths)};
    }
    const before=value(normal);
    const target=propose(mode,before.price,before.lengths,limit,before.n<prefix.length);
    if(!target)return;
    const local=new WsTurn({threadId:THREAD,sessionsDir,dir,fullLimit:target});
    let alt:Buffer;
    try { alt=(await local.prepare(request)).data; }
    catch(e) { if(e instanceof Error&&e.message==="full replay exceeds limit")return;throw e; }
    const choice=value(alt);
    const kept=new Set(choice.groups.map(g=>g.call_id));
    const dropped=before.groups.filter(g=>!kept.has(g.call_id));
    if(!dropped.length||before.groups.slice(-2).some(g=>!kept.has(g.call_id))||
        choice.groups.length+dropped.length!==before.groups.length)return;
    const next=choice.input.indexOf(choice.groups[0]);
    const first=choice.input.findIndex(i=>i.output&&i.call_id===dropped[0].call_id);
    // A later text turn begins to differ again at the next original.
    const risk=first>=0&&first<next?size(choice.input.slice(first,next))*19:0;
    if(!take(mode,before.price,choice.price,ledger(events,relative).total.cost??0,risk))return;
    local.checkSelection();
    // Stress quote only, separate from the trajectory. Suppose the next
    // action must see the most recent newly hidden group and then stop.
    const targetGroup=dropped.at(-1)!;
    const original=findImages(raw);
    const ids=original.flatMap((ref,i)=>raw[ref.item].call_id===targetGroup.call_id
      ?["IMG-"+String(i+1).padStart(3,"0")]:[]);
    const call={type:"function_call",name:"cam_view_image",call_id:"check",arguments:JSON.stringify({ids})};
    const tool=callTool(call.name,{ids},{threadId:THREAD,callId:"check",
      "x-codex-turn-metadata":{thread_id:THREAD,turn_id:id}},sessionsDir);
    assert.equal(tool.isError,false);
    const output=tool.content.map((p:Item)=>p.type==="image"
      ?{type:"input_image",image_url:"data:"+p.mimeType+";base64,"+p.data}:{type:"input_text",text:p.text});
    assert.deepEqual(output.filter((p:Item)=>p.type==="input_image"),
      targetGroup.output.filter((p:Item)=>p.type==="input_image"));
    const result={type:"function_call_output",call_id:"check",output};
    const warm=choice.price.warm-before.price.warm;
    // Output of the inserted call now; the full accepted history and
    // that call at the read rate plus the returned originals at full rate.
    const costIfNeeded=warm+tokens(call)*100+choice.price.total+tokens(call)+tokens(result)*20;
    extra.push({label,groups:dropped.length,warm,costIfNeeded,urgentBytes:bytes(result).length});
    socket=local;
    return alt;
  }
  async function send(label:string,full:boolean,output:Item[]) {
    const source=full?raw:raw.slice(-1);
    const request=bytes({type:"response.create",...head,client_metadata:{thread_id:THREAD,turn_id:id},
      previous_response_id:full?undefined:"r"+events.length,input:source});
    let data:Buffer=request;
    if(cam) {
      // Same production selection in both arms. Only the display arm loses
      // access to the old receipt cache AFTER leaving the tool turn.
      if(full)socket=new WsTurn({threadId:THREAD,sessionsDir,dir:arm==="refresh"&&no>1?empty:dir,fullLimit:limit});
      data=(await socket!.prepare(request)).data;
      socket!.checkSelection();
      if(full&&no===1&&trial&&prefix.length)data=(await consider(label,trial,request,data))??data;
    }
    const frame=wsFrame(1,data,opts);
    const decoded=new WsDecoder(opts).push(frame)[0].data;
    assert(data.equals(decoded));
    const actual=JSON.parse(decoded.toString()).input as Item[];
    const sent=full?actual:prefix.concat(actual);
    const unchanged=(item:Item)=>item.role==="user"||item.role==="assistant"||item.type==="function_call"||
      typeof item.output==="string";
    assert.deepEqual(sent.filter(unchanged),raw.filter(unchanged));
    const results=(items:Item[])=>items.filter(i=>Array.isArray(i.output));
    const original=results(raw);
    assert.deepEqual(results(sent).map(i=>i.call_id),original.map(i=>i.call_id));
    for(const [i,item] of results(sent).entries()) {
      const images=(x:Item)=>x.output.filter((p:Item)=>p.type==="input_image");
      if(images(item).length || !cam || raw.at(-1)===original[i])assert.deepEqual(images(item),images(original[i]));
    }
    if(no===1&&original.length)auditReplay(raw,sent,omitted);
    if(cam&&no>1)assert.equal(findImages(sent).length,Number(label==="recall"));
    if(cam)assert(decoded.length<=limit);
    const {n,cached}=common(sent);
    rows.push({label,full,images:findImages(sent).length,bytes:data.length,encoded:frame.length,cached,
      first:n===prefix.length?"append":prefix[n]?.call_id??prefix[n]?.role??"other"});
    events.push({step:events.length+1,attemptId:"r"+events.length,source:"estimate",status:"completed",
      kind:label==="recall"?"recall":"request",bytes:frame.length,input:base+size(sent),cached,write:0,output:size(output)});
    prefix=sent.concat(output);
    record(...output);
    if(cam)socket!.observe(bytes({type:"response.completed",response:{id:"r"+events.length,status:"completed",output}}));
  }
  user(job.prompt);
  await send("start",true,[steps[0].call]);
  const notes=job.range?["[//]: # (cam IMG-001~IMG-009 界面:目录滚动｜同一列表，页眉固定)"]:steps.flatMap(s=>s.notes);
  const final=reply((cam?notes.join("\n")+"\n\n":"")+"逐项检查已完成，已整理页面位置和诊断记录。");
  for(const [i,step] of steps.entries()) {
    record(step.result);
    await send(step.call.call_id,job.drops.includes(step.call.call_id),[steps[i+1]?.call??final]);
  }
  const totals=()=> {
    const report=ledger(events,relative).total;
    const cold=ledger(events.map((e,i)=>rows[i].full?{...e,cached:0}:e),relative).total;
    return {cost:report.cost!,uncached:report.uncached!,output:report.output!,hit:report.hitRate!,requests:report.requests,
      ws:report.bytes!,cold:cold.cost!};
  };
  const stop=totals();
  user("先不用看图，写一段交接说明，把待确认的事情单列。");
  await send("write",true,[reply("已完成界面检查。待确认项包括边距和不同字号下的排版。")]);
  const write=totals();
  for(const [i,text] of ["把说明改成可执行的清单。","只留两句，给同事看。","再给英文版。"].entries()) {
    user(text);
    await send("edit"+i,true,[reply(["一、核实边距。二、检查大字号。","请核实边距。也请检查大字号排版。","Check the margins and large type."][i])]);
  }
  const edits=totals();
  user("回到最开始那张图，确认左上角的底色。");
  const answer=reply("左上角是深蓝色。");
  if(cam) {
    const args={ids:["IMG-001"]};
    const call={type:"function_call",name:"cam_view_image",call_id:"fetch",arguments:JSON.stringify(args)};
    await send("look",true,[call]);
    const tool=callTool(call.name,args,{threadId:THREAD,callId:"fetch",
      "x-codex-turn-metadata":{thread_id:THREAD,turn_id:id}},sessionsDir);
    assert.equal(tool.isError,false);
    const output=tool.content.map((p:Item)=>p.type==="image"
      ?{type:"input_image",image_url:"data:"+p.mimeType+";base64,"+p.data}:{type:"input_text",text:p.text});
    assert.deepEqual(output.filter((p:Item)=>p.type==="input_image"),steps[0].result.output);
    record({type:"function_call_output",call_id:"fetch",output});
    await send("recall",false,[answer]);
  } else await send("look",true,[answer]);
  user("把刚刚那条加到说明里，保持两句话。");
  await send("release",true,[reply("左上角为深蓝色。请核实边距和大字号排版。")]);
  return {stop,write,edits,release:totals(),retired:omitted.size,
    firstOver:rows.find(r=>r.bytes>limit)?.label??null,rows,...(trial?{extra}:{})};
}

export async function lateArm(job:Work,wide:boolean,name:Arm,trial?:Trial) {
  const steps=script({...job,features:true,limitsKiB:[job.kib]});
    using root=mkdtempDisposableSync(join(tmpdir(),"cam-final-notes-"));
    const env={CAM_DATA_DIR:process.env.CAM_DATA_DIR,CAM_LANG:process.env.CAM_LANG,CODEX_HOME:process.env.CODEX_HOME};
    try {
      Object.assign(process.env,{CAM_DATA_DIR:root.path,CAM_LANG:"zh",CODEX_HOME:root.path});
      return await run(root.path,job,steps,name,wide,trial);
    }finally{
      for(const [k,v] of Object.entries(env))if(v===undefined)delete process.env[k];else process.env[k]=v;
    }
}

export async function lateNotes(job:Work,wide=false) {
  const arm=(name:Arm)=>lateArm(job,wide,name);
  const native=await arm("native"),refresh=await arm("refresh"),confirmed=await arm("confirmed");
  assert.deepEqual(confirmed.stop,refresh.stop);
  assert.deepEqual(confirmed.rows.slice(0,confirmed.stop.requests),refresh.rows.slice(0,refresh.stop.requests));
  if(wide||!confirmed.retired)assert.deepEqual(confirmed,refresh);
  return {name:job.name,kib:wide?2048:job.kib,native,refresh,confirmed};
}

if(import.meta.main) {
  const all=[];
  for(const job of work) {
    const result=await lateNotes(job,process.argv.includes("--wide"));
    all.push(result);
  }
  const {buildOf}=await import("../../plugin/src/engine.ts");
  console.log(JSON.stringify({build:buildOf(),node:process.version,runs:all},(k,v)=>
    k==="rows"&&!process.argv.includes("--full")?undefined:v,2));
}
