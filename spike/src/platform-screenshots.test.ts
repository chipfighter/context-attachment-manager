// Client and SDK run against the same synthetic complete histories. Every
// image is distinct so a duplicate or a misplaced result is observable.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";
import { canFetch, rewritePlatformRequest, type FormatName } from "../../plugin/src/adapters/protocols/any.ts";
import { createCAM } from "../../sdk/src/index.ts";
import { png } from "./testkit.ts";

type Json = Record<string, any>;
const values = Array.from({length:40}, (_, i) => png(8, 8, (x, y) => [x,y,i+1]).toString("base64"));
const url = (i: number) => "data:image/png;base64," + values[i];
const formats: [FormatName,string,string][] = [
  ["openai-chat","workbuddy","/v1/chat/completions"],
  ["openai-responses","opencode","/v1/responses"],
  ["anthropic-messages","pi","/v1/messages"],
  ["gemini","gemini-cli","/v1beta/models/example:generateContent"],
  ["gemini","antigravity","/v1internal:streamGenerateContent"],
];
const prompt = "inspect ".repeat(2048);
function fixture(format: FormatName) {
  const fetchTool = {name:"cam_view_image",description:CORE_FETCH_REF_MARKER};
  const chat = format === "openai-chat", gemini = format === "gemini", responses = format === "openai-responses";
  const field = responses ? "input" : gemini ? "contents" : "messages";
  const tool: Json = chat ? {type:"function",function:fetchTool} : gemini ? {functionDeclarations:[fetchTool]}
    : responses ? {type:"function",...fetchTool} : fetchTool;
  const ask = (text:string) => gemini ? {role:"user",parts:[{text}]} :
    responses ? {type:"message",role:"user",content:[{type:"input_text",text}]} : {role:"user",content:text};
  const pair = (i:number,name="screenshot"): Json[] => {
    const id = "c"+i;
    if (chat) return [
      {role:"assistant",tool_calls:[{type:"function",id,function:{name,arguments:"{}"}}]},
      {role:"tool",tool_call_id:id,content:[{type:"image_url",image_url:{url:url(i)}}]}];
    if (responses) return [
      {type:"function_call",call_id:id,name,arguments:"{}"},
      {type:"function_call_output",call_id:id,output:[{type:"input_image",image_url:url(i)}]}];
    if (gemini) return [
      {role:"model",parts:[{functionCall:{name,args:{i}}}]},
      {role:"user",parts:[{functionResponse:{name,response:{output:"ok"},parts:[{inlineData:{mimeType:"image/png",data:values[i]}}]}}]}];
    return [
      {role:"assistant",content:[{type:"tool_use",id,name,input:{}}]},
      {role:"user",content:[{type:"tool_result",tool_use_id:id,content:[{type:"image",source:{type:"base64",media_type:"image/png",data:values[i]}}]}]}];
  };
  const range = (n:number, start=0) => Array.from({length:n},(_,i)=>pair(i+start)).flat();
  const first = ask(prompt);
  const task = createCAM().session({tenant:"t",project:"p",session:"s"});
  const sdk = (items:Json[],keep?:string[]) => task.prepare(format,{tools:[task.tool(format)],[field]:items},
    {chatImageResults:true,keep});
  return {field,tool,sdk,task,first,ask,pair,range};
}

for (const [format,platform,path] of formats) {
  test(platform+": a reference marker cannot override a conflicting image tool schema",()=>{
    const {tool}=fixture(format);
    const definition=tool.function??tool.functionDeclarations?.[0]??tool;
    const params=format==="anthropic-messages"?"input_schema":"parameters";
    const tools=[tool];
    const request=format==="gemini"?{tools,contents:[]}:{tools};
    const app=platform==="antigravity";
    assert(canFetch(format, request, app));
    definition[params]={type:"object",properties:{path:{type:"string"}},required:["path"],additionalProperties:false};
    assert(!canFetch(format,request,app));
    definition[params]={type:"object",properties:{ids:{type:"array",items:{type:"string"}}},required:["ids"]};
    assert(canFetch(format,request,app));
    definition[params].properties.ids.maxItems=0;
    assert(!canFetch(format,request,app));
    definition[params].properties.ids={type:"ARRAY",items:{type:"STRING"},maxItems:1};
    assert(canFetch(format,request,app));
    definition[params].properties.ids.items.minLength=200;
    assert(!canFetch(format,request,app));
    definition[params]={type:"object",additionalProperties:{type:"number"}};
    assert(!canFetch(format,request,app));
  });

  test(platform+": retries, continuations and two screenshot batches share a stable prefix",()=>{
    using dir=mkdtempDisposableSync(join(tmpdir(),"cam-platform-screens-"));
    const {field,tool,pair,first,ask,sdk,task}=fixture(format);
    const rows: Json[]=[first];
    const send=()=>{
      const request={tools:[tool],[field]:rows};
      const payload=platform==="antigravity"?{request}:request;
      const edited=rewritePlatformRequest(platform,path,Buffer.from(JSON.stringify(payload)),undefined,"same",dir.path,"en");
      const result=JSON.parse(edited.body.toString());
      return (result.request??result)[field] as Json[];
    };
    let prior: Json[]=[];
    for(let i=1;i<=30;i++){
      rows.push(...pair(i-1));
      const original=JSON.stringify(rows);
      const n=i>=25?20:i>=15?10:0;
      const current=send(), serialized=JSON.stringify(current);
      assert.deepEqual(send(),current);
      assert.equal(JSON.stringify(rows),original);
      assert.deepEqual(current[0],first);
      assert.equal(isDeepStrictEqual(current.slice(0,prior.length),prior),i!==15&&i!==25);
      if(i===25)assert.deepEqual(current.slice(0,21),prior.slice(0,21));
      for(let j=0;j<i;j++)assert.equal(serialized.includes(values[j]),j>=n);
      const prepared=sdk(rows);
      assert.equal(prepared.stats.omitted,n);
      if(n)assert.equal(task.fetch([prepared.images[0].id])[0].data,values[0]);
      prior=current;
    }
    rows.push(ask("next"));
    const next=send();
    assert(!JSON.stringify(next).includes("base64"));
    assert.deepEqual(next.slice(0,41),prior.slice(0,41));
  });
}

