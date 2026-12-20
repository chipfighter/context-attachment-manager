// Abstract mixed histories. Only compare completed pairs. For real rendering,
// permission checks and local MCP, see eval-v20-upload.ts.
import assert from "node:assert/strict";
import type { RetentionGroup } from "../../plugin/src/core/retention.ts";
import { KEEP_IN_TURN, BATCH_IN_TURN } from "../../plugin/src/core/session.ts";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";
import { Predictor, predictedPlan, type Method } from "./eval-v20-predict.ts";
import { Router, isRoute, type Route, type Observation, type Basis } from "./eval-v20-router.ts";
import { followUp, revisit } from "./eval-v20-cue.ts";
import { forecastFromPast } from "./eval-v20-timing.ts";
import { relative } from "./eval-v20-upload.ts";
import type { WorkStep } from "./eval-v20-workloads.ts";
import { boundaryMode, protectPrefix, SUMMARY_TOKENS, type Admissions, type BoundaryMode } from "./eval-v20-boundary.ts";

export type Policy = "native" | "early" | "visual" | "streak" | Method | Route | BoundaryMode;
export type Delivery = {
  step: number; cause: "delta" | "full" | "disconnect" | "rollover" | "compact";
  imageTokens: number; attempts: number; prefetched: boolean; emergency: number;
};
export type Options = {
  maxBytes?: number; maxInput?: number;
  blind?: boolean; // no text cues
  uses?: number; // remembered details suffice after this many comparisons per image
  // Counterfactual only. Allow a fresh tool batch to stay across turns.
  copies?: "any" | "repeat";
  message?: boolean; // a changed image also invalidates its upload wording
  firstGap?: number; // extra uncacheable prefix at the first upload rewrite
  incremental?: boolean; // freeze old items for same-turn WS deltas
  ingress?: number; // raw full replay limit, independent of upstream
  compactAt?: number; // hypothetical host soft trigger before a new turn
  reopen?: boolean; // native can recover old files after compaction
  interruptAt?: number; // failed compaction attempt, zero-based step
  singleFrame?: boolean; // diagnostic only: one explicitly requested singleton tool frame
  followFrame?: boolean; // diagnostic only: at most two consecutive questions
  marginalFrame?: boolean; // exclude the protected turn's prior tool work from the exit risk
  tailFrame?: boolean; // hypothetical local copy appended to an explicit return question
  fitReplay?: boolean; // experimental exception to batch size on a known full-body overflow
  reconnectLoss?: number; // stress only, fraction of the surviving WS prefix lost on reconnect
  delivered?: (event: Delivery) => void;
  // Synthetic scaled default, separate from an explicit ingress limit.
  historyBudget?: number;
  defer?: (info:{replayBytes:number;active:number;retiring:number;extraUrlBytes:number})=>boolean;
};
type Part = { tokens: number; bytes: number; raw?:number; omitted?:number; turn?: number; repeated?: boolean;
  source?: "upload" | "capture" | "copy"; ids?: number[] };
const words = (tokens:number):Part => ({tokens,bytes:tokens*4+48});
const hidden = (part:Part) => ({...words((part.source === "capture"?14:28)*part.ids!.length),raw:part.bytes,
  omitted:part.source==="copy"?0:part.bytes-80*part.ids!.length});
const tokens = (parts:Part[]) => parts.reduce((n,p)=>n+p.tokens,0);
const bytes = (parts:Part[]) => parts.reduce((n,p)=>n+p.bytes,0);
const rawBytes = (parts:Part[]) => parts.reduce((n,p)=>n+(p.raw??p.bytes),0);
function common(prev:Part[], next:Part[]) {
  let i=0, sum=0;
  while(i<prev.length && prev[i]===next[i]) sum+=prev[i++].tokens;
  return sum;
}

