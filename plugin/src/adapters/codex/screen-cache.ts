// Evidence for pricing an optional stay. This is never an authorization
// to restore an image. Only the active socket's confirmed deltas can extend
// its trace. Transport metadata and response IDs are deliberately excluded.
import { createHash } from "node:crypto";
import type { Advice, CacheRun } from "../../core/cache-feedback.ts";

type Json = Record<string,any>;
type Point = { bytes:number; hash:string };
export type ScreenTrace = {
  header:string[]; hash:string; bytes:number; points:Point[]; closed:boolean;
  text:number; messages:Point[]; count:number; matched?:string;
};
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const maxBytes=4*1024**2;
const toolOutput=(v:Json)=>v.type==="function_call_output"||v.type==="custom_tool_call_output";
function checkpoint(points:Point[],bytes:number,hash:string) {
  const point={bytes,hash};
  if(points.length<64)points.push(point);
  else points[63]=point;
}

export function screenHeader(json:Json,previous?:ScreenTrace) {
  return ["model","instructions","tools"].map((key,i)=>
    previous && !(key in json) ? previous.header[i] : hash([json[key]]));
}

// Use one ordered chain for ordinary writing and tool data (including
// source). The separate counters keep the log eligibility boundary in
// original tool bytes. Do not count base64, response ids or WS metadata.
export function screenTrace(json:Json,previous?:ScreenTrace,boundary?:string):ScreenTrace {
  const trace:ScreenTrace={header:screenHeader(json,previous),hash:previous?.hash??"",bytes:previous?.bytes??0,
    text:previous?.text??0,count:previous?.count??0,messages:previous?.messages.slice()??[],
    closed:previous?.closed??false,points:previous?.points.slice()??[]};
  if(trace.closed)return trace;
  for(const item of json.input as Json[]) {
    if(!item)continue;
    if(++trace.count>4096){trace.closed=true;break;}
    if(item.type==="additional_tools") {
      trace.hash=hash([trace.hash,item.type,item.tools]);
      continue;
    }
    // The assistant's function calls need not appear in a WS delta.
    // Only price text that was actually observed behind the screen.
    const tool=toolOutput(item);
    if(!tool&&item.type!=="message")continue;
    const content=tool?item.output:item.content;
    const parts=typeof content==="string"?[content]:Array.isArray(content)?
      content.flatMap(p=>typeof p?.text==="string"?[p.text]:[]):[];
    const n=parts.reduce((sum:number,v:string)=>sum+Buffer.byteLength(v),0);
    if(trace.text+trace.bytes+n>maxBytes){trace.closed=true;break;}
    trace.hash=hash([trace.hash,item.type,item.role,item.call_id,parts]);
    // A long session may append beyond the last sparse checkpoint. In
    // that case remember the confirmed digest as we pass it, in one scan.
    if(boundary===trace.hash)trace.matched=boundary;
    if(!n)continue;
    if(tool)checkpoint(trace.points,trace.bytes+=n,trace.hash);
    else checkpoint(trace.messages,trace.text+=n,trace.hash);
  }
  return trace;
}

function common(before:ScreenTrace,now:ScreenTrace,key:"messages"|"points") {
  if(before.header.some((value,i)=>value!==now.header[i]))return 0;
  if(now.matched===before.hash)return key==="messages"?before.text:before.bytes;
  let shared=0;
  for(const [i,p] of now[key].entries()){
    if(p.hash!==before[key][i]?.hash)break;
    shared=p.bytes;
  }
  return shared;
}

export function sharedToolBytes(before:ScreenTrace,now:ScreenTrace) {
  return common(before,now,"points");
}

// The two counters cover the same ordered prefix, but only tool data
// determines which rows can be considered for a verified excerpt.
export function contextAfter(input:Json[],start:number,first:number,before:ScreenTrace,now:ScreenTrace,discount=0) {
  let balance=sharedToolBytes(before,now),tools=balance,end=0;
  let messages=common(before,now,"messages");
  for(let i=0;i<input.length&&(i<=first||i<start&&balance>0);i++) {
    const item=input[i];
    if(!item)continue;
    const tool=toolOutput(item);
    if(!tool&&(i>first||item.type!=="message"))continue;
    const content=tool?item.output:item.content;
    let n=0;
    if(typeof content==="string")n=Buffer.byteLength(content);
    else if(Array.isArray(content))for(const p of content)
      if(typeof p?.text==="string")n+=Buffer.byteLength(p.text);
    if(tool) {
      balance-=n;
      if(i<=first)tools=balance;
      if(i<start&&balance>=0&&n)end=i+1;
    } else messages-=n;
  }
  tools=Math.max(0,tools-discount);
  return {tools,shared:tools+Math.max(0,messages),end};
}

