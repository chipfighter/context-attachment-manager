// Synthetic opt-in only. Keep each tool call/result group intact. Preserve
// all original image parts including their detail, labels and ordering.
import { autoFeatureNote, featureNote } from "../../plugin/src/core/words.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import type { WsPreview } from "../../plugin/src/adapters/codex/ws.ts";

const features = new Set([featureNote("en"),featureNote("zh"),autoFeatureNote("en"),autoFeatureNote("zh")]);
export const groups: WsPreview = (body, eligible) => {
  const ends = new WeakSet<object>(), input = body.input, next = [];
  const output = (i:number)=>input[i]?.type==="function_call_output" || input[i]?.type==="custom_tool_call_output";
  let marked = false;
  for (let i=0;i<input.length;) {
    if (!output(i)) { next.push(input[i++]); continue; }
    let last;
    while (output(i)) {
      const item = input[i++];
      next.push(item);
      if (Array.isArray(item.output)) for (const part of item.output) {
        if (part.type==="input_image" || part.type==="output_image") last=part;
      }
    }
    if (!last || !eligible.has(last)) continue;
    const following = input[i];
    if (!(following?.type==="message" && following.role==="developer" && following.content?.length===1 &&
          features.has(following.content[0]?.text))) {
      next.push({type:"message",role:"developer",content:[{type:"input_text",text:""}]});
    }
    marked = true;
    ends.add(last);
  }
  if (!marked) return false;
  body.input = next;
  return {ends};
};

// Keep the complete result atomic. In particular the first image must
// still pass the ordinary check against the preceding call or frame.
export const wholeGroups: WsPreview = async (body,eligible,previous) => {
  const boundaries = await groups(body,eligible,previous);
  if (typeof boundaries !== "object") return boundaries;
  const batches = new WeakSet<object>();
  for (const item of body.input) {
    if (!Array.isArray(item.output) || !["function_call_output","custom_tool_call_output"].includes(item.type)) continue;
    const images = item.output.filter((p:any)=>p.type!=="input_text");
    if (images.length<2 || images.length>4 || !boundaries.ends?.has(images.at(-1)) ||
        !images.every((p:any)=>p.type==="input_image" && eligible.has(p))) continue;
    const refs = findImages([item]);
    if (refs.length===images.length && refs.every(r=>r.mime==="image/png" && r.width && r.height &&
      r.width===refs[0].width && r.height===refs[0].height)) batches.add(item);
  }
  return {...boundaries,batches};
};
