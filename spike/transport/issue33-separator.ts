// Diagnostic control only. A transparent pixel IS an extra image and can
// change counts. Never insert it into index data or production requests.
import { rgbaPng } from "../src/testkit.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import type { WsPreview } from "../../plugin/src/adapters/codex/ws.ts";

export const separator = "data:image/png;base64,"+rgbaPng(1,1,()=>[0,0,0,0]).toString("base64");
export const separate: WsPreview = (body, eligible, previous) => {
  const items = body.input.slice();
  let last = previous;
  const edits: [number,number][] = [];
  for (const ref of findImages(items)) {
    const item = items[ref.item];
    if (item.type !== "function_call_output" && item.type !== "custom_tool_call_output") continue;
    const {width,height,contentId,part} = ref;
    if (!width || !height || part === null) return false;
    if (last && last.width === width && last.height === height && last.contentId !== contentId) {
      if (!eligible.has(item.output[part]) || width < 128 || height < 128 || edits.length >= 8 ||
          item.output[part-1]?.type !== "input_text" || !/IMG-\d+/.test(item.output[part-1].text)) return false;
      edits.push([ref.item,part-1]);
    }
    last = {width,height,contentId};
  }
  if (!edits.length) return false;
  for (const [at,slot] of edits.reverse()) {
    const item = items[at];
    items[at] = {...item,output:item.output.toSpliced(slot,0,{type:"input_image",image_url:separator})};
  }
  body.input = items;
  return true;
};
