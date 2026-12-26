// One independent host ledger per arm. The last report contains the
// incremental charge and the cumulative counters for the entire thread.
import assert from "node:assert/strict";
import { quote } from "./eval-v20-pilot.ts";

type Counts={inputTokens:number;cachedInputTokens:number;outputTokens:number;reasoningOutputTokens?:number};
// Keep the paired allowance of 36, including room for tool discovery.
export const responseLimit=(managed:boolean)=>managed?20:16;
const keys=["inputTokens","cachedInputTokens","outputTokens"] as const;
export class PilotMeter {
  readonly rows:{turn:number;input:number;cached:number;uncached:number;output:number;reasoning?:number;credits:number;usd:number}[]=[];
  private previous:Counts={inputTokens:0,cachedInputTokens:0,outputTokens:0};
  record(turn:number,{last,total}:{last:Counts;total:Counts}) {
    assert(keys.every(k=>Number.isSafeInteger(total[k])&&total[k]>=0),"invalid usage");
    if(keys.every(k=>total[k]===this.previous[k]))return;
    assert(keys.every(k=>Number.isSafeInteger(last[k])&&last[k]>=0&&this.previous[k]+last[k]===total[k]),"unreconciled usage");
    const charge=quote(last.inputTokens,last.cachedInputTokens,last.outputTokens);
    assert(charge.input>0,"no input count");
    this.previous={...total};
    this.rows.push({turn,...charge,reasoning:last.reasoningOutputTokens});
  }
  total(){
    const {inputTokens,cachedInputTokens,outputTokens}=this.previous;
    return {...quote(inputTokens,cachedInputTokens,outputTokens),requests:this.rows.length};
  }
  stop(responseLimit=18){
    const t=this.total();
    return t.credits>=3||t.input>=250000||t.output>=3500||t.requests>=responseLimit;
  }
}
