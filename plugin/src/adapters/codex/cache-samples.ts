// Only the final rendered input can prove an append. The lighter cost
// trace omits assistant calls, injected labels and other cache boundaries.
import { createHash } from "node:crypto";
import { observer, type CacheObserver, type InputChange, type Stamp } from "../../core/cache-feedback.ts";
import type { Selection } from "../../core/selection.ts";
import type { ScreenTrace } from "./screen-cache.ts";

type Json=Record<string,any>;
export const sampleLimit=4*1024**2;
const empty:Stamp={count:0,bytes:0,digest:""};

export function codexObserver(transport:"http"|"ws",dir:string,selection:Selection,json:Json,trace:Pick<ScreenTrace,"header">) {
  return observer("codex",transport,dir,selection.threadId,json.model,[
    trace.header,selection.autoAt,selection.autoSince,selection.pinned,
    json.prompt_cache_key,json.prompt_cache_retention,json.reasoning,json.text,json.tool_choice,
  ]);
}

// No concatenated transcript and no references to body items after send.
// Stop measuring if a request or a sequence grows beyond the small-history
// budget. This limit has no bearing on whether an attachment can be sent.
export function stampOf(items:Json[],base:Stamp=empty) {
  let {count,bytes,digest}=base;
  if(bytes>=sampleLimit||count+items.length>4096)return;
  for(const item of items) {
    let line:string;
    try { line=JSON.stringify(item); } catch { return; }
    if(!line)return;
    bytes+=Buffer.byteLength(line)+1;
    if(bytes>sampleLimit)return;
    digest=createHash("sha256").update(digest).update(line).digest("hex");
    count++;
  }
  return {count,bytes,digest};
}

// Cost evidence only. A tool name cannot grant access to any original.
export function lookupCall(call:Json) {
  if(call?.type==="function_call"&&typeof call.name==="string")
    return /^(?:mcp__codex_attachment_manager__)?cam_(?:view_image|read_log)$/.test(call.name);
  return call?.type==="custom_tool_call"&&typeof call.input==="string"&&
    /\bcam_(?:view_image|read_log)\b|__cam_(?:view_image|read_log)\b/.test(call.input);
}

function lookupResult(input:Json[]) {
  // Match the trailing result group only. An earlier lookup in the
  // same long tool chain was already charged on its own receipt.
  const ids=new Set<string>();
  let i=input.length-1;
  for(;i>=0;i--) {
    const v=input[i];
    if(v?.type!=="function_call_output"&&v?.type!=="custom_tool_call_output")break;
    if(typeof v.call_id==="string"&&v.call_id)ids.add(v.call_id);
  }
  for(;i>=0&&ids.size;i--) {
    const v=input[i];
    if(v?.type!=="function_call"&&v?.type!=="custom_tool_call")break;
    if(ids.has(v.call_id)&&lookupCall(v))return true;
  }
  return false;
}

function footprint(items:Json[]) {
  let text=0,images=0;
  for(const item of items) {
    const content=item?.type==="message"?item.content:item?.output;
    if(typeof content==="string")text+=Buffer.byteLength(content);
    else if(Array.isArray(content))for(const part of content) {
      if(part?.type==="input_image")images++;
      else if(typeof part?.text==="string")text+=Buffer.byteLength(part.text);
    }
  }
  return {text,images};
}

export function inputChange(raw:Json[],sent:Json[],report:Json,retrieved=false):InputChange {
  const lookup=retrieved||lookupResult(raw);
  if(raw===sent||lookup)return {tokens:0,lookup};
  const before=footprint(raw),after=footprint(sent);
  const replaced=report.replaced?.filter((r:Json)=>r.kind==="tool"&&r.mode==="plain").length??0;
  const removed=Math.min(replaced,before.images-after.images);
  // Do not count text removed from a retrieval copy, or credit copies
  // as originals. Include the text of labels and shared instructions.
  const diff=before.text-after.text;
  const text=report.omittedLogs&&!report.copies?.length?diff:Math.min(0,diff);
  return {tokens:removed*520+Math.floor(text/4),lookup};
}

export function sample(meter:CacheObserver,items:Json[],delta=false,base?:Stamp,change?:InputChange) {
  // Split once at the accepted boundary; never rehash the whole history
  // a second time to verify what the counters mean.
  const n=delta?0:meter.previousCount??0;
  const split=n>0&&n<items.length;
  const prefix=split?stampOf(items.slice(0,n)):undefined;
  const stamp=delta?(base?stampOf(items,base):undefined):
    split?(prefix?stampOf(items.slice(n),prefix):undefined):stampOf(items);
  const commit=meter.submit(stamp??empty,prior=>
    prefix?.count===prior.count&&prefix.bytes===prior.bytes&&prefix.digest===prior.digest,delta,change);
  return {stamp,commit};
}
