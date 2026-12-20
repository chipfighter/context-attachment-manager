// Matched synthetic trajectories. Counterfactual timing and cost only, not
// WS framing or proof that an actual agent will ask for the scripted images.
import assert from "node:assert/strict";
import { copyPlans } from "../../plugin/src/adapters/codex/copy-policy.ts";
import { BATCH_IN_TURN, KEEP_IN_TURN } from "../../plugin/src/core/session.ts";
import { autoFeatureNote, copyNote, fetchedLabel, includedLabel, screenshotPlaceholder } from "../../plugin/src/core/words.ts";
import { fetchToolFor } from "../../plugin/src/mcp-core.ts";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";
import { script, type Scene } from "./eval-v20-tight-scenes.ts";
import { relative } from "./eval-v20-upload.ts";

type Task = {
  name: string; pages: string; count: number; every: number; lines: number; seed: number;
  reviews: Record<number, number>; limitKiB: number;
};
export const tasks: Task[] = [
  { name:"museum", pages:"导览图 展厅列表 展品图注 多语言 无障碍", count:68, every:6, lines:45,
    seed:1243, reviews:{18:2,33:16,48:7,57:25}, limitKiB:230 },
  { name:"mixer", pages:"轨道 音量表 效果器 自动化 混音导出", count:57, every:5, lines:38,
    seed:2551, reviews:{20:1,26:1,36:1,41:8,46:8}, limitKiB:235 },
  { name:"warehouse", pages:"到货 质检 批次 重打标签 移库", count:74, every:7, lines:61,
    seed:4381, reviews:{16:4,18:7,20:9,32:14,43:23,53:33,63:41}, limitKiB:245 },
  { name:"glossary", pages:"词条 例句 音标 拼写纠错 下载", count:52, every:4, lines:29,
    seed:7537, reviews:{}, limitKiB:200 },
  // Separate verification tasks. One has a last-minute repeated comparison.
  { name:"planetarium", pages:"星图 方位 日期选择 投影 观测清单", count:81, every:8, lines:57,
    seed:8027, reviews:{19:5,31:17,38:8,54:17,61:19,72:4}, limitKiB:270 },
  { name:"typography", pages:"字重 字距 中英混排 小字号 打印预览", count:66, every:6, lines:91,
    seed:9901, reviews:{16:1,27:1,38:1,49:2,56:2,59:13,66:13}, limitKiB:300 },
];
export const policies = ["native","keep","oldest","pressure","age","prefix","risk"] as const;
type Policy = typeof policies[number];
const id = (n:number) => "IMG-" + String(n).padStart(3,"0");
type Shape = { bytes:number; tokens:number };
const plain = (value:unknown): Shape => {
  const bytes = Buffer.byteLength(JSON.stringify(value)) + 1;
  return {bytes,tokens:Math.ceil(bytes/4)};
};
const sum = (items:Shape[],field:keyof Shape) => items.reduce((n,x)=>n+x[field],0);
type Picture = {
  n:number; at:number; item:number; bytes:number; ids:string[]; copy:boolean; note:Shape;
};
export function prepare(task:Task) {
  const pages = task.pages.split(" ");
  const scene:Scene = {...task,pages,prompt:"逐项检查"+task.pages+"，汇总布局和交互问题。",
    views:[[320,180,14],[288,180,18],[320,200,16]],pairs:[],features:true,drops:[],limitsKiB:[],
    logs:Object.fromEntries(Array.from({length:Math.floor(task.count/task.every)},(_,i)=>[(i+1)*task.every,task.lines]))};
  const steps = script(scene);
  const images = steps.filter(s=>Array.isArray(s.result.output));
  const sizes = images.map(s=>s.result.output[0].image_url.length as number);
  const notes = images.flatMap(s=>s.notes).join("\n");
  return {task,scene,steps,sizes,notes};
}

