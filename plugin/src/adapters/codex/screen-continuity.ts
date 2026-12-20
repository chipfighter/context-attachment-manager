// A short-lived proof of which screenshots actually left this engine.
// No image, text, request, response id or user-supplied policy is retained.
import { createHash } from "node:crypto";
import type { Selection } from "../../core/selection.ts";
import type { CacheObserver } from "../../core/cache-feedback.ts";
import type { ImageRef } from "../protocols/openai-responses/images.ts";
import { wirePrompt } from "../protocols/handoff.ts";
import { balancePeak, cheaperToRelease, contextAfter, priceContext, worthKeeping, type ScreenTrace } from "./screen-cache.ts";
import { replayItemBytes } from "./request-reader.ts";
import type { ThreadIndex } from "./thread-index.ts";

type Json = Record<string,any>;
type Edge={id:string;item:number;turn:number;signature:string};
type Batch={discount?:number;origin:number;originId:string;count:number;signature:string;pins:number};
type Snapshot = Batch & {
  scope:string; turn:number; confirmedAt:number; through:number; trace:ScreenTrace; reviewed?:number;
  edge?:Edge; previous?:Batch;
};
type Stay={keys:Set<string>;reviewed?:number;discount?:number;previous?:Batch};
export type LogWindow={first:number;id:string;end:number;worth:(bytes:number)=>boolean;keepFrom?:number};
type Plan={stay?:Stay;onCut?:Stay;window?:LogWindow;releaseWithoutReader?:{id:string;amount:number}};
function relatedCopy(index:ThreadIndex,origin:number) {
  if(!index.copies.size)return false;
  const older=new Set(index.images.filter(im=>im.turn!=null&&im.turn<origin).map(im=>im.id));
  return [...index.copies.values()].some(c=>c.turn==null||!older.has(c.of));
}
const accepted = new Map<string,Snapshot>();
const digest=(data:unknown[])=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
const keyOf=(dir:string,index:Pick<ThreadIndex,"threadId">)=>digest([dir,index.threadId]);
const scopeOf=(selection:Selection)=>digest([selection.threadId,selection.autoSince,selection.autoAt]);
const token=(index:ThreadIndex,ref:ImageRef)=>{
  const im=index.byKey.get(ref.key);
  if(!im||!im.replaceable||!ref.base64Chars||im.contentId!==ref.contentId||im.mime!==ref.mime||
    im.source!=="tool"||im.kind!=="tool"||ref.source!=="tool"||ref.kind!=="tool"||ref.fetchedId)return;
  return [im.key,im.id,im.turn,im.item,im.contentId,im.mime];
};
const append=(previous:string,entry:unknown[])=>digest([previous,...entry]);
function group(index:ThreadIndex,origin:number,selection:Selection) {
  const shots=index.images.filter(im=>im.turn===origin);
  const pins=shots.reduce((mask,im,i)=>selection.pinned?.[im.key]?mask|(1<<i):mask,0);
  return {count:shots.length,pins};
}
function store(key:string,prior:Snapshot|undefined,value:Snapshot|undefined) {
  // A speculative render and a late completion cannot overwrite a newer
  // accepted position. Losing the optimization is always safe.
  if(accepted.get(key)!==prior)return;
  accepted.delete(key);
  if(!value)return;
  if(accepted.size>=128)accepted.delete(accepted.keys().next().value!);
  accepted.set(key,value);
}

export type StageScreens=(commit:()=>void)=>void;

export function screenBoundary(dir:string,threadId:string) {
  return accepted.get(keyOf(dir,{threadId}))?.trace.hash;
}

// Holding an open socket does not prove the prefix is still useful. A
// completed text delta on the exact trace does, even after a long tool run.
export function extendScreens(dir:string,threadId:string,previous:ScreenTrace|undefined,
    trace:ScreenTrace,stage:StageScreens) {
  const key=keyOf(dir,{threadId}), prior=accepted.get(key);
  if(!prior||prior.trace!==previous)return;
  stage(()=>store(key,prior,{...prior,trace,confirmedAt:Date.now()}));
}

