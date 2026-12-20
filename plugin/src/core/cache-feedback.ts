// Session-local, passive prompt cache feedback. The learner sees only
// counts, elapsed times and digests of comparable delivered requests.
import { createHash } from "node:crypto";

export type CacheUsage={inputTokens:number;cachedTokens?:number;cacheWriteTokens?:number};
export type Feedback=(usage?:CacheUsage)=>void;
export type FeedbackStage=(commit:Feedback)=>void;
export type Advice="hot"|"cold"|"unknown";
export type Stamp={count:number;digest:string;bytes:number};
// Estimated differences against forwarding the same history, not all
// provider cache hits. Keep counts, never the history or image ids.
export type InputChange={tokens:number;lookup:boolean};
type Balance={avoided:number;added:number;addedCached:number;lost:number;lookups:number;reserved:number};
export type CacheRun={cached:number;uncached:number;gap:number;balance?:Readonly<Balance>};
export interface CacheObserver {
  readonly previousInput?:number;
  readonly previousCount?:number;
  advise():Advice;
  hotRun(limit:number):CacheRun|undefined;
  countOnly():Feedback;
  reserve(amount:number):void;
  submit(stamp:Stamp,matches:(prior:Stamp)=>boolean,delta?:boolean,change?:InputChange):Feedback;
}

type Evidence={at:number;gap:number;result:"hot"|"cold"};
type State={variant:string;at:number;last?:Stamp;input:number;samples:Evidence[];cached:number;uncached:number;
  difference:number;balance?:Balance};
