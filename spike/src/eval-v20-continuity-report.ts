// New scenarios are scored separately from those used to design the guards.
import { compareTasks } from "./eval-v20-automation-report.ts";
import { continuity } from "./eval-v20-continuity.ts";
import { deferBounded } from "./eval-v20-wire-policy.ts";

const ws={incremental:true};
const args=new Set(process.argv.slice(2));
const tasks=continuity();
const scaled=tasks.map(t=>({...t,steps:t.steps.map(s=>({...s,imageBytes:s.imageBytes/8}))}));
const full=args.has("--full");
const report=compareTasks(tasks,full,{
  http:{},ws,one:{...ws,singleFrame:true},two:{...ws,followFrame:true},
  detail:{...ws,followFrame:true,marginalFrame:true},
  recorded:{...ws,followFrame:true,uses:0},
  bounded:{...ws,defer:deferBounded},
  ingress5:{historyBudget:5*1024**2},ingress8:{historyBudget:8*1024**2},
  fixed:{ingress:5*1024**2},upstream:{maxBytes:5*1024**2},
  soft:{...ws,compactAt:32000},reopen:{...ws,compactAt:32000,reopen:true},
  hard:{...ws,maxInput:48000},both:{...ws,compactAt:32000,maxInput:48000},
});
const small=compareTasks(scaled,full,{ws,bounded:{...ws,defer:deferBounded}});
console.log(JSON.stringify({report,small},null,2));
