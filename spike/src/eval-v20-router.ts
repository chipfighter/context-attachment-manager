// Offline only. Inputs are the current quote and already delivered actions.
// No task name, transcript, targets, server outcome or remaining length.
import { planRetention, type RetentionFrame } from "../../plugin/src/core/retention.ts";
import { oneMore, Predictor, type Signal } from "./eval-v20-predict.ts";
import type { followUp } from "./eval-v20-cue.ts";

export type Route = "blend" | "amortize" | "rolling" | "hybrid" | "dialogue" | "marginal";
export function isRoute(s:string): s is Route {
  return s==="blend" || s==="amortize" || s==="rolling" || s==="hybrid" || s==="dialogue" || s==="marginal";
}
export type Observation = Signal & { tool?: boolean; hint?: ReturnType<typeof followUp> };
export type Basis = { group:number; fresh:number };
type RoutePlan = {reason:string;omit:number[];estimate:{input:number;bytes:number}|null;basis?:Basis};

export class Router {
  private predictor=new Predictor();
  private answer=32;
  private quiet=0;
  private visual=0;
  private textSpan=8;
  private steps=0;
  private repeat=0;
  private subject=false;
  private turnSubject=false;
  private basis?: Basis;

  commit(s:Observation, fetched:readonly number[], output:number, basis?:Basis){
    this.basis=basis;
    if(fetched.length && this.predictor.repeated(fetched))this.repeat=1;
    else this.repeat*=0.93;
    this.predictor.commit(s,fetched);
    this.subject=fetched.length>0 || s.kind==="upload" || (!s.tool && s.kind==="text" &&
      s.cue!=="edit" && s.hint!=="work" && (s.cue==="compare" ||
        (this.subject && (s.hint==="detail" || s.hint==="brief"))));
    if(!s.tool)this.turnSubject=this.subject;
    this.answer=Math.round(0.65*this.answer+0.35*output);
    const visual=fetched.length>0 || (s.cue==="compare" && !s.tool);
    if(visual || s.kind!=="text"){
      if(this.quiet) this.textSpan=0.65*this.textSpan+0.35*this.quiet;
      this.quiet=0;
      this.visual=visual?this.visual+1:0;
    }else{
      this.quiet++;
      if(this.quiet>1 || s.cue==="edit" || s.tool)this.visual=0;
    }
    this.steps++;
  }

  plan(route:Route, s:Observation, frame:RetentionFrame):RoutePlan {
    const {groups,input,bytes,reusable,prices,maxBytes,maxInput}=frame;
    const last=groups.at(-1);
    const fallback=planRetention(frame);
    if(!last || fallback.reason==="invalid" || fallback.reason==="infeasible" || frame.wholeTier)
      return fallback;
    const drop=groups.reduce((a,g)=>({input:a.input-g.savedTokens,bytes:a.bytes-g.savedBytes}),{input,bytes});
    const release=(reason:string)=>({reason,omit:groups.map(g=>g.id),estimate:drop});
    const keep=(reason:string)=>({reason,omit:[] as number[],estimate:{input,bytes}});
    if(input>(maxInput??Infinity)||bytes>(maxBytes??Infinity)
      ||drop.input>(maxInput??Infinity)||drop.bytes>(maxBytes??Infinity))return fallback;
    const fast=this.predictor.forecast("decay",s);
    const markov=this.predictor.forecast("transition",s);
    const local=this.predictor.forecast("locality",s);
    const option=this.predictor.forecast("option",s);
    const marginal=route==="marginal";
    const dialogue=route==="dialogue" || marginal;
    const question=dialogue && (this.subject || (marginal && this.turnSubject)) &&
      (s.hint==="brief" || s.hint==="detail");
    const direct=s.kind==="text"&&!s.tool&&(s.cue==="compare" || (question && s.cue==="neutral"));
    const ambiguous=s.kind==="text"&&!s.tool&&s.cue==="neutral";
    const active=direct || (ambiguous && !dialogue && (option.defer || (local.defer && this.quiet===0)));
    if(route!=="amortize" && active) {
      // Back off the learned probability while the session is young.
      const weight=Math.min(0.4,this.steps/50);
      const prior=question?(s.hint==="detail"?0.70:0.35):direct?option.probability:option.defer?option.probability:0.24;
      const probability=(1-weight)*prior+weight*(markov.probability+fast.probability)/2;
      // The call itself appears in the next request as cached input.
      const r=last.recall;
      const freshEquivalent=prices.fresh ? r.input-r.output*(1-prices.cached/prices.fresh) : r.input;
      const risk=oneMore({...frame,output:this.answer,groups:[...groups.slice(0,-1),
        {...last,recall:{...r,input:freshEquivalent,probability}}]});
      // The next release might land on the first text-only action. Bound
      // that entire future miss, including history added while deferring.
      const fresh=groups.length>1?0:Math.max(0,reusable-last.start-last.savedTokens);
      // The first eligible quote may already include thousands of tokens
      // from protected tool actions. Only the increase over that quote was
      // caused by our delay. Scope the basis to this exact live occurrence.
      const basisFresh=this.basis?.group===last.id ? Math.min(this.basis.fresh,fresh) : fresh;
      const exposure=(prices.fresh-prices.cached)*(fresh-(marginal?basisFresh:0));
      const confirmed=direct || (option.defer && this.visual>0 && this.quiet===0);
      const allowed=(!dialogue && route!=="hybrid") || ((confirmed || this.repeat>0.2) &&
        risk.risk+exposure*(1-this.repeat) < risk.value);
      if(allowed && risk.omit.length<groups.length)return {reason:direct?"compare":"bridge",omit:risk.omit,
        basis:marginal?{group:last.id,fresh:basisFresh}:undefined,
        estimate:{input:drop.input+last.savedTokens,bytes:drop.bytes+last.savedBytes}};
    }
    if(route==="blend" || route==="hybrid" || dialogue)return release("exit");
    // Reprice the whole changed suffix exactly once. A single mandatory
    // earlier edit can remove most or all of this opportunity cost.
    const saved=input-drop.input;
    const lost=Math.max(0,reusable-groups[0].start);
    const miss=(prices.fresh-prices.cached)*(lost-saved);
    const rent=prices.cached*saved;
    const span=Math.max(this.textSpan,this.quiet);
    const horizon=Math.ceil(Math.max(4,span, (fast.horizon+markov.horizon)/2));
    if(rent>0 && miss>rent*horizon)return keep("prefix");
    return release("exit");
  }
}