const sessions=new Map<string,State>();
const digest=(fields:unknown[])=>createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const maxAge=30*60_000;
const comparable=(n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>=0;

export function observer(platform:string,transport:"ws"|"http",dir:string,thread:string,model:unknown,
  partition?:unknown):CacheObserver|undefined {
  if(!dir||!thread||!platform||typeof model!=="string"||!model.trim()||model.length>256)return;
  const key=digest([dir,platform,transport,thread]);
  let variant:string;
  try {variant=digest([model,partition]);} catch {return;}
  const captured=sessions.get(key),now=Date.now();
  const prior=captured?.variant===variant&&now>=captured.at&&now-captured.at<maxAge?captured:undefined;
  const gap=prior?now-prior.at:0;
  const comparableHit=(s:Evidence)=>s.result==="hot"&&now-s.at<maxAge&&gap<=Math.max(30_000,s.gap*1.5);
  function advise():Advice {
    if(!prior?.last||sessions.get(key)!==captured)return "unknown";
    // Longer confirmed hits support shorter gaps. A miss after a long
    // break says little about the next immediate request. Do not use a
    // stale majority against a fresh reversal.
    let latest:Advice="unknown";
    for(const sample of prior.samples) {
      if(now-sample.at>=maxAge)break;
      if(sample.result==="hot"?!comparableHit(sample):
        Math.max(30_000,gap)<sample.gap*0.75)continue;
      if(latest!=="unknown")return latest===sample.result?latest:"unknown";
      latest=sample.result;
    }
    return "unknown";
  }
  let reserved=0;
  function reserve(amount:number){if(comparable(amount))reserved=amount;}
  function submit(stamp:Stamp,matches:(prior:Stamp)=>boolean,delta=false,change?:InputChange):Feedback {
    // Evaluate now. The callback must not close over previous wire items.
    const eligible=!delta && !!prior?.last && prior.input>=2048 && stamp.count>prior.last.count &&
      stamp.bytes>prior.last.bytes && matches(prior.last);
    return settle(key,variant,captured,prior,gap,stamp,eligible,delta,change,reserved);
  }
  // Limit evidence to the current batch. A long-lived prefix in an
  // earlier phase does not establish the lifetime of a newer suffix.
  function hotRun(limit:number) {
    if(!prior||!Number.isSafeInteger(limit)||limit<2||advise()!=="hot")return;
    const recent=prior.samples.slice(0,limit).filter(comparableHit);
    if(recent.length<2)return;
    return {gap:Math.max(...recent.map(s=>s.gap)),cached:prior.cached,uncached:prior.uncached,
      ...(prior.balance&&{balance:{...prior.balance}})};
  }
  // A text-only prelude contributes to the cost envelope. It cannot
  // provide a verified append or evidence about a future image prefix.
  const countOnly=()=>settle(key,variant,captured,prior,gap,undefined,false,false);
  return {advise,submit,hotRun,countOnly,reserve,previousInput:prior?.input,previousCount:prior?.last?.count};
}

function settle(key:string,variant:string,captured:State|undefined,prior:State|undefined,
  gap:number,stamp:Stamp|undefined,eligible:boolean,delta:boolean,change?:InputChange,reserved=0):Feedback {
  let done=false;
  const tokens=change&&Number.isSafeInteger(change.tokens)?change.tokens:0;
  const lookup=change?.lookup===true;
  return usage=>{
    if(done||sessions.get(key)!==captured)return;
    done=true;
    const at=Date.now();
    const input=usage?.inputTokens,read=usage?.cachedTokens;
    const valid=comparable(input)&&input>0&&comparable(read)&&read<=input&&
      (!stamp||(comparable(stamp.count)&&stamp.count>0&&comparable(stamp.bytes)&&stamp.bytes>0&&
      typeof stamp.digest==="string"&&stamp.digest.length>0&&stamp.digest.length<=128));
    let samples:Evidence[]=[];
    // Input already charged remains part of this session's cost even
    // when we rewrite a prefix. Only comparable appends can prove reuse.
    // Missing usage, a different variant and expiry reset both counters.
    let cached=valid?read:0, uncached=valid?input-read:0;
    let balance:Balance|undefined,difference=0;
    const previous=valid&&prior&&at>=prior.at&&at-prior.at<maxAge?prior:undefined;
    if(valid&&(previous?.balance||reserved||tokens||lookup)) {
      balance=previous?.balance?{...previous.balance}:{avoided:0,added:0,addedCached:0,lost:0,lookups:0,reserved:0};
      const last=previous?.difference??0;
      difference=delta?last+tokens:tokens;
      // Never award the first rewrite, a retry or a socket continuation.
      // On a verified append credit at most the reduction present twice,
      // even if the actual provider would have charged the full rate.
      if(lookup) {
        balance.added+=input-read;
        balance.addedCached+=read;
        balance.lookups++;
      } else {
        if(eligible&&previous&&input>=previous.input) {
          balance.avoided+=Math.max(0,Math.min(difference,last));
          const extra=Math.max(0,-difference);
          const repeated=Math.min(extra,Math.max(0,-last),read);
          balance.addedCached+=repeated;
          balance.added+=extra-repeated;
        } else {
          balance.added+=Math.max(0,-tokens);
          if(previous&&!delta&&difference>last)
            balance.lost+=Math.max(0,Math.min(previous.input,input)-read);
        }
      }
      balance.reserved+=reserved;
    }
    if(valid&&previous) {
      cached+=previous.cached;
      uncached+=previous.uncached;
      if(delta) {
        // A live socket may reuse a prefix even when a full resend cannot.
        // Advance the checkpoint without training from that apparent hit.
        samples=previous.samples;
      } else if(eligible&&input>=previous.input) {
        const ratio=Math.min(1,read/previous.input);
        const result=ratio>=0.8?"hot":ratio<=0.2?"cold":undefined;
        // A reversal suspends the old judgement immediately, including
        // evidence collected at a different interval. A second comparable
        // observation is needed to switch directions.
        if(result) {
          const recent=previous.samples[0]?.result===result?previous.samples.slice(0,5):[];
          samples=[{at,gap,result},...recent];
        }
      }
    }
    // Missing counts invalidate the comparison chain. A zero read on a
    // verified append remains a real observation. No payloads on disk.
    sessions.delete(key);
    if(sessions.size>=128)sessions.delete(sessions.keys().next().value!);
    sessions.set(key,{variant,at,last:valid&&stamp?{count:stamp.count,bytes:stamp.bytes,digest:stamp.digest}:undefined,
      input:valid&&stamp?input:0,samples,cached,uncached,difference,balance});
  };
}
