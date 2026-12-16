// Test-process-only observer, loaded before the engine. Never records a prompt,
// customer ID, authorization header, image bytes, or raw tool receipt.
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { Readable } from "node:stream";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { sendUpstream as send, type Target, type Outgoing, type Answer } from "../../plugin/src/core/engine/upstream.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { agFetchName, agText } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";

const dir=process.env.CAM_HANDOFF_AUDIT!;
if (!dir || process.env.GEMINI_HOME!==join(dir,".gemini") || process.env.CAM_DATA_DIR!==join(dir,"cam")) throw Error("test profile required");
const proxy=new URL("../../plugin/src/proxy.ts",import.meta.url).href;
registerHooks({resolve(name,context,next){
  return context.parentURL===proxy && name==="./core/engine/upstream.ts" ?
    {shortCircuit:true,url:import.meta.url} : next(name,context);
}});
const read=(file:string)=>JSON.parse(readFileSync(join(dir,file),"utf8"));
const log=(row:object)=>appendFileSync(join(dir,"audit.jsonl"),JSON.stringify(row)+"\n");
const {digests,files,codes,similar}=read("fixtures.json") as {digests:string[];files:string[];codes:string[];similar?:boolean};
const profileOps=new Set(["loadCodeAssist","fetchAvailableModels","fetchUserInfo","listExperiments","retrieveUserQuota","fetchAdminControls"]);
const hash=(data:string)=>createHash("sha256").update(data).digest("hex");
type Json=Record<string,any>;

function sample(request:Json,provider:string,images:string[],step:string) {
  const versions=images.map(h=>digests.indexOf(h)+1);
  if (versions.includes(0)) throw Error("non-fixture picture");
  let brief=false, answerInBrief=false, designs=0;
  JSON.stringify(request,(_k,v)=>{
    if (typeof v==="string" && /CAM (?:design history|同项目设计记录)/.test(v)) {
      brief=true;
      if(similar)designs+=(v.match(/"version":\d+,"ref":/g)??[]).length;
      const clean=v.replace(/REF-[\da-f]{24}/g,"");
      if (codes.some(code=>clean.includes(code)) || files.some(path=>clean.includes(path))) answerInBrief=true;
    }
    return v;
  });
  if (answerInBrief) throw Error("answer or file name disclosed in brief");
  return {step,provider,brief,versions,...similar?{designs}:{}};
}

export function codexAudit(raw:string) {
  const q=JSON.parse(raw);
  if(!Array.isArray(q.input) || q.generate===false)return;
  const {step}=read("active.json");
  log({...sample(q.input,"codex",findImages(q.input).map(i=>i.contentId),step),delta:!!q.previous_response_id});
}

const blocked=():Answer=>{
  const body=Readable.from([Buffer.from("{}")]);
  return {status:403,headers:{"content-type":"application/json"},body,proto:"http/1.1",reused:false,connectMs:0,retries:0,cancel:()=>body.destroy()};
};
let total=0;
export async function sendUpstream(target:Target,out:Outgoing,signal:AbortSignal):Promise<Answer>{
  if (!target.secure || target.port!==443) return blocked();
  if (target.host==="chatgpt.com") return send(target,out,signal);
  if (target.host!=="daily-cloudcode-pa.googleapis.com")return blocked();
  const op=/^\/v1internal:(\w+)/.exec(out.path)?.[1]??"";
  if(profileOps.has(op)) return send(target,out,signal);
  if(!["streamGenerateContent","generateContent"].includes(op) || !out.body || ++total>32)return blocked();
  let record;
  try {
    const json=JSON.parse(decodeBody(out.body,out.headers["content-encoding"] as string)?.toString("utf8")??"");
    const {step,provider,prompt}=read("active.json");
    const contents:Json[]=json.request.contents;
    const user=contents.filter(c=>c.role==="user").at(-1);
    const message=user?.parts?.find((p:Json)=>String(p.text).startsWith("<USER_REQUEST>"))?.text;
    if(provider!=="app" || json.userAgent!=="antigravity" || !/^gemini-/.test(json.model) || agText(message)!==prompt) throw Error("unmarked");
    const parts:Json[]=contents.flatMap(c=>c.parts??[]);
    const inline=parts.flatMap(p=>[p,...p.functionResponse?.parts??[]]);
    if(inline.some(p=>p.fileData))throw Error("non-fixture file");
    const pictures=inline.filter(p=>p.inlineData).map(p=>hash(p.inlineData.data));
    const calls=parts.flatMap(p=>p.functionCall??[]);
    if(calls.some(c=>c.name!==agFetchName && (similar || c.name!=="read_file" || !files.includes(c.args.Path)))) throw Error("unexpected tool");
    record={...sample(contents,"app",pictures,step),model:json.model};
  } catch {
    log({provider:"app",blocked:true});
    return blocked();
  }
  const response=await send(target,out,signal);
  log({...record,status:response.status});
  return response;
}