export function replayMixed(steps:readonly WorkStep[], policy:Policy, opts:Options={}) {
  const native=policy==="native";
  if(opts.reconnectLoss!==undefined)assert(opts.incremental && opts.reconnectLoss>=0 && opts.reconnectLoss<=1);
  const boundary=boundaryMode(policy)?policy:null;
  if(boundary && opts.copies)throw Error("Anchors require original uploads");
  let router=new Router();
  const route=boundary==="boundary"||boundary==="window"?"dialogue":boundary?"marginal":isRoute(policy)?policy:null;
  let predictor = new Predictor();
  let admissions:Admissions={through:-1}, basis:Basis|undefined;
  let maxAction=0,maxActionBytes=0,maxBatch=0,maxBatchBytes=0;
  let nextCompact=opts.compactAt??Infinity, growth=0;
  let shots=0, previousShots=0;
  let peakIngress=0,peakWire=0,deltas=0,full=0;
  let releasedAtSummary=0, frozen=0;
  const original: Part[] = [], history:Part[]=[words(native?7000:7100)];
  const events: LedgerEvent[] = [], past:{images:number}[]=[];
  const known = new Map<number,number>();
  const trace: {step:number; retired:number[]; held:number[]; missing:number[]; reason:string;
    changed:boolean; lost:number; saved:number; settlement:number}[]=[];
  let prev:Part[]=[], turn=0, calls=0;
  let rewritten=false;
  let singleScreen=false;
  function ingressBlocked(parts:Part[]) {
    if(native)return false;
    if(opts.ingress!==undefined && rawBytes(parts)>opts.ingress)return true;
    const base=opts.historyBudget;
    if(!base || rawBytes(parts)<=base)return false;
    if(opts.incremental || policy!=="window" || rawBytes(parts)>2*base || bytes(parts)>base)return true;
    // Give credit only after consuming a complete eligible old batch.
    // Conservatively exclude the first 1/16 of the base from credit.
    let used=0,old=0;
    for(const p of parts){
      used+=p.raw??p.bytes;
      if(used>base+Math.max(0,old-base/16))return true;
      old+=p.omitted??0;
    }
    return false;
  }
  function finish(failure: null | {at:number; kind:string; limit:string}) {
    const {total,rows}=ledger(events,relative);
    // One identical extra text request after retiring all eligible images.
    // Kept apart from the task ledger, including when that send cannot fit.
    const tail=history.map(p=>p.ids&&!native?hidden(p):p);
    const final=tokens(tail)+80;
    const close=failure || final>(opts.maxInput??Infinity) || bytes(tail)+words(80).bytes>(opts.maxBytes??Infinity)
      || ingressBlocked([...tail,words(80)])?
      null:final+19*(80+(trace.at(-1)?.settlement??0))+3200;
    return {failure, trace, rows, total, cost:failure?null:total.cost, close,
      wire:{peakIngress,peakWire,deltas,full},releasedAtSummary,frozen};
  }
  function batch(ids:number[],source:Part["source"]):Part {
    return {turn,source,ids,repeated:source==="copy" && predictor.repeated(ids),tokens:tokens(ids.map(i=>original[i])),
      bytes:bytes(ids.map(i=>original[i]))};
  }

  for (const [step,s] of steps.entries()) {
    const signal:Observation={kind:s.kind,cue:opts.blind?"neutral":s.cue,tool:s.sameTurn,
      hint:opts.blind || s.sameTurn || s.kind==="capture" ? "unknown" : followUp(s.prompt)};
    const continuation=s.kind==="capture" || !!s.sameTurn;
    if(!continuation){turn++;previousShots=shots;shots=0;}
    if(s.kind==="capture")shots++;
    const question=signal.hint==="brief" || signal.hint==="detail";
    // Compaction is an external completed-turn event. Do not manufacture
    // a summary on overflow. Charge the request and the following rebuild.
    if(!continuation && step && tokens(history)>=nextCompact){
      const request=[...history,words(24)];
      const input=tokens(request), body=bytes(request);
      if(ingressBlocked(request))
        return finish({at:step,kind:"compact",limit:"ingress"});
      if(input>(opts.maxInput??Infinity) || body>(opts.maxBytes??Infinity))
        return finish({at:step,kind:"compact",limit:input>(opts.maxInput??Infinity)?"input":"bytes"});
      peakIngress=Math.max(peakIngress,rawBytes(request));
      peakWire=Math.max(peakWire,body);
      full++;
      const failed=opts.interruptAt===step;
      opts.delivered?.({step,cause:"compact",imageTokens:tokens(request.filter(p=>p.ids)),
        attempts:1,prefetched:false,emergency:0});
      events.push({step,kind:"compact",attemptId:String(events.length),source:"estimate",
        status:failed?"incomplete":"completed",input,cached:common(prev,request),write:0,
        output:failed?5:SUMMARY_TOKENS,bytes:body});
      if(!failed){
        singleScreen=false;
        if(!native)releasedAtSummary+=history.filter(p=>p.source==="upload").length;
        const kept=native && !opts.reopen ? history.filter(p=>p.source && p.source!=="copy") : [];
        const summary=words(SUMMARY_TOKENS+(native?0:original.length*28));
        history.splice(1,history.length-1,summary,...kept);
        admissions={through:-1};
        basis=undefined;
        router=new Router();
        predictor=new Predictor();
        past.length=0;
        calls=0;
        growth=0;
        nextCompact=Math.max(opts.compactAt!,tokens(history)+1024);
      }
    }
    history.push(words(s.text));
    const fresh=Array.from({length:s.images},()=>{
      original.push({tokens:s.imageTokens,bytes:s.imageBytes+80});
      return original.length-1;
    });
    if(fresh.length) history.push(batch(fresh,s.kind==="capture"?"capture":"upload"));
    if(fresh.length)singleScreen=s.kind==="capture" && original.length===1;

    const retired:number[]=[], candidates:number[]=[], frames:number[]=[];
    let rollover=false, prefetched=false, emergency=0;
    function omit(i:number) {
      retired.push(...history[i].ids!);
      if(opts.message && history[i].source==="upload")history[i-1]={...history[i-1]};
      history[i]=hidden(history[i]);
    }
    if(!native) {
      for(const [i,p] of history.entries()){
        if(!p.ids)continue;
        if(p.turn===turn){
          if(p.source==="capture") frames.push(i);
        } else if((opts.singleFrame || opts.followFrame) && policy==="window" && p.source==="capture" &&
          ((p.turn===turn-1 && previousShots===1) || (opts.followFrame && p.turn===turn-2 && previousShots===0)) &&
          (continuation || (s.kind==="text" && question && (!opts.followFrame || signal.cue!=="edit")))){
          candidates.push(i);
        } else if(p.source==="upload" || (p.source==="copy" && (opts.copies==="any" ||
          (opts.copies==="repeat" && p.repeated)))) candidates.push(i);
        else omit(i);
      }
      // Same-turn screenshots are single-frame tool actions. Never defer a
      // mandatory wave or allow a prediction to remove the working set.
      // Keep the normal 15/25/... schedule based on original actions even
      // after shedding a few of them on a pressured full replay. A persisted
      // omission can satisfy part of a wave but never postpone its trigger.
      const seen=opts.fitReplay ? shots : frames.length;
      const retiring=Math.floor((seen-KEEP_IN_TURN)/BATCH_IN_TURN)*BATCH_IN_TURN-(seen-frames.length);
      if(retiring>0) {
        const batch=frames.slice(0,retiring);
        const wait=policy==="window" && opts.incremental && !s.reset && !!prev.length && opts.defer &&
          (s.kind!=="capture" || opts.defer({replayBytes:rawBytes(history),active:frames.length,retiring,
            extraUrlBytes:batch.reduce((n,i)=>n+history[i].bytes-80,0)}));
        if(!wait){
          rollover=!!opts.incremental && !!prev.length && !s.reset;
          for(const i of batch) omit(i);
        }
      }
    }

    let reason:string=policy;
    let nextBasis:Basis|undefined, nextAdmissions=admissions;
    const delta=!!opts.incremental && continuation && prev.length>0 && !s.reset && !retired.length;
    const before=common(prev,history), size=tokens(history);
    if(candidates.length && delta){
      reason="append";
      frozen++;
      nextBasis=basis;
    }else if(candidates.length) {
      const forecast = policy==="visual" || policy==="streak" ?
        {...forecastFromPast(past,calls,policy==="streak"),defer:true} :
        policy==="early" || policy==="native" ? {defer:false,probability:0,horizon:1} :
        isRoute(policy) || boundaryMode(policy) ? {defer:true,probability:0,horizon:1} :
        predictor.forecast(policy,signal);
      if(!forecast.defer) {
        reason="release";
        for(const i of candidates) omit(i);
      } else {
        let start=0, at=0;
        const groups:RetentionGroup[]=candidates.map(i=>{
          const p=history[i], label=hidden(p);
          while(at<i)start+=history[at++].tokens;
          return {id:i,start:start-(opts.message && p.source==="upload"?history[i-1].tokens:0),savedTokens:p.tokens-label.tokens,
            savedBytes:p.bytes-label.bytes,recall:{calls:1,probability:forecast.probability,
              input:(p.source==="copy"?p.tokens:Math.round(p.tokens/p.ids!.length))+80,output:60}};
        });
        const frame={groups,horizon:forecast.horizon,input:size,bytes:bytes(history),
          reusable:before,output:32,prices:{fresh:20,cached:1,output:100},
          maxInput:opts.maxInput,maxBytes:opts.maxBytes};
        const screen=history[candidates.at(-1)!].source==="capture";
        const request=screen && question && signal.cue==="neutral"?{...signal,cue:"compare" as const}:signal;
        const mode=screen && opts.followFrame && opts.marginalFrame?"marginal":route;
        const plan=mode?router.plan(mode,request,frame):predictedPlan(frame,policy,forecast.defer);
        assert.notEqual(plan.reason,"invalid");
        // A linked tool action cannot revise a decision at the start of
        // this turn. Do not speculate on an open-ended "inspect" action.
        const locked=policy==="window" && opts.incremental && !question;
        const budget=boundary?protectPrefix(screen?"reserve":boundary,frame,admissions,locked?candidates:plan.omit,
          {tokens:Math.max(maxBatch,maxAction)+128,bytes:Math.max(maxBatchBytes,maxActionBytes)+512},
          nextCompact,growth/Math.max(1,past.length)):null;
        const decision=budget??plan;
        if(budget)nextAdmissions=budget.next;
        if("basis" in plan && plan.basis && !decision.omit.includes(plan.basis.group))nextBasis=plan.basis;
        reason=budget && budget.reason!=="transient"?budget.reason:locked?"turn":plan.reason;
        for(const i of decision.omit) omit(i);
      }
    }
    // Only after normal selection fails to fit a full replay. Do not turn
    // a valid delta into a larger request or relax an ingress limit. The
    // fixture uses replaceable, unpinned captures grouped by action.
    if(opts.fitReplay && policy==="window" && !delta && opts.maxBytes!==undefined &&
      bytes(history)>opts.maxBytes) {
      const active=frames.filter(i=>history[i].ids);
      for(const i of active.slice(0,Math.max(0,active.length-KEEP_IN_TURN))){
        if(bytes(history)<=opts.maxBytes || prev[i]!==history[i])break;
        omit(i);
        emergency++;
      }
    }
    const saved=size-tokens(history);
    // No editing an old placeholder. This experiment assumes permission,
    // verified local access and exactly one prior image in the entire task.
    // Charge both a new copy and the text needed to identify its source.
    if(opts.tailFrame && policy==="window" && !continuation && singleScreen && !opts.blind &&
      !s.reset && !prev.some(p=>p.source==="capture") && revisit(s.prompt)){
      const copy=batch([0],"copy");
      const next=[...history,words(20),copy];
      if(!ingressBlocked(next) && tokens(next)+maxAction+128<=(opts.maxInput??Infinity) &&
        bytes(next)+maxActionBytes+512<=(opts.maxBytes??Infinity)){
        history.push(...next.slice(history.length));
        prefetched=true;
      }
    }
    // Decision has finished. Neither the true targets, phase, retry nor the
    // cache effect of a reconnect is observable by the forecaster.
    const visible=new Set(history.flatMap(p=>p.ids??[]));
    assert.ok(fresh.every(id=>visible.has(id)));
    const missing=s.targets.filter(id=>!visible.has(id) && (known.get(id)??0)<(opts.uses??Infinity));
    const changed=candidates.some(i=>!history[i].ids && prev[i].source==="upload");
    const gap=changed && !rewritten ? opts.firstGap??0 : 0;
    const warm=Math.max(0,common(prev,history)-gap);
    const loss=s.reset || rollover ? opts.reconnectLoss ?? (s.reset?1:0) : 0;
    const hits=warm-Math.round(warm*loss);
    rewritten ||= changed;
    const point={step,retired,held:candidates.flatMap(i=>history[i].ids??[]),missing,reason,
      changed, lost:s.reset?0:before-warm,saved,settlement:0};
    trace.push(point);
    function send(kind:"request"|"recall", output:number) {
      const append=kind==="recall"?!!opts.incremental:delta;
      if(append)assert.ok(prev.every((p,i)=>p===history[i]));
      const outbound=append?history.slice(prev.length):history;
      const input=tokens(history), body=bytes(outbound), incoming=rawBytes(outbound);
      peakIngress=Math.max(peakIngress,incoming);
      peakWire=Math.max(peakWire,body);
      if(ingressBlocked(outbound))return {at:step,kind,limit:"ingress"};
      if(input>(opts.maxInput??Infinity))return {at:step,kind,limit:"input"};
      if(body>(opts.maxBytes??Infinity))return {at:step,kind,limit:"bytes"};
      if(append)deltas++;else full++;
      const retry=!!s.retry && kind==="request";
      opts.delivered?.({step,cause:append?"delta":s.reset?"disconnect":rollover?"rollover":"full",
        imageTokens:tokens(history.filter(p=>p.ids)),prefetched:kind==="request" && prefetched,
        attempts:retry?2:1,emergency:kind==="request"?emergency:0});
      const cached=kind==="request"?hits:common(prev,history);
      const log=(failed:boolean)=>events.push({step,kind,attemptId:String(events.length),
        source:"estimate",status:failed?"failed":"completed",retry:retry && !failed,input,cached,bytes:body,
        output:failed?0:output,write:0});
      // Stress case: a lost response costs its input. Commit only once.
      if(retry)log(true);
      log(false);
      history.push(words(output));
      prev=history.slice();
      return null;
    }
    const answer=(s.output??32)+(native?0:s.images*(s.kind==="capture"?4:18));
    let blocked=send("request",missing.length?60:answer);
    if(blocked)return finish(blocked);
    if(missing.length){
      history.push(words(20),batch(missing,"copy"));
      blocked=send("recall",answer);
      if(blocked)return finish(blocked);
      calls++;
    }
    for(const id of s.targets)known.set(id,(known.get(id)??0)+1);
    predictor.commit(signal,missing);
    basis=nextBasis;
    admissions=nextAdmissions;
    router.commit(signal,missing,answer,basis);
    growth+=s.text+answer;
    if(fresh.length){
      maxBatch=Math.max(maxBatch,s.imageTokens*fresh.length);
      maxBatchBytes=Math.max(maxBatchBytes,(s.imageBytes+80)*fresh.length);
    }
    if(continuation){
      maxAction=Math.max(maxAction,s.text+s.images*s.imageTokens+answer);
      maxActionBytes=Math.max(maxActionBytes,words(s.text).bytes+s.images*(s.imageBytes+80)+words(answer).bytes);
    }
    if(!native) {
      // Net fresh tokens if the next user request releases everything.
      const first=history.findIndex(p=>p.ids);
      if(first>=0){
        const at=opts.message && history[first].source==="upload"?first-1:first;
        point.settlement=tokens(history.slice(at).map(p=>p.ids?hidden(p):p));
        if(!rewritten && history.some(p=>p.source==="upload"))
          point.settlement+=Math.min(opts.firstGap??0,tokens(history.slice(0,at)));
      }
    }
    past.push({images:s.images});
  }
  return finish(null);
}
