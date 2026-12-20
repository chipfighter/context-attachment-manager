// Compare like-for-like tasks. A partial run contributes only to completion
// counts. Cost and hit deltas are paired and weighted by the underlying totals.
import { replayMixed, type Options, type Policy } from "./eval-v20-mixed.ts";
import { workloads, type WorkStep } from "./eval-v20-workloads.ts";
import { replayReview } from "./eval-v20-upload.ts";

const selected = ["option","transition"] as const;
const methods = ["visual","streak","decay","switch","locality",...selected] as const;
const variants:Record<string,Options>={
  original:{},once:{uses:1},blind:{blind:true},rotate:{},unneeded:{uses:0},cold:{},
  repeat:{copies:"repeat"},repeatOnce:{copies:"repeat",uses:1},
  repeatBlind:{copies:"repeat",blind:true},repeatRotate:{copies:"repeat"},
  any:{copies:"any"},anyOnce:{copies:"any",uses:1},
  historyNone:{copies:"repeat",blind:true,uses:0},historyOnce:{copies:"repeat",blind:true,uses:1},
  historyTwice:{copies:"repeat",blind:true,uses:2},historyFour:{copies:"repeat",blind:true,uses:4},
  historyRotate:{copies:"repeat",blind:true},
  bytes:{maxBytes:5*1024*1024},input:{maxInput:48000},
  repeatBytes:{copies:"repeat",maxBytes:5*1024*1024},repeatInput:{copies:"repeat",maxInput:48000},
};

// Preserve the request shape and number of needed images but change one
// target. A cue to compare is not evidence of WHICH images will be used.
function rotate(steps:WorkStep[]) {
  let seen=0, index=0;
  return steps.map(s=>{
    const targets=[...s.targets];
    if(targets.length) {
      targets.pop();
      while(targets.includes(index%seen))index++;
      targets.push(index++%seen);
    }
    seen+=s.images;
    return {...s,targets};
  });
}

type Run=ReturnType<typeof replayMixed>;
function measures(run:Run,steps:WorkStep[]) {
  const windows:Record<string,number>={};
  let change=-Infinity;
  for (const r of run.rows){
    const i=r.step;
    if(i && steps[i].phase!==steps[i-1].phase)change=i;
    const key=i-change<3 ? steps[change-1].phase+"-"+steps[change].phase : "other";
    windows[key]=(windows[key]??0)+r.cost!;
  }
  const {input,cached,bytes,recalls}=run.total;
  return {cost:run.cost,input,cached,bytes,recalls,windows,failure:run.failure,
    peak:Math.max(0,...run.rows.map(r=>r.bytes!))};
}
type Pair={name:string;family:string;base:ReturnType<typeof measures>;test:ReturnType<typeof measures>};
const round=(v:number)=>+v.toFixed(2);
function summarize(rows:Pair[]) {
  const ok=rows.filter(r=>r.base.cost!==null && r.test.cost!==null);
  const delta=ok.map(({test,base})=>round(100*(test.cost!/base.cost!-1)));
  const paired=ok.length;
  const completion={n:rows.length,baseDone:rows.filter(r=>!r.base.failure).length,
    testDone:rows.filter(r=>!r.test.failure).length,paired};
  if(!paired)return {...completion,change:null};
  const sum=(side:"base"|"test",key:"cost"|"input"|"cached"|"bytes"|"recalls")=>
    ok.reduce((n,r)=>n+r[side][key]!,0);
  const ratio=(key:"cost"|"bytes")=>round(100*(sum("test",key)/sum("base",key)-1));
  const hits=(side:"base"|"test")=>round(100*sum(side,"cached")/sum(side,"input"));
  const windows=(key:string,side:"base"|"test")=>ok.reduce((n,r)=>n+(r[side].windows[key]??0),0);
  const keys=[...new Set(ok.flatMap(r=>Object.keys(r.base.windows)))];
  const worst=Math.max(...delta);
  return {...completion,change:ratio("cost"),bytesChange:ratio("bytes"),
    wins:ok.filter(r=>r.test.cost!<r.base.cost!).length,losses:ok.filter(r=>r.test.cost!>r.base.cost!).length,
    worst,worstRun:ok[delta.indexOf(worst)].name,baseHit:hits("base"),testHit:hits("test"),
    baseCalls:sum("base","recalls"),testCalls:sum("test","recalls"),
    windows:Object.fromEntries(keys.map(k=>[k,round(100*(windows(k,"test")/windows(k,"base")-1))]))};
}

function mixed(split:"dev"|"holdout",full:boolean){
  const tasks=workloads(split);
  const rows=[];
  for(const [variant,opts] of Object.entries(variants)){
    const pairs=new Map<string,Pair[]>();
    for(const {name,family,steps:source} of tasks){
      const steps=variant.toLowerCase().includes("rotate")?rotate(source):
        variant==="cold"?source.map((s,i)=>({...s,reset:s.reset||i%8===7})):source;
      const run=(policy:Policy)=>measures(replayMixed(steps,policy,opts),steps);
      const native=run("native"),early=run("early");
      function add(label:string,base:Pair["base"],test:Pair["test"]){
        if(!pairs.has(label))pairs.set(label,[]);
        pairs.get(label)!.push({name,family,base,test});
      }
      add("early/native",native,early);
      const comparison=variant==="original"||variant==="once"?methods:
        variant==="cold"||variant==="unneeded"||variant==="rotate"?[...selected,"switch","locality"] as const:selected;
      for(const p of comparison){
        const test=run(p);
        add(p+"/early",early,test);
        add(p+"/native",native,test);
      }
    }
    for(const [comparison,all] of pairs) {
      const long=all.filter(r=>r.family!=="short");
      rows.push({variant,comparison,long:summarize(long),short:summarize(all.filter(r=>r.family==="short")),
        ...(full?{all,families:Object.fromEntries([...new Set(long.map(r=>r.family))]
          .map(f=>[f,summarize(long.filter(r=>r.family===f))]))}:{})});
    }
  }
  return {split,tasks:tasks.length,steps:tasks.reduce((n,t)=>n+t.steps.length,0),rows};
}

function orders(){
  return [{},{extraTextTurns:36},{maxBytes:33700},{mixed:true}].map(extra=>({
    extra,runs:(["early","native",...methods] as const).map(method=>{
      const trial={seed:73021,imageTokens:700,...extra};
      const r=method==="early"||method==="native"?replayReview(method,trial):
        method==="visual"||method==="streak"?replayReview("adaptive",{...trial,textRun:method==="streak"}):
        replayReview("adaptive",{...trial,method});
      return {method,failedAt:r.failedAt,cost:r.failedAt?null:r.total.cost,recalls:r.total.recalls,
        first:r.trace.find(t=>t.removed.length)?.step??null,hit:r.failedAt?null:r.total.hitRate};
    }),
  }));
}
const args=new Set(process.argv.slice(2));
const report=args.has("--orders")?orders():mixed(args.has("--holdout")?"holdout":"dev",args.has("--full"));
console.log(JSON.stringify(report,null,2));