for (const [format,platform] of formats.slice(0,4)) {
  test(platform+": unverified boundaries, protected tools and incomplete actions cannot retire the window",()=>{
    const {first,pair,range,sdk}=fixture(format);
    assert.equal(sdk(range(15)).stats.omitted,0);
    assert.equal(sdk([...range(5),first,...range(10,5)]).stats.omitted,0);
    for (const name of ["view_image","cam_view_image","read_file","image_generation","video_read","exec"])
      assert.equal(sdk([first,...pair(0,name),...range(14,1)]).stats.omitted,0);
    const [call,result]=pair(0);
    assert.equal(sdk([first,call,{...result,status:"failed"},...range(14,1)]).stats.omitted,0);
    const base=[first,...range(15)];
    const prepared=sdk(base);
    assert.equal(prepared.stats.omitted,10);
    assert.equal(sdk(base,[prepared.images[0].id]).stats.omitted,0);
  });
}

test("parallel results, different IDs, failed calls and later unrelated actions stay independent",()=>{
  const {first,pair,range,sdk}=fixture("openai-chat");
  const [a,b]=pair(9),[c,d]=pair(10);
  const combined={...a,tool_calls:[...a.tool_calls,...c.tool_calls]};
  const rows=[first,...range(9),combined,b,d,...range(4,11)];
  assert.equal(sdk(rows).stats.omitted,0);
  assert.equal(sdk([...rows,...pair(15)]).stats.omitted,11);
  const failed=pair(0); failed[0].tool_calls[0].status="failed";
  assert.equal(sdk([first,...failed,...range(14,1)]).stats.omitted,0);
  assert.equal(sdk([first,...range(1),pair(0)[1],...range(14,1)]).stats.omitted,0);
  const stable=[first,...range(15)], before=sdk(stable).body.messages;
  const extra=pair(16,"list_files");
  assert.deepEqual(sdk([...stable,...extra,...extra]).body.messages.slice(0,before.length),before);
});

test("native frames, unfinished calls and previously signed Messages stay protected",()=>{
  const r=fixture("openai-responses"), v=r.pair(0);
  v[1].output[0].timestamp_seconds=0;
  assert.equal(r.sdk([r.first,...v,...r.range(14,1)]).stats.omitted,0);
  const [view,reply]=r.pair(16,"view_image");
  assert.equal(r.sdk([r.first,view,{type:"reasoning"},...r.pair(0),reply,...r.range(14,1)]).stats.omitted,0);
  const g=fixture("gemini");
  for(const which of [0,1]){
    const p=g.pair(0);
    p[which].parts[0][which?"functionResponse":"functionCall"].willContinue=true;
    assert.equal(g.sdk([g.first,...p,...g.range(14,1)]).stats.omitted,0);
  }
  const m=fixture("anthropic-messages");
  const signed=[m.first,...m.range(15),{role:"assistant",content:[{type:"thinking",signature:"fixture",thinking:"x"}]}];
  const out=m.sdk([...signed,m.ask("next"),...m.range(15,15)]);
  assert.equal(out.stats.omitted,10);
  assert.deepEqual(out.body.messages.slice(0,signed.length),signed);
});

test("same-size corruption of a stored original vetoes a screenshot omission",()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),"cam-screen-integrity-"));
  const {tool,first,range}=fixture("openai-chat");
  const body=Buffer.from(JSON.stringify({tools:[tool],messages:[first,...range(15)]}));
  const run=()=>rewritePlatformRequest("workbuddy","/v1/chat/completions",body,undefined,"test",dir.path,"en");
  assert.equal(run().report.replaced.length,10);
  const path=join(dir.path,"platforms","workbuddy","images");
  for(const file of readdirSync(path)) {
    const size=values[0].length;
    writeFileSync(join(path,file),"x".repeat(size));
  }
  const protectedResult=run();
  assert.deepEqual(protectedResult.body,body);
});

test("a generic Messages client can still retire fresh batches after signed thinking",()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),"cam-screen-thinking-"));
  const {first,tool,ask,range}=fixture("anthropic-messages");
  const before=[first,...range(15),{role:"assistant",content:[{type:"thinking",signature:"mock",thinking:"x"}]}];
  const body=Buffer.from(JSON.stringify({tools:[tool],messages:[...before,ask("now"),...range(15,15)]}));
  const result=rewritePlatformRequest("pi","/v1/messages",body,undefined,"demo",dir.path,"en");
  const messages=JSON.parse(result.body.toString()).messages;
  assert.equal(result.report.replaced.length,10);
  assert.deepEqual(messages.slice(0,before.length),before);
  assert.equal(messages.filter((item:Json)=>item.role==="system").length,1);
});