// Only confirmed, consecutive tool screenshots from a single turn.
// The full path establishes the proof. WS can then append proven images.
export function recordScreens(dir:string,index:ThreadIndex,selection:Selection,refs:ImageRef[],
    stage:StageScreens,trace:ScreenTrace,delta:false|ScreenTrace,kept?:Stay,removed?:ReadonlySet<string>) {
  const key=keyOf(dir,index), prior=accepted.get(key);
  const scope=scopeOf(selection),turn=index.turns,through=index.items!.length;
  if(prior && (prior.turn>turn || prior.through>through))return;
  const clear=()=>{if(prior)stage(()=>store(key,prior,undefined));};
  const origin=kept&&prior?prior.origin:turn;
  if(index.compaction||!refs.length||relatedCopy(index,origin))return clear();
  // A delta can carry an earlier batch across a phase change. Save one
  // verified left edge until the next full render, never a list of images.
  const inherited=delta&&prior?.trace===delta&&prior.scope===scope&&prior.turn===turn?prior:undefined;
  if(inherited&&refs.every(r=>index.copies.has(r.key))&&!relatedCopy(index,inherited.origin))
    return extendScreens(dir,index.threadId,inherited.trace,trace,stage);
  let previous=kept?.previous;
  if(inherited?.origin===turn)previous=inherited.previous;
  else if(inherited&&!inherited.previous){
    // Keep only the immediately preceding batch. A third concurrent
    // batch invalidates the optional joint stay, never a growing chain.
    const {origin,originId,count,signature,pins}=inherited;
    previous={origin,originId,count,signature,pins,discount:inherited.discount};
  }
  if(previous&&!delta) {
    const earlier=previous.origin;
    const active=group(index,earlier,selection);
    if(index.images.some(im=>im.turn===earlier&&removed?.has(im.id)))previous=undefined;
    else previous={...previous,pins:active.pins};
  }
  let edge=inherited?.edge??(previous?prior?.edge:undefined);
  let count=0,signature="";
  if(inherited?.origin===turn) {
    count=inherited.count;
    signature=inherited.signature;
  }
  const sourceTurn=[...index.turnNumbers].find(([,n])=>n===origin)?.[0];
  if(!sourceTurn)return clear();
  const originId=digest([sourceTurn]);
  for(const ref of refs) {
    const im=index.byKey.get(ref.key);
    if(index.copies.has(ref.key)||(!delta&&im?.turn!=null&&im.turn<origin))continue;
    const entry=token(index,ref);
    if(!entry||im?.turn!==origin||removed?.has(im.id)||++count>14)return clear();
    if(!edge&&!selection.pinned?.[im.key])edge={id:im.id,item:im.item,turn:origin,signature:digest(entry)};
    signature=append(signature,entry);
  }
  const actual=group(index,origin,selection);
  if(!count||count!==actual.count)return clear();
  stage(()=>store(key,prior,{scope,turn,origin,originId,through,count,signature,pins:actual.pins,trace,
    edge,previous,discount:kept?.discount??(inherited?.origin===turn?inherited.discount:undefined),reviewed:kept?.reviewed,confirmedAt:Date.now()}));
}

