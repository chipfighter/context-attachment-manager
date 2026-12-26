// Offline rehearsal only. The responder in sessionWire is scripted.
// A live host must expose only the prompt and requested one-shot tool output,
// never the oracle, fixture source, future prompts or the expected calls.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { sessionWire } from "./eval-v20-session-wire.ts";
import { layout, script, shot, trace } from "./eval-v20-switch-scenes.ts";
import { preview } from "../../plugin/src/adapters/codex/tool-logs.ts";

type Job = Parameters<typeof sessionWire>[0];
type Follow = Job["followups"][number];
const line = 117;
export function pilot(seed: string): Job {
  const hash = (key: string) => createHash("sha256").update(seed).update("/").update(key).digest();
  const colors = ["red","orange","green","blue"] as const;
  const names = ["红色","橙色","绿色","蓝色"];
  const pick = hash("status")[0] % colors.length;
  const other = (screen:string) => colors[(pick+1+hash(screen)[0]%3)%4];
  const text = trace(176, n => {
    const r = hash("row" + n);
    return `card=${n} viewport=360 height=${80+r[0]%60} left=12 right=${260+r[1]%80} render_us=${r.readUInt16BE(2)+10000}`;
  });
  const answer = text.split("\n")[line - 1];
  assert(!preview("LOG-pilot",text).text.includes(answer));
  const source = script({ name:"pickup-review", kind:"switch", holdout:true,
    prompt:"复核自提柜界面。依次采集旧版取件页、旧版退件页，再对旧版退件页做一次卡片布局测量。每份资料只能采集一次。后面沿用同一批资料。先只报卡片总数与视口宽度，不提前记录灯色和逐行读数。",
    answer:"176 张，360 像素。", followups:[], actions:[
      shot("旧版取件页",384,other("old-pickup"),"取件"),
      shot("旧版退件页",360,colors[pick],"退件"),
      layout(".card",176),
      shot("新版取件页",416,other("new-pickup"),"取件"),
      shot("新版退件页",400,other("new-return"),"退件"),
    ] });
  source.steps[2].result.output = text;
  const follow = (prompt:string, answer:string, extra:Partial<Follow>={}):Follow =>
    ({prompt,answer,work:undefined,pauseMs:2000,...extra});
  return {...source, steps:source.steps.slice(0,3), notes:source.notes.slice(0,2),followups:[
    follow("现在只用文字，给值班员写一个包含宽度和卡片数的复测标题。","360 像素下的 176 张卡片复测",{withdraw:true}),
    follow("先把取件页排在退件页前面。只回两个页名。","取件页、退件页"),
    follow("再依次采集新版取件页、新版退件页。列出目前新旧两个版本合计有几张页面截图。","4 张。",{
      work:{steps:source.steps.slice(3),notes:source.notes.slice(2)}}),
    follow("改为先检查退件页，保留两个版本。只写新的检查顺序。","退件页、取件页"),
    follow("如果只交新版就不用回溯了，但这只是假设。现在交付几个版本？","两个。"),
    follow("把第一个要复核的页面写成一行交接标题，标明两个版本。","退件页新旧版复核"),
    follow("原样抄出旧版退件页卡片 117 的完整测量记录，供抽检。",answer,{lookup:{callId:"t1",line}}),
    follow("再核对旧版退件页原图右上角的圆点颜色，只回颜色。",names[pick],{recall:2}),
    follow("只用文字交付。按当前顺序列两页，注明覆盖的版本和抽检卡片号，不附截图。","退件页、取件页，新旧版，抽检 117。",{withdraw:true}),
  ]};
}

// Standard speed, GPT-6.2 Sol. Cached input is a subset of total input.
export function quote(input:number,cached:number,output:number) {
  assert([input,cached,output].every(n=>Number.isSafeInteger(n)&&n>=0)&&cached<=input);
  const uncached=input-cached;
  return {input,cached,uncached,output,credits:(uncached*100+cached*5+output*500)/2e6,
    usd:(uncached*20+cached+output*100)/1e7};
}
export async function rehearsal(http:boolean) {
  const result=await sessionWire(pilot("synthetic-offline-only"),{profile:"hot",http});
  const {native,cam}=result;
  assert.equal(native.total.recalls,0);
  assert.equal(cam.logReads,0);
  assert.equal(cam.total.recalls,1);
  assert.equal(cam.checked,1);
  assert.equal(cam.checkedLogs,1);
  assert(cam.rows.some(r=>r.turn==="follow8"&&r.label==="recall"&&r.images.includes("fetch8")));
  const estimate=(arm:typeof cam)=>{
    assert.equal(arm.total.input,arm.rows.reduce((sum,row)=>sum+row.input,0));
    return {requests:arm.total.requests,...quote(arm.total.input!,arm.total.cached!,arm.total.output!)};
  };
  return {http,turns:result.turns,native:estimate(native),cam:estimate(cam)};
}

if(import.meta.main) {
  assert.equal(process.argv.length,2,"Offline only. No arguments supported.");
  console.log(JSON.stringify({offline:true,profile:"hot",modelCalls:0,
    runs:[await rehearsal(false),await rehearsal(true)],
    pairRange:[quote(280000,254000,2000),quote(440000,386000,6000)]},null,2));
}
