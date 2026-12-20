// Aggregate over identical, completed tasks. Never score a shorter prefix
// as if it did the same work. Phase labels are used only in this scorer.
import { fieldTrials } from "./eval-v20-field.ts";
import { projects } from "./eval-v20-projects.ts";
import { replayMixed, type Policy, type Options } from "./eval-v20-mixed.ts";
import { replayReview } from "./eval-v20-upload.ts";
import { workloads, type Workload } from "./eval-v20-workloads.ts";

const strategies:Policy[]=["native","early","option","switch","amortize","blend","rolling","hybrid","dialogue","marginal"];
const variants:Record<string,Options>={
  default:{},parts:{message:false},gap:{firstGap:1800},blind:{blind:true},
  once:{uses:1},sufficient:{uses:0},repeat:{copies:"repeat"},
  follow:{copies:"any"},followOnce:{copies:"any",uses:1},
  bytes:{maxBytes:5*1024*1024},context:{maxInput:48000},
};

function measure(w:Workload,p:Policy,opts:Options){
  const r=replayMixed(w.steps,p,{message:true,...opts});
  const cost=w.steps.map(()=>0);
  for(const row of r.rows)cost[row.step]+=row.cost!;
  let exit=0, initial=0, adjusted=0, repeated=0, exits=0, runs=0, open=0, seen=0;
  for(let i=0;i<r.trace.length;i++){
    if(w.steps[i].phase!=="text"){
      if(w.steps[i].phase==="capture")seen=0;
      else if(w.steps[i].targets.length)seen++;
      continue;
    }
    if(!i||w.steps[i-1].phase!=="compare")continue;
    let end=i;
    while(end<r.trace.length && w.steps[end].phase==="text")end++;
    const sum=cost.slice(i,end).reduce((a,b)=>a+b,0);
    exit+=sum;
    initial+=cost.slice(i,Math.min(i+3,end)).reduce((a,b)=>a+b,0);
    adjusted+=sum+19*(r.trace[end-1].settlement-r.trace[i-1].settlement);
    if(r.trace[end-1].held.length)open++;
    if(seen>=2){repeated+=sum;runs++;}
    seen=0;
    exits++;
  }
  const first=r.trace.find(t=>t.changed);
  const lost=first?.lost??0, saved=first?.saved??0;
  return {failure:r.failure,cost:r.cost,closed:r.close===null||r.cost===null?null:r.cost+r.close,
    input:r.total.input,cached:r.total.cached,bytes:r.total.bytes,calls:r.total.recalls,
    initial,exit,adjusted,repeated,exits,runs,open,first:Number(!!first),lost,
    fresh:lost-saved,shock:19*lost-20*saved};
}
type Score=ReturnType<typeof measure>;
const round=(v:number)=>+v.toFixed(2);
function pair(all:{base:Score; test:Score; name:string}[]) {
  const ok=all.filter(t=>!t.base.failure&&!t.test.failure);
  const coverage={tasks:all.length,paired:ok.length,baseDone:all.filter(r=>!r.base.failure).length,
    testDone:all.filter(r=>!r.test.failure).length};
  if(!ok.length)return {...coverage,change:null};
  const sum=(side:"base"|"test",key:Exclude<keyof Score,"failure">)=>
    ok.reduce((n,t)=>n+t[side][key]!,0);
  function diff(key:Exclude<keyof Score,"failure">){
    if(ok.some(t=>t.base[key]===null||t.test[key]===null))return null;
    const base=sum("base",key);
    return base>0?round(100*(sum("test",key)/base-1)):null;
  }
  const raw=(key:Exclude<keyof Score,"failure">)=>[sum("base",key),sum("test",key)];
  const hits=(s:"test"|"base")=>round(100*sum(s,"cached")/sum(s,"input"));
  const changes=ok.map(t=>100*(t.test.cost!/t.base.cost!-1));
  const max=Math.max(...changes);
  return {...coverage,change:diff("cost"),closed:diff("closed"),wins:changes.filter(c=>c<0).length,
    losses:changes.filter(c=>c>0).length,worst:round(max),worstTask:ok[changes.indexOf(max)].name,
    hit:[hits("base"),hits("test")],bytes:diff("bytes"),calls:raw("calls"),
    first:raw("first"),lost:raw("lost"),fresh:raw("fresh"),shock:raw("shock"),
    initial:diff("initial"),exit:diff("exit"),adjusted:diff("adjusted"),repeated:diff("repeated"),
    exits:sum("test","exits"),runs:sum("test","runs"),open:raw("open")};
}

function report(data:Workload[],full:boolean){
  const long=data.filter(w=>w.steps.length>=40);
  const rows=[];
  for(const [variant,opts] of Object.entries(variants)){
    const policies=variant==="default"?strategies:["native","early","option","hybrid","dialogue","marginal"] as const;
    const runs=data.map(w=>({w,scores:new Map(policies.map(p=>[p,measure(w,p,opts)]))}));
    for(const p of policies)for(const ref of ["early","option","native"] as const){
      if(p===ref || (p!=="hybrid"&&p!=="dialogue"&&p!=="marginal"&&ref!=="early"))continue;
      const pairs=runs.map(({w,scores})=>({name:w.name,family:w.family,steps:w.steps.length,
        test:scores.get(p)!,base:scores.get(ref)!}));
      const groups=full?Object.fromEntries([...new Set(data.map(w=>w.family))].map(f=>
        [f,pair(pairs.filter(r=>r.family===f))])):undefined;
      rows.push({variant,p,ref,long:pair(pairs.filter(r=>r.steps>=40)),short:pair(pairs.filter(r=>r.steps<40)),
        groups,all:full?pairs:undefined});
    }
  }
  return {tasks:data.length,long:long.length,steps:data.reduce((n,w)=>n+w.steps.length,0),rows};
}

function integration(){
  return [{},{extraTextTurns:36},{mixed:true},{maxBytes:33700}].map(extra=>({
    extra,runs:(["native","early","option","blend","rolling","hybrid","dialogue","marginal"] as const).map(p=>{
      const trial={seed:73021,imageTokens:700,...extra};
      const r=p==="native"||p==="early"?replayReview(p,trial):replayReview("adaptive",{...trial,method:p});
      return {p,failedAt:r.failedAt,cost:r.failedAt?null:r.total.cost,first:r.trace.find(t=>t.removed.length)?.step??null,
        hit:r.failedAt?null:r.total.hitRate,calls:r.total.recalls};
    }),
  }));
}
const args=new Set(process.argv.slice(2));
const result=args.has("--orders")?integration():report(args.has("--projects")?
  projects():args.has("--field")?fieldTrials():
  [...workloads("dev"),...workloads("holdout")],args.has("--full"));
console.log(JSON.stringify(result,null,2));
