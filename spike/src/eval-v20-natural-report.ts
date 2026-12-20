import assert from "node:assert/strict";
import { lateArm, work } from "./eval-v20-late-notes.ts";
import { naturalScenes } from "./eval-v20-natural-scenes.ts";

const pct=(x:number,y:number)=>Math.round(10000*(x/y-1))/100;
const policies=["space","batch","limited"] as const;
const checkpoints=["stop","write","edits","release"] as const;
type Runs=Record<"native"|"current"|typeof policies[number],Awaited<ReturnType<typeof lateArm>>>;

export async function naturalReport(holdout:boolean,wide:boolean,full=false) {
  const cases:{name:string;runs:Runs}[]=[];
  for(const job of holdout?naturalScenes:work) {
    const native=await lateArm(job,wide,"native");
    const current=await lateArm(job,wide,"confirmed");
    const runs={native,current} as Runs;
    for(const policy of policies) {
      const test=await lateArm(job,wide,"confirmed",policy);
      assert.equal(test.firstOver,null);
      assert.deepEqual(test.rows.map(r=>r.full),current.rows.map(r=>r.full));
      if(!job.drops.length)assert.deepEqual(test.rows,current.rows);
      runs[policy]=test;
    }
    cases.push({name:job.name,runs});
  }
  const changes=[];
  for(const policy of ["current",...policies] as const) {
    const triggered=cases.flatMap(c=>c.runs[policy].extra??[]);
    const scores=checkpoints.map(point=>{
      const sum=(a:keyof typeof cases[number]["runs"],k:"cost"|"cold"|"ws")=>
        cases.reduce((n,c)=>n+c.runs[a][point][k],0);
      const vs=cases.filter(c=>!c.runs.native.firstOver);
      const completed=(a:typeof policy|"native")=>vs.reduce((n,c)=>n+c.runs[a][point].cost,0);
      const deltas=cases.map(c=>c.runs[policy][point].cost-c.runs.current[point].cost);
      return {point,warm:pct(sum(policy,"cost"),sum("current","cost")),cold:pct(sum(policy,"cold"),sum("current","cold")),
        encoded:pct(sum(policy,"ws"),sum("current","ws")),won:deltas.filter(n=>n<0).length,lost:deltas.filter(n=>n>0).length,
        matched:vs.length,vsNative:vs.length?pct(completed(policy),completed("native")):null};
    });
    changes.push({policy,affected:cases.filter(c=>c.runs[policy].extra?.length).length,events:triggered.length,
      extra:triggered.reduce((n,v)=>n+v.groups,0),immediateMin:triggered.length?Math.min(...triggered.map(v=>v.costIfNeeded)):null,
      immediateMax:triggered.length?Math.max(...triggered.map(v=>v.costIfNeeded)):null,scores});
  }
  return {holdout,wide,changes,cases:full?cases:undefined};
}
if(import.meta.main) {
  const {buildOf}=await import("../../plugin/src/engine.ts");
  const report=await naturalReport(process.argv.includes("--holdout"),process.argv.includes("--wide"),process.argv.includes("--full"));
  console.log(JSON.stringify({build:buildOf(),...report},null,2));
}
