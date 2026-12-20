// Isolated lab only. Alter detail on *known* synthetic requests to test
// whether a change of detail is sufficient without changing any image bytes.
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { runTrial } from "./issue33-trial.ts";
import { createHash } from "node:crypto";
import { groups, wholeGroups } from "./issue33-groups.ts";
import { separate, separator } from "./issue33-separator.ts";
import { boundary, details, groupEnd } from "./issue33-matrix.ts";
import { prefixProbe } from "./issue33-prefix.ts";

const dir = process.env.CAM_DATA_DIR!;
assert(dir && (process.argv.includes("--test-native-ws") || process.argv.includes("--force-http") || process.env.CAM_PREFIX_CASE === "production"));
const probe = prefixProbe();
const schedule = process.env.CAM_PREFIX_CASE === "details" ? details()
  : process.env.CAM_PREFIX_CASE === "boundary" ? boundary()
  : process.env.CAM_PREFIX_CASE === "end" ? groupEnd() : null;
const allowed = new Set<string>(JSON.parse(process.env.CAM_SEPARATE ?? "[]"));
let fixtureTurn: string | undefined;
await runTrial(allowed.size ? (body,_,prev)=>{
  // Never treat a later cam_view_image result as a new fixture, even if
  // its original bytes match exactly.
  fixtureTurn ??= body.client_metadata?.turn_id;
  if (!fixtureTurn || fixtureTurn !== body.client_metadata?.turn_id) return false;
  const known = new WeakSet<object>();
  for (const item of body.input) {
    if (item.type !== "custom_tool_call_output" || !Array.isArray(item.output)) continue;
    for (const part of item.output) if (part.type === "input_image" && allowed.has(createHash("sha256").update(part.image_url).digest("hex"))) known.add(part);
  }
  const mode=process.env.CAM_PREFIX_CASE;
  if (mode==="pixel" || mode==="whole") {
    const images = body.input.flatMap((it:any)=>Array.isArray(it.output) ?
      it.output.filter((p:any)=>p.type==="input_image") : []);
    assert(images.length && images.every((p:object)=>known.has(p)));
    if (mode==="whole") return wholeGroups(body,known,prev);
    separate(body,known,prev);
    return groups(body,known,prev);
  }
  if (mode === "groups") return groups(body,known,prev);
  return separate(body,known,prev) ? {} : false;
} : schedule && process.argv.includes("--test-native-ws") ? json=>{
  for (const item of json.input) {
    if (item.type !== "custom_tool_call_output" || !Array.isArray(item.output)) continue;
    for (const [i,p] of item.output.entries()) {
      if (p.type !== "input_image") continue;
      const label = schedule.find(([,parts])=>parts[0]?.imageUrl===p.image_url)?.[0];
      assert(label);
      if (label === "id" || label === "empty") {
        json.input.push({type:"message",role:"developer",content:[{type:"input_text",text:label==="id"?"IMG-001":""}]});
      } else if (label === "transparent") {
        item.output.splice(i,0,{type:"input_image",image_url:separator});
      } else if (label === "gap") {
        item.output.splice(i,0,{type:"input_text",text:"Independent image."});
      } else if (["original","high","auto"].includes(label)) p.detail = label;
      else return false;
      return {};
    }
  }
  return false;
} : undefined, raw => appendFileSync(join(dir,"prefix.jsonl"),JSON.stringify(probe(JSON.parse(raw)))+"\n"));
