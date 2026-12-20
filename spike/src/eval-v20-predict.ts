// Session-local predictors for offline replay. Only supply a visible request
// and *completed* batch fetches. An unfetched original might
// have been useful. Never learn a negative label from the absence of a call.
import { planRetention, type RetentionFrame } from "../../plugin/src/core/retention.ts";

export type Signal = {
  kind: "capture" | "upload" | "text";
  cue: "compare" | "edit" | "neutral" | "capture";
};
export type Method = "decay" | "transition" | "switch" | "locality" | "option";
export type Forecast = { horizon: number; probability: number; defer: boolean };

type Mode = "compare" | "capture" | "edit" | "unknown";
const modes: Mode[] = ["compare","capture","edit","unknown"];
function mode(s: Signal): Mode {
  if (s.kind === "capture") return "capture";
  if (s.cue === "compare" || s.cue === "edit") return s.cue;
  return "unknown";
}

// Two memory lengths, a learned transition table and a switching rule.
// The previous request is committed exactly once, after delivery. Repeated
// forecasts are pure and cannot incorporate the current attempt's outcome.
export class Predictor {
  private fast = 0;
  private slow = 0;
  private last?: Mode;
  private comparing = false;
  private quiet = 0;
  private recent: number[][] = [];
  private transitions = modes.map(() => modes.map(() => 0));

  commit(s: Signal, fetched: readonly number[]) {
    const seen = fetched.length ? "compare" : mode(s);
    const evidence = seen === "compare" ? 1 : seen === "unknown" ? 0.25 : 0;
    this.fast += 0.65 * (evidence - this.fast);
    this.slow += 0.15 * (evidence - this.slow);
    if (this.last) {
      for (const row of this.transitions) for (let i=0; i<row.length; i++) row[i] *= 0.94;
      this.transitions[modes.indexOf(this.last)][modes.indexOf(seen)]++;
    }
    this.last = seen;
    // Fresh instructions to read a new upload are weak evidence of reuse.
    this.comparing = fetched.length > 0 || (s.kind==="text" &&
      (seen==="compare" || (this.comparing && this.quiet===0 && seen==="unknown")));
    this.quiet = seen === "compare" ? 0 : this.quiet+1;
    this.recent.push([...fetched]);
    if(this.recent.length>4) this.recent.shift();
  }

  repeated(batch: readonly number[]) {
    return this.recent.some(ids=>ids.length===batch.length &&
      ids.every((id,i)=>id===batch[i]));
  }

  forecast(method: Method, s: Signal): Forecast {
    const now = mode(s);
    const p = now === "compare" ? 0.85 : now === "unknown" ? 0.2 : 0;
    if (method === "decay") {
      const trend = 0.75*this.fast + 0.25*this.slow;
      return {horizon: 4+Math.round(16*(1-trend)), probability: 0.55*p+0.45*trend, defer:true};
    }
    if (method === "transition") {
      // Probability of reaching a comparison cue in the next three actions.
      // Smoothed cold start. The same calculation applies after a return
      // from a text or screen run, independently of its length.
      let reach = modes.map(() => 0);
      for (let i=0; i<3; i++) {
        reach = this.transitions.map(row => row.reduce((n,x,j) =>
          n+(x+0.25)*(modes[j]==="compare"?1:reach[j]),0)/(1+row.reduce((n,x)=>n+x,0)));
      }
      const future = reach[modes.indexOf(now)];
      return {horizon: 6+Math.round(14*(1-future)), probability: p+(1-p)*future, defer:true};
    }
    // Enter on direct evidence. Bridge one inconclusive action, but don't
    // carry activity to a new batch. Strong exits apply immediately.
    const direct = now === "compare" && s.kind === "text";
    const bridge = now === "unknown" && s.kind === "text" && this.last === "compare";
    if(method==="option") {
      const repeat=now==="unknown" && this.comparing && s.kind==="text";
      return {horizon:1, probability:direct ? 0.85 : repeat ? 0.55 : 0, defer:direct || repeat};
    }
    if(method==="locality"){
      // For a short run, a fetch avoided now can pay for several more
      // cached reads. Do not extrapolate beyond a batch change or two
      // consecutive quiet steps. A single misleading cue is tolerated.
      const follow = s.kind==="text" && this.quiet<2 && (now==="unknown" || this.last==="compare");
      return {horizon:3, probability: direct ? 0.9 : 0.45, defer: direct || follow};
    }
    return {horizon: 4, probability: direct ? 0.9 : bridge ? 0.4 : 0, defer:direct || bridge};
  }
}

// Keep only the newest group for one more action vs. release all now.
// If it is released next time, both paths have the same final input.
// The first lost prefix cancels except for any suffix added in between.
// One batch, flat rates, no deduction for avoiding a future folded copy.
export function oneMore(frame:RetentionFrame) {
  const {groups,prices:{fresh,cached,output}}=frame;
  const last=groups.at(-1)!;
  const prior=groups.slice(0,-1);
  const input=prior.reduce((n,g)=>n-g.savedTokens, frame.input);
  const bytes=prior.reduce((n,g)=>n-g.savedBytes, frame.bytes);
  const start=last.start-(frame.input-input);
  const reusable=Math.min(frame.reusable,prior[0]?.start??Infinity);
  const risk=last.savedTokens*cached+(fresh-cached)*(input-Math.max(start,reusable)+frame.output);
  const r=last.recall;
  const value=r.probability*((input-last.savedTokens)*cached+r.input*fresh+r.output*output);
  const fits=input<=(frame.maxInput??Infinity) && bytes<=(frame.maxBytes??Infinity);
  const hold=fits && value>risk;
  return {reason:hold?"extend":fits?"release":"capacity", omit:(hold?prior:groups).map(g=>g.id),risk,value};
}

export function predictedPlan(frame:RetentionFrame, method:string, defer:boolean) {
  if(!frame.groups.length || (defer && method!=="option"))return planRetention(frame);
  const choice=defer ? oneMore(frame) : {reason:"release",omit:frame.groups.map(g=>g.id)};
  let {input,bytes}=frame;
  for(const g of frame.groups.slice(0,choice.omit.length)){
    input-=g.savedTokens;
    bytes-=g.savedBytes;
  }
  if(input>(frame.maxInput??Infinity) || bytes>(frame.maxBytes??Infinity))
    return planRetention(frame);
  return {...choice,estimate:{input,bytes}};
}
