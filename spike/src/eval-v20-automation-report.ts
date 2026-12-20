// Pair identical scripts. Ordinary short dialogs never offset an unfinished
// automation. Each comparison has its own completion and cost denominator.
import { automation } from "./eval-v20-automation.ts";
import { projects } from "./eval-v20-projects.ts";
import { fieldTrials } from "./eval-v20-field.ts";
import { replayMixed, type Options, type Policy } from "./eval-v20-mixed.ts";
import type { Workload } from "./eval-v20-workloads.ts";

const ws={incremental:true}, soft={...ws,compactAt:32000};
const scenarios:Record<string,Options>={
  full:{},ws,soft,earlySoft:{...ws,compactAt:24000},lateSoft:{...ws,compactAt:64000},
  reopen:{...soft,reopen:true},once:{...soft,uses:1},records:{...soft,uses:0},
  singleton:{...ws,singleFrame:true},
  body:{maxBytes:5*1024**2},deltaBody:{...ws,maxBytes:5*1024**2},
  ingress:{ingress:5*1024**2},hard:{...ws,maxInput:48000},both:{...soft,maxInput:48000},
};
const policies:Policy[]=["native","early","marginal","reserve","anchor","boundary","window"];
const round=(x:number)=>+x.toFixed(2);

function measure(task:Workload,policy:Policy,settings:Options,includeOutput=false){
  const r=replayMixed(task.steps,policy,{message:true,...settings});
  const first=r.trace.find(t=>t.changed);
  const demands=r.trace.reduce((n,t)=>n+t.missing.length,0);
  const exitSteps=new Set<number>();
  let inText=false;
  for(const [i,s] of task.steps.entries()){
    if(s.phase!=="text")inText=false;
    else if(task.steps[i-1]?.phase==="compare")inText=true;
    if(inText)exitSteps.add(i);
  }
  // Include a preceding compact or a recall in the cost of its action.
  const perStep=task.steps.map(()=>0);
  for(const row of r.rows)perStep[row.step]+=row.cost!;
  const exit=perStep.filter((_,i)=>exitSteps.has(i));
  const changes=r.trace.filter(t=>t.changed);
  return {
    failure:r.failure,completed:r.failure?.at??task.steps.length,actions:task.steps.length,
    cost:r.cost,closed:r.cost===null||r.close===null?null:r.cost+r.close,
    input:r.total.input,cached:r.total.cached,bytes:r.total.bytes,calls:r.total.recalls,
    ...(includeOutput?{output:r.total.output}:{}),
    compacts:r.total.compactions,demands,exit:exit.reduce((n,x)=>n+x,0),exitPeak:Math.max(0,...exit),
    first:Number(!!first),firstFresh:first?first.lost-first.saved:0,
    peakFresh:Math.max(0,...changes.map(t=>t.lost-t.saved)),
    pending:r.trace.at(-1)?.settlement??0,summary:r.releasedAtSummary,
    anchors:r.trace.filter(t=>t.reason==="anchor").length,
    pressure:r.trace.filter(t=>t.reason==="pressure").length,frozen:r.frozen,...r.wire,
  };
}
type Score=ReturnType<typeof measure>;
type Row={name:string;family:string;base:Score;test:Score};
function compare(all:Row[]){
  const ok=all.filter(t=>!t.base.failure && !t.test.failure);
  const count={tasks:all.length,paired:ok.length,baseDone:all.filter(r=>!r.base.failure).length,
    testDone:all.filter(r=>!r.test.failure).length,
    gains:all.filter(t=>t.base.failure&&!t.test.failure).length,
    regressions:all.filter(t=>!t.base.failure&&t.test.failure).length};
  if(!ok.length)return {...count,change:null};
  const sum=(side:"test"|"base",key:Exclude<keyof Score,"failure">)=>
    ok.reduce((n,r)=>n+r[side][key]!,0);
  const raw=(k:Exclude<keyof Score,"failure">)=>[sum("base",k),sum("test",k)];
  const diff=(k:Exclude<keyof Score,"failure">)=>{
    if(ok.some(t=>t.base[k]===null||t.test[k]===null))return null;
    const [a,b]=raw(k);
    return a>0?round(100*(b/a-1)):null;
  };
  const hit=(side:"test"|"base")=>round(100*sum(side,"cached")/sum(side,"input"));
  const changes=ok.map(t=>100*(t.test.cost!/t.base.cost!-1)).sort((a,b)=>a-b);
  const n=changes.length;
  return {...count,change:diff("cost"),closed:diff("closed"),hit:[hit("base"),hit("test")],
    median:round((changes[Math.floor(n/2)]+changes[Math.floor((n-1)/2)])/2),
    worst:round(changes[n-1]),wins:changes.filter(x=>x<0).length,losses:changes.filter(x=>x>0).length,
    wire:diff("bytes"),calls:raw("calls"),demands:raw("demands"),compacts:raw("compacts"),
    first:raw("first"),fresh:raw("firstFresh"),summary:raw("summary"),
    worstFresh:["base","test"].map(side=>Math.max(...ok.map(r=>r[side as "base"|"test"].peakFresh))),
    exit:diff("exit"),exitPeak:raw("exitPeak"),pending:raw("pending"),anchors:raw("anchors"),
    pressure:raw("pressure"),frozen:raw("frozen")};
}

export { measure as measureTask, compare as comparePairs };

export function compareTasks(tasks:Workload[],full=false,settingsByName=scenarios){
  const rows=[];
  for(const [scenario,settings] of Object.entries(settingsByName)){
    const scores=tasks.map(t=>({t,s:new Map(policies.map(p=>[p,measure(t,p,settings)]))}));
    for(const policy of policies){
      for(const ref of policy==="window"?["native","early","marginal","boundary"] as const:
        policy==="boundary"?["native","early"] as const:["early"] as const){
        if(policy===ref)continue;
        const pairs=scores.map(({t,s})=>({name:t.name,family:t.family,base:s.get(ref)!,test:s.get(policy)!}));
        const long=pairs.filter(t=>t.test.actions>=40),short=pairs.filter(t=>t.test.actions<40);
        rows.push({scenario,policy,ref,long:compare(long),short:compare(short),
          ...(full?{families:Object.fromEntries([...new Set(tasks.map(t=>t.family))].map(f=>
            [f,compare(pairs.filter(t=>t.family===f))])),pairs}:{})});
      }
    }
  }
  return {tasks:tasks.length,steps:tasks.reduce((n,t)=>n+t.steps.length,0),rows};
}
if(import.meta.main){
  const args=new Set(process.argv.slice(2));
  const tasks=args.has("--previous")?[...fieldTrials(),...projects()]:args.has("--extra")?
    (await import("./eval-v20-boundary-trials.ts")).boundaryTrials():automation();
  console.log(JSON.stringify(compareTasks(tasks,args.has("--full")),null,2));
}
