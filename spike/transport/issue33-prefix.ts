// Only allow measurements out. Prefix and cache key comparisons use in-memory
// hashes local to this isolated process, never export them.
import { createHash } from "node:crypto";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";

type Json = Record<string,any>;
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v) ?? "-").digest("hex");
const controls = ["model","instructions","tools","tool_choice","parallel_tool_calls","reasoning","text",
  "image","prompt_cache_key","prompt_cache_options","prompt_cache_retention","context_management","service_tier","store"];
export function prefixProbe() {
  let cfg: string[] | undefined, prior: string[] | undefined;
  return (j: Json) => {
    const input: Json[] = j.input;
    const settings = controls.map(k=>digest(j[k]));
    const changed = cfg ? controls.filter((_,i)=>settings[i]!==cfg![i]) : [];
    const delta = !!j.previous_response_id && !!cfg;
    cfg = settings;
    const digests = input.map(digest);
    let common = 0;
    if (prior && !delta) while (common < prior.length && digests[common] === prior[common]) common++;
    const prefix = prior && !delta ? { common, previous:prior.length, extends:common===prior.length } : null;
    prior = delta ? undefined : digests;
    const images = findImages(input).map(r=>({
      hash:/^[a-f0-9]{64}$/.test(r.contentId) ? r.contentId.slice(0,16) : null, width:r.width, height:r.height,
      detail:["original","high","auto","low"].find(v=>v===input[r.item].output?.[r.part!]?.detail) ?? null,
    }));
    return { changed, prefix, images, time: Date.now(), key: typeof j.prompt_cache_key==="string",
      markers:input.filter(it=>it.role==="developer" && it.content?.length===1 && it.content[0]?.text==="").length,
      linked:!!j.previous_response_id, items:input.length,
      onlyResults:input.length>0 && input.every(it=>["custom_tool_call_output","function_call_output"].includes(it.type)) };
  };
}