export function replay(trace:ReturnType<typeof prepare>, policy:Policy, visual=520, tight=false, cold=false) {
  const {task,scene,steps,sizes,notes} = trace;
  const cam = policy!=="native", limit = tight ? task.limitKiB*1024 : Infinity;
  const events:LedgerEvent[] = [], history:Shape[] = [], pictures:Picture[] = [];
  const folds:string[] = [], fetches = new Map<number,number>();
  let previous:Shape[] = [], shots=0, rejected:string|undefined, peak=0;
  const tools:unknown[] = ["screenshot","inspect_layout"];
  if (cam) tools.push(fetchToolFor("zh"));
  const header = plain({model:"offline",tools});
  history.push(header,plain({role:"user",content:scene.prompt}));
  const visible = (p:Picture) => history[p.item]!==p.note;
  function complete(output:unknown) {
    const item = plain(output);
    events.at(-1)!.output = item.tokens;
    history.push(item);
    previous.push(item);
  }
  function result(n:number, copy:boolean, call_id:string) {
    const [width,height] = scene.views[(n-1)%scene.views.length];
    const image = {id:id(n),kind:"tool" as const,width,height,name:null,label:null,turn:1};
    const text = (text:string) => ({type:"input_text",text});
    const shape = (output:unknown[]) => plain({type:"function_call_output",call_id,output});
    const labels = cam ? [text(copy ? fetchedLabel(image,"zh") : includedLabel(image,"zh"))] : [];
    const body = shape([...labels,{type:"input_image",image_url:""}]);
    const note = shape([...(copy ? labels : []),text(copy ? copyNote(id(n),"zh") : screenshotPlaceholder(image,"zh"))]);
    pictures.push({n,copy,note,at:shots,item:history.length,bytes:sizes[n-1],ids:[id(n)]});
    history.push({bytes:body.bytes+sizes[n-1],tokens:body.tokens+visual});
  }
  // Decisions see only accepted history, the pending input and its size.
  // Review targets, end of task and following user requests stay outside.
  function plan(write:boolean, batch:boolean) {
    let changedAt=Infinity;
    function omit(p:Picture) {
      history[p.item]=p.note;
      changedAt=Math.min(changedAt,p.item);
    }
    const active = pictures.filter(visible);
    if (write) { active.forEach(omit); return; }
    const originals=active.filter(p=>!p.copy&&p.n<shots);
    const copies=active.filter(p=>p.copy&&shots-p.at>=KEEP_IN_TURN)
      .map(p=>({...p,age:shots-p.at}));
    if (batch) for (const p of originals) if (p.n<=shots-KEEP_IN_TURN) omit(p);
    for (const p of originals) {
      if (sum(history,"bytes")<=limit) break;
      if (visible(p)) omit(p);
    }
    // Freeze the decision at 520 even when re-pricing the accepted actions.
    const adjustment=520-visual;
    const input=sum(history,"tokens")+adjustment*active.filter(visible).length;
    for (const p of copies) {
      const repeat=(fetches.get(p.n)??0)>1;
      const covered=p.item>=changedAt;
      // Coarse prior, not trained probabilities. A repeat or a very long
      // history raises the cost of taking another round trip to recover.
      const chance=repeat ? 1 : KEEP_IN_TURN/(p.age+KEEP_IN_TURN);
      const price=relative.base.plain*(history[p.item].tokens+adjustment);
      const saved=price-relative.base.plain*p.note.tokens;
      const refetch=input+price+relative.base.output*30;
      if (policy==="age" || (covered && (policy==="prefix" || (policy==="risk" && saved>chance*refetch)))) {
        omit(p);
        folds.push(shots+"-"+p.n);
      }
    }
    const need=sum(history,"bytes")-limit;
    if (policy==="keep" || need<=0) return;
    const expired=copies.filter(p=>visible(p)&&(fetches.get(p.n)===1||p.age>=15));
    const plans=policy==="oldest" ? expired.map((_,i)=>expired.slice(0,i+1)) : copyPlans(expired,need,changedAt);
    for (const drop of plans) {
      if (drop.reduce((s,p)=>s+history[p.item].bytes-p.note.bytes,0)<need) continue;
      for (const p of drop) { omit(p); folds.push(shots+"!"+p.n); }
      break;
    }
  }
  function send(name:string, full:boolean, batch=false) {
    const write=name.startsWith("write");
    if (full && cam) plan(write,batch);
    const bytes=full ? sum(history,"bytes") : header.bytes+sum(history.slice(previous.length),"bytes");
    if (bytes>limit) { rejected=name; return false; }
    peak=Math.max(peak,bytes);
    if (!write) assert(pictures.every(p=>p.at<shots||visible(p)));
    let hit=0;
    while (hit<previous.length && previous[hit]===history[hit]) hit++;
    events.push({source:"estimate",attemptId:name,step:events.length+1,status:"completed",bytes,
      kind:name.startsWith("fetch")?"recall":"request",input:sum(history,"tokens"),write:0,
      cached:cold&&full ? 0 : sum(history.slice(0,hit),"tokens")});
    previous=history.slice();
    return true;
  }
  assert(send("start",true));
  for (const step of steps) {
    const name=step.call.call_id;
    complete(step.call);
    const shot=Array.isArray(step.result.output);
    if (shot) {
      result(++shots,false,name);
      if (cam&&shots===1) history.push(plain(autoFeatureNote("zh")));
    } else history.push(plain(step.result));
    const batch=cam&&shot&&shots>KEEP_IN_TURN&&(shots-KEEP_IN_TURN)%BATCH_IN_TURN===0;
    if (!send(name,batch||(shot&&shots%7===0),batch)) break;
    const target=shot&&task.reviews[shots];
    if (!target) continue;
    if (!pictures.some(p=>visible(p)&&p.n===target)) {
      assert(cam&&target<shots);
      fetches.set(target,(fetches.get(target)??0)+1);
      const call_id="fetch"+shots;
      complete({type:"function_call",call_id,name:"cam_view_image",arguments:JSON.stringify({ids:[id(target)]})});
      result(target,true,call_id);
      if (!send(call_id,false)) break;
    }
    assert(pictures.some(p=>visible(p)&&p.n===target));
  }
  const totals=()=>rejected ? null : ledger(events,relative).total;
  if (!rejected) complete((cam ? notes+"\n\n" : "")+"已检查各页，建议复核窄屏下的换行。");
  const stop=totals();
  for (const [i,text] of ["写成检查清单。","按严重程度排序。","再压缩成三句。"].entries()) {
    if (rejected) break;
    history.push(plain({role:"user",content:text}));
    if (!send("write"+i,true)) break;
    complete("先检查窄屏下的换行，再检查页间对齐。");
  }
  const write=totals();
  return {name:task.name,policy,visual,tight,cold,rejected:rejected??null,peak,folds,
    accepted:events.length,recalls:stop?.recalls??null,stop:stop?.cost??null,write:write?.cost??null};
}

if (import.meta.main) {
  const planetarium=tasks[4];
  const again={...planetarium,name:"again",reviews:{...planetarium.reviews,76:19}};
  for (const task of process.argv.includes("--again") ? [again] : tasks) {
    const trace=prepare(task);
    for (const visual of [250,520,960,1500]) for (const cold of [false,true]) for (const tight of [false,true])
      for (const policy of policies) console.log(JSON.stringify(replay(trace,policy,visual,tight,cold)));
  }
}