// Intent can veto a stay or make a small visual follow-up worthwhile.
// Only inspect this turn's user message, never a tool output or old reply.
function intent(input:Json[],start:number) {
  const prompt=wirePrompt("codex",input.slice(start))?.prompt;
  if(!prompt||prompt.length>4*1024**2)return "unknown";
  if(/(?:不用|不必|不需要|不要|别|无需|禁止).{0,10}(?:图|画面)|只(?:用|看|保留)?(?:文字|文本)|\b(?:text[ -]only|(?:without|skip|no|don['’]t|do not)\b.{0,35}\b(?:photos?|pictures?|images?|screenshots?))\b/i.test(prompt))return "omit";
  // Pasting a long draft should neither discard a verified prefix nor
  // be treated as a visual request just because the draft mentions images.
  if(prompt.length>4096)return "neutral";
  if(/截图|看图|图[里中上]|那张|再看|颜色|什么色|[左右][上下]角|状态[点灯]|指示灯|\b(?:screenshots?|images?|pictures?|colou?rs?|look again|zoom in|status light|indicator light|previews?)\b/i.test(prompt))return "look";
  if(prompt.length<=100&&/^(?:那|换成|再看下)?第[一二三两\d]+(?:个|张|幅)|^(?:and |what about |how about )?(?:the )?(?:first|other|second|third|last|next)\b/i.test(prompt.trim()))return "another";
  return "neutral";
}

function checkedBatch(index:ThreadIndex,selection:Selection,images:ImageRef[],proof:Batch) {
  const origin=[...index.turnNumbers].find(([,n])=>n===proof.origin)?.[0];
  if(!origin||digest([origin])!==proof.originId)return;
  const actual=group(index,proof.origin,selection);
  if(actual.count!==proof.count||(proof.pins & ~actual.pins)!==0)return;
  const refs=images.filter(ref=>index.byKey.get(ref.key)?.turn===proof.origin);
  if(refs.length!==proof.count)return;
  let signature="",visual=0,bytes=0,first=Infinity,id="";
  const keys=new Set<string>();
  for(const ref of refs) {
    const entry=token(index,ref),im=index.byKey.get(ref.key);
    if(!entry||!im||im.turn!==proof.origin||ref.item!==im.item||keys.has(im.key))return;
    signature=append(signature,entry);
    keys.add(im.key);
    bytes+=ref.base64Chars;
    if(selection.pinned?.[im.key])continue;
    if(ref.item<first){first=ref.item;id=im.id;}
    visual+=Math.max(520,Math.ceil((im.width||1024)/32)*Math.ceil((im.height||1024)/32));
  }
  if(!visual||signature!==proof.signature||bytes>2*1024**2||visual>8192)return;
  return {keys,first,id,visual,bytes};
}

export function planScreens(dir:string,index:ThreadIndex,selection:Selection,json:Json,images:ImageRef[],limit:number,
    trace:ScreenTrace,meter?:CacheObserver):Plan|undefined {
  const proof=accepted.get(keyOf(dir,index));
  const current=index.turns;
  if(!proof||proof.origin>=current||proof.turn<current-1||proof.turn>current||
      proof.scope!==scopeOf(selection)||
      proof.through>index.items!.length||
      relatedCopy(index,proof.origin)||index.compaction||index.interrupted&&[...index.interrupted].some(n=>n>=proof.origin))return;
  const idle=Date.now()-proof.confirmedAt;
  if(idle<0)return;
  if(index.images.some(im=>im.turn==null)||images.some(r=>!index.byKey.has(r.key)&&!index.copies.has(r.key)))return;
  const batch=checkedBatch(index,selection,images,proof);
  if(!batch)return;
  const {first,id,visual,bytes,keys}=batch;
  const start=index.requestTurn!.start;
  const purpose=intent(json.input,start);
  if(purpose==="unknown")return;
  const {shared,tools,end}=contextAfter(json.input,start,first,proof.trace,trace,proof.discount);
  const window:LogWindow|undefined=end>first+1&&tools>=8192?
    {first,id,end,worth:()=>true}:undefined;
  const edge=proof.edge;
  let earlier:LogWindow|undefined;
  if(edge&&edge.item<first&&edge.turn<proof.origin&&
      ![...index.interrupted??[]].some(n=>n>=edge.turn)) {
    const old=images.find(r=>r.item===edge.item&&index.byKey.get(r.key)?.id===edge.id);
    const entry=old&&token(index,old);
    if(old&&entry&&!selection.pinned?.[old.key]&&digest(entry)===edge.signature)
      earlier={first:edge.item,id:edge.id,end,worth:()=>true};
  }
  const release={window:earlier??window};
  if(idle>=30*60_000||purpose==="omit"||index.images.some(im=>(im.turn??0)>proof.origin))return release;

  const recentReview=proof.reviewed!==undefined&&proof.reviewed>=current-1;
  const looking=purpose==="look"||(purpose==="another"&&recentReview);
  const cheap=proof.count<=3&&bytes<=384*1024&&visual<=1560;
  const small=looking&&(idle<300_000||recentReview)&&cheap;
  const advice=meter?.advise()??"unknown";
  const protect=proof.turn===proof.origin||looking||
    (cheap&&(recentReview||visual*10<=(meter?.previousInput??0)));
  const signal=advice==="cold"&&protect?"unknown":advice;
  const retain=small||worthKeeping(idle,shared,visual,looking||recentReview,signal);
  if(!retain&&!(cheap&&looking&&shared>=8192))return release;
  // Include the user's edits, tool calls and assistant drafts behind
  // this image in the cost of a *voluntary* cache break. A draft before
  // it remains reusable. Count the header only for a possible re-fetch.
  const header=replayItemBytes({...json,input:[]});
  let total=header,other=0,context=header,behindEdge=0,incoming=0;
  for(const [i,item] of json.input.entries()) {
    const size=1+replayItemBytes(item);
    total+=size;
    if(i>=start)incoming+=size;
    if(i>=start||item.type==="function_call_output"||item.type==="custom_tool_call_output")continue;
    context+=size;
    if(i>first)other+=size;
    if(earlier&&i>earlier.first)behindEdge+=size;
  }
  if(total>Math.min(4*1024**2,limit*0.6))return release;
  const stay={keys,discount:proof.discount,reviewed:looking?current:proof.reviewed};
  const previous=meter?.previousInput||((context+trace.bytes)/4+visual);
  const quote={idle,shared,visual,previous,advice:signal};
  if(!retain) {
    // A visual request after a pause may pay for another copy immediately.
    // Price that round trip even if no log can be recovered.
    const direct={...quote,review:true,lookup:true};
    if(!priceContext(direct).keep)return release;
    if(window)window.worth=removed=>!priceContext(direct,removed).keep;
  }
  if(earlier) {
    // An earlier break invalidates the price of all later changes. When
    // the two batches are still visible, compare one shared suffix with
    // both sets of pixels. A validated joint excerpt can instead retire
    // just the older batch. No second break is priced in that candidate.
    const old=proof.previous;
    const plan={stay,window:{...earlier,keepFrom:first}};
    if(!old||relatedCopy(index,old.origin)||old.origin!==edge?.turn||advice==="cold")return plan;
    const prior=checkedBatch(index,selection,images,old);
    if(!prior||prior.first!==earlier.first||prior.bytes+bytes>2*1024**2||
        prior.visual+visual>8192||proof.count+old.count>14)return plan;
    const both=contextAfter(json.input,start,prior.first,proof.trace,trace,(old.discount??0)+(proof.discount??0));
    const oldCredit=both.shared-shared;
    if(!worthKeeping(idle,oldCredit,prior.visual,looking,advice))return plan;
    // If a small table can be abbreviated, price the *whole* prefix
    // break, including the newer pixels, code and drafts still required.
    plan.window.worth=removed=>!priceContext({idle,advice,previous,shared:both.tools,
      visual:prior.visual,other:behindEdge+visual*4,review:looking,
      lookup:looking,writing:proof.turn-old.origin},removed).keep;
    const joined={...stay,keys:new Set([...prior.keys,...keys]),previous:old};
    return {...plan,stay:joined,onCut:stay};
  }
  // Smooth only at the opening of a quiet turn. No new cut in a visual
  // exchange, after a fresh lookup or while a tool is already running.
  const writing=proof.turn-(proof.reviewed??proof.origin);
  const amount=!!window&&purpose==="neutral"&&proof.turn<current&&
    (json.tool_choice==null||json.tool_choice==="auto")&&!trace.closed&&!proof.trace.closed&&
    trace.matched===proof.trace.hash&&
    ![...index.copies.values()].some(c=>c.turn!=null&&c.turn>=current-1)&&
    json.input.slice(start).every((v:Json)=>v.type==="message"&&v.role!=="assistant")&&
    balancePeak({...quote,tools,other,writing,incoming,run:meter?.hotRun(writing)});
  const releaseWithoutReader=amount?{id,amount}:undefined;
  if(!window||looking||recentReview||writing<2)return {stay,window:retain?undefined:window,releaseWithoutReader};
  window.worth=removed=>cheaperToRelease({...quote,shared:tools,writing,removed,other});
  return {stay,window,releaseWithoutReader};
}