// A stress heuristic, not a provider TTL. Compare the value of a possible
// prefix hit with the visual tokens charged even when the prefix is cold.
// In writing, price a shorter window: missing a cold opportunity can force
// a second rewrite when the user eventually releases the pictures. A
// recent visual comparison also carries the cost of a possible re-fetch.
const writingHorizon=120_000;
function reuseWeight(idleMs:number,review:boolean,advice:Advice) {
  const horizon=review?300_000:writingHorizon;
  const prior=1/(1+(idleMs/horizon)**2);
  return advice==="cold"?0:advice==="hot"?Math.max(0.8,prior):prior;
}
// Compare marginal costs from one possible break. Replayed code, prose
// and tool results cost the same. Only verified savings in the proposed
// render can reduce that amount. Never charge an earlier prefix twice.
export type ContextPrice={
  idle:number;advice:Advice;visual:number;shared:number;
  review?:boolean;writing?:number;previous?:number;other?:number;lookup?:boolean;
};
export function priceContext(q:ContextPrice,removed=0) {
  const p=reuseWeight(q.idle,!!q.review,q.advice);
  const retired=removed/4+q.visual;
  const writing=q.writing??0;
  // Future uses are charged at the cached rate. A direct visual request
  // can cost an immediate extra round trip. Treat that input as cached
  // too, even after a long pause. A log lookup may add a page of text.
  const carry=retired*(20-19*p+Math.min(4,writing/2));
  const rewrite=p*19*(Math.max(0,q.shared-removed)+(q.other??0))/4;
  const reserve=q.lookup?Math.max(0,(q.previous??0)-retired)+20*(520+(removed?1024:0))+100*50:0;
  return {carry,rewrite,reserve,keep:carry<rewrite+reserve};
}

export function worthKeeping(idle:number,shared:number,visual:number,review=false,advice:Advice="unknown") {
  if(idle<0||idle>=30*60_000||shared<Math.max(8192,visual*4))return false;
  return priceContext({idle,shared,visual,review,advice}).keep;
}

export function cheaperToRelease(q:ContextPrice&{writing:number;removed:number;other:number}) {
  if(q.writing<2||q.removed<=0||q.removed>q.shared)return false;
  const cost=priceContext({...q,other:Math.max(q.other,512*(q.writing+1)),lookup:true},q.removed);
  return cost.carry>cost.rewrite+cost.reserve;
}

// Only reductions already observed on a repeated prefix earn credit.
// All values use the same relative units as priceContext. A normal
// provider cache hit alone is not a saving attributable to CAM.
export function riskBudget(run:CacheRun) {
  const spent=run.cached+20*run.uncached;
  const b=run.balance;
  if(![run.cached,run.uncached,...(b?Object.values(b):[])].every(v=>Number.isSafeInteger(v)&&v>=0))return 0;
  const extra=b?b.addedCached+20*b.added+19*b.lost+5000*b.lookups:0;
  const net=(b?.avoided??0)-extra;
  const committed=b?.reserved??0;
  if(!Number.isSafeInteger(spent)||!Number.isSafeInteger(extra))return 0;
  // A cache break or a retrieval must not increase the next allowance.
  // Use at most a fifth of the remaining spend without savings, then
  // share half the surplus up to the old ceiling. Lock prior exposure.
  const base=Math.max(0,spent-extra);
  return Math.max(0,Math.min(base/3,base/5+Math.max(0,net)/2)-committed);
}

// No log read-back is possible. A verified change will eventually reprice
// the whole suffix if the cache survives. Compare two possible endings
// without assuming that a withdrawal or another tool call will happen.
// Stop/expire: paying now can lose the full rewrite. Busy continuation:
// paying later can add at most that same rewrite to a large turn. The
// previous tool work provides a scale, not a prediction of the next call.
export function balancePeak(q:ContextPrice&{
  previous:number;writing:number;run:CacheRun|undefined;incoming:number;tools:number;other:number;
}) {
  if(!q.run||q.advice!=="hot"||q.run.gap<writingHorizon||q.writing<2||q.idle>q.run.gap||
      q.tools<8192||q.previous<=0)return false;
  const {carry,reserve}=priceContext({...q,lookup:true});
  const change=19*(q.tools+q.other)/4;
  const exposure=Math.ceil(change+reserve);
  if(!Number.isSafeInteger(exposure)||exposure<=0||exposure>Math.min(riskBudget(q.run),q.previous*20/2))return false;
  const now=20*q.incoming/4;
  const burst=20*(q.tools/4+q.visual);
  const stop=Math.max(0,change-carry);
  const busy=carry+Math.min(change,Math.max(0,burst-now));
  return busy>stop?exposure:false;
}
