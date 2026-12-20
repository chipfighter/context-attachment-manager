// Local synthetic workloads only. A missing comparison stays null. No
// averages across workflows, or simulated-to-live estimates.
import { compare, type Scene } from "./eval-v20-timing.ts";
import { groups, single } from "./eval-v20-timing-report.ts";
import { relative, replayReview, type Arm, type Trial } from "./eval-v20-upload.ts";

const matrix: [string,Trial][] = [
  ["orders",{seed:73021,imageTokens:700}],
  ["small",{seed:1527,imageTokens:250}],
  ["large",{seed:5924,imageTokens:1500}],
  ["long",{seed:93731,imageTokens:700,extraTextTurns:36}],
  ["constrained",{seed:4411,imageTokens:700,maxBytes:33700,textRun:false}],
  ["no-reserve",{seed:4411,imageTokens:700,maxBytes:33700,reserve:false,textRun:false}],
  ["context",{seed:7329,imageTokens:700,maxInput:12000}],
  ["all-blocked",{seed:4411,imageTokens:700,maxBytes:500}],
];
const workloads: [string,Scene][] = [
  ["one-followup",{steps:single(300,1)}],
  ["one-long-tail",{steps:single(300,60)}],
  ["one-repeat",{steps:single(300,21,[3,7,13,19])}],
  ["five-batches",{steps:[...groups(5,10),{text:200,look:[3,0]}]}],
  ["before-compression",{steps:single(3000,18),compact:{at:[9],keep:1}}],
  ["continuous",{steps:groups(100,1),screenshots:true}],
  ["short-screens",{steps:groups(16,1),screenshots:true}],
  ["mixed",{steps:[{images:3,text:80,guard:"safe"},...groups(3,1),{text:100,look:[2,0]},...groups(3,8)]}],
];
function delta(cost: number|null, base: number|null) {
  return cost==null || !base ? null : +(100*(cost/base-1)).toFixed(2);
}
function orders(name: string, trial: Trial, full: boolean) {
  const run=(arm:Arm,options=trial)=>{
    const {failedAt,trace,rows,total}=replayReview(arm,options);
    return {failedAt,cost:failedAt?null:total.cost,hitRate:failedAt?null:total.hitRate,
      responses:total.requests,recalls:total.recalls,bytes:total.bytes,
      peaks:Math.max(0,...rows.map(r=>r.bytes!)),...(full?{trace,rows}:{})};
  };
  const native=run("native"),early=run("early"),adaptive=run("adaptive"),retain=run("retain");
  const visualOnly=trial.textRun===false?adaptive:run("adaptive",{...trial,textRun:false});
  return {name,trial,native,early,adaptive,retain,visualOnly,vsEarly:delta(adaptive.cost,early.cost),
    visualVsEarly:delta(visualOnly.cost,early.cost),vsNative:delta(adaptive.cost,native.cost)};
}
if(import.meta.main){
  const full=process.argv.includes("--full");
  const structured=workloads.map(([name,scene])=>{
    const {a,b,final}=compare({...scene,rates:relative},"adaptive",scene.screenshots?"v019":"early");
    const summary=(run:typeof a)=>({cost:run.failure?null:run.total.cost,recalls:run.total.recalls,
      changes:run.changes.map(c=>c.step),failure:run.failure,...(full?{rows:run.rows,decisions:run.decisions}:{})});
    return {name,baseline:summary(a),adaptive:summary(b),vsBaseline:final===null?null:delta(b.total.cost,a.total.cost)};
  });
  console.log(JSON.stringify({unit:"synthetic relative cost, not measured tokens or credits",
    reviews:matrix.map(([name,trial])=>orders(name,trial,full)),structured},null,2));
}
