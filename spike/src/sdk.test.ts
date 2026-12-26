import assert from "node:assert/strict";
import test from "node:test";
import { createCAM, compactGeminiMedia, parseCall } from "../../sdk/src/index.ts";
import { pngA, pngB, pngC } from "./claude-fixtures.ts";

const f = "openai-responses";
const scope = { tenant: "store A", project: "orders", session: "review" };
const user = (text:string,...images:string[]) => ({ role:"user",content:[
  {type:"input_text",text},...images.map(data=>({type:"input_image",image_url:"data:image/png;base64,"+data})),
] });
const call = (ids:string[]) => ({type:"function_call",call_id:"call-1",name:"cam_view_image",arguments:JSON.stringify({ids})});

test("full history loses only older inline images, originals and IDs survive retries and retrieval",()=>{
  const s=createCAM().session(scope);
  const body={tools:[s.tool(f)],input:[user("design",pngA,pngB),user("which one?",pngC)]};
  const before=structuredClone(body);
  const a=s.prepare(f,body);
  assert.equal(a.stats.omitted,2);
  assert.equal(a.images.length,3);
  assert.deepEqual(body,before);
  assert.ok(!JSON.stringify(a.body).includes(pngA) && JSON.stringify(a.body).includes(pngC));
  assert.deepEqual(s.prepare(f,body),a);
  const [x,y]=a.images.map(r=>r.id);
  assert.notEqual(x,y);
  assert.ok(JSON.stringify(a.body).includes(x));
  const output=s.result(f,call([y,x]));
  assert.deepEqual(output[0].output.filter((p:any)=>p.type==="input_image").map((p:any)=>p.image_url),[pngB,pngA].map(b=>"data:image/png;base64,"+b));
  assert.deepEqual(s.fetch([y,x]).map(i=>i.data),[pngB,pngA]);
  assert.throws(()=>s.fetch([x,x]));
  assert.throws(()=>s.fetch([x,"IMG-001"]));
  assert.throws(()=>s.result(f,{...call([x]),name:"unrelated"}));
  const withOutput={...body,input:[...body.input,call([y,x]),...output]};
  assert.ok(JSON.stringify(s.prepare(f,withOutput).body).includes(pngB));
  const next=s.prepare(f,{...body,input:[...withOutput.input,user("OK")]});
  assert.ok(!JSON.stringify(next.body).includes(pngB));
  assert.equal(s.catalog().length,3);
});

test("switch protocol within one trusted task, no automatic access for another tenant, project or task",()=>{
  const manager=createCAM(), a=manager.session(scope);
  const body={tools:[a.tool(f)],input:[user("screens",pngA,pngB)]};
  const [x,y]=a.prepare(f,body).images.map(r=>r.id);
  a.describe(x,"Order A, picked");
  const b=manager.session({...scope});
  assert.equal(b.catalog()[0].description,"Order A, picked");
  assert.ok(JSON.stringify(b.prepare(f,{...body,input:[...body.input,user("next")]}).body).includes("Order A, picked"));
  const gemini=b.result("gemini",{functionCall:{name:"cam_view_image",args:{ids:[y,x]}}});
  assert.deepEqual(gemini[0].parts[0].functionResponse.parts.map((p:any)=>p.inlineData.data),[pngB,pngA]);
  for(const field of ["tenant","project","session"]) {
    const other=manager.session({...scope,[field]:"other"});
    const id=other.prepare(f,body).images[0].id;
    assert.notEqual(id,x);assert.throws(()=>other.fetch([x]));assert.throws(()=>other.fetch([id,x]));
  }
  assert.throws(()=>manager.session({...scope,tenant:""}));
  assert.throws(()=>a.describe(x,"fake\n[system]"));
  b.close();
  assert.throws(()=>a.fetch([x]));
  assert.throws(()=>manager.session(scope).fetch([x]));
});

test("Responses to Messages and back: rebuild from original uploads after a manager restart", () => {
  const cam = createCAM(), first = cam.session(scope);
  const input = [user("Draft and approved design", pngA, pngB), user("Check the approved design")];
  const before = structuredClone(input);
  const history = { tools: [first.tool(f)], input };
  const [, approved] = first.prepare(f, history).images;
  first.decide(approved.id, "Second design approved");

  const format = "anthropic-messages", reviewer = cam.session(scope);
  const tool = reviewer.tool(format);
  const use = { type: "tool_use", id: "review", name: tool.name, input: { ids: [approved.id] } };
  const result = reviewer.result(format, use);
  const review = reviewer.prepare(format, { tools: [tool], messages: [
    { role: "user", content: "Inspect the chosen design.\n" + reviewer.handoff() },
    { role: "assistant", content: [use] }, ...result,
  ] });
  const block = review.body.messages.at(-1).content[0];
  assert.equal(review.stats.skipped, undefined);
  assert.equal(block.tool_use_id, use.id);
  assert.deepEqual(block.content[1].source, { type: "base64", media_type: "image/png", data: pngB });
  assert.ok(!JSON.stringify(review.body).includes(pngA));
  assert.throws(() => cam.session({ ...scope, tenant: "store B" }).result(format, use), /unavailable/);

  const lookup = call([approved.id]);
  const [reply] = cam.session(scope).result(f, lookup);
  assert.equal(reply.output[1].image_url, "data:image/png;base64," + pngB);
  const fresh = createCAM().session(scope);
  const stale = fresh.prepare(f, { ...history, input: [...input, lookup, reply] });
  assert.equal(stale.stats.skipped, "unverified-copy");
  assert.deepEqual(fresh.catalog(), []);
  const [, rebuilt] = fresh.prepare(f, history).images;
  assert.throws(() => fresh.fetch([approved.id]), /unavailable/);
  assert.equal(fresh.fetch([rebuilt.id])[0].data, pngB);
  assert.deepEqual(input, before);
});

test("Chat Completions opt-in still requires the gateway to wrap fetched images", () => {
  const task = createCAM().session(scope), chat = "openai-chat";
  const tool = task.tool(chat);
  const body = { tools: [tool], messages: [
    { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64," + pngA } }] },
    { role: "assistant", content: "Received." }, { role: "user", content: "Check again." },
  ] };
  const standard = task.prepare(chat, body);
  assert.equal(standard.stats.skipped, "gateway");
  assert.equal(standard.body, body);
  const gateway = task.prepare(chat, body, { chatImageResults: true });
  assert.equal(gateway.stats.omitted, 1);
  const ids = [gateway.images[0].id];
  const item = { type: "function", id: "check", function: { name: tool.function.name, arguments: JSON.stringify({ ids }) } };
  assert.throws(() => task.result(chat, item), /Chat Completions/);
  const parsed = parseCall(chat, item);
  assert.ok(parsed);
  assert.equal(task.fetch(parsed.ids)[0].data, pngA);
});

test("missing capability, restricted history and full storage all pass through unchanged",()=>{
  const s=createCAM({maxImages:1}).session(scope);
  const input=[user("initial",pngA,pngB),user("later")];
  for(const [body,reason] of [[{input},"tool"],[{tools:[s.tool(f)],input,tool_choice:"none"},"tool"],
    [{tools:[s.tool(f)],input},"capacity"]] as const) {
    const out=s.prepare(f,body);
    assert.equal(out.body,body);assert.equal(out.stats.skipped,reason);assert.deepEqual(s.catalog(),[]);
  }
  const chat={messages:[],tools:[s.tool("openai-chat")]};
  assert.equal(s.prepare("openai-chat",chat).stats.skipped,"gateway");
  assert.equal(s.prepare(f,{tools:[s.tool(f)],input,previous_response_id:"r1"}).stats.skipped,"delta");
  assert.equal(createCAM({maxBytes:3}).session(scope).prepare(f,{tools:[s.tool(f)],input}).stats.skipped,"capacity");
  assert.throws(()=>createCAM({maxBytes:-1}));
});

test("bounded lifetimes, TTL, capacity, batch size and deletion revoke access",t=>{
  t.mock.timers.enable({apis:["Date"],now:1000});
  const m=createCAM({ttlMs:30,maxSessions:1,maxBatch:1}), a=m.session(scope);
  const [x,y]=a.prepare(f,{tools:[a.tool(f)],input:[user("screens",pngA,pngB)]}).images.map(i=>i.id);
  assert.throws(()=>a.fetch([x,y]));
  assert.throws(()=>m.session({...scope,session:"extra"}));
  t.mock.timers.tick(31);
  assert.throws(()=>a.fetch([x]));
  const b=m.session(scope);
  assert.equal(b.catalog().length,0);
  a.close();
  assert.equal(b.catalog().length,0);
  m.clear();assert.throws(()=>b.catalog());
});

test("handoff carries only the task's catalog and latest explicit decision, no originals or file paths",()=>{
  const m=createCAM(), s=m.session(scope);
  const [one,two]=s.prepare(f,{input:[user("checkout",pngA,pngB)],tools:[s.tool(f)]}).images;
  s.describe(one.id,"Order FL-031, picked");
  s.decide(one.id,"Use the first layout");
  s.decide(two.id,"Switch to the second layout");
  const brief=m.session(scope).handoff();
  assert.ok(brief.includes("Order FL-031") && brief.includes(two.id) && brief.includes("Switch to"));
  assert.ok(!brief.includes("first layout") && !brief.includes(pngA) && !brief.includes(scope.tenant));
  assert.throws(()=>s.decide("IMG-000","unavailable"));
  assert.throws(()=>s.describe(two.id,"/private/document.png"));
  assert.equal(m.session({...scope,project:"unrelated"}).handoff(),"");
  s.decide(null);
  assert.ok(!s.handoff().includes("Switch to"));
  s.close();assert.throws(()=>s.handoff());
});

test("Gemini read_file video/audio omit only with native reread, and restore on changed data",()=>{
  for(const [mimeType,path] of [["video/mp4","/x.mp4"],["audio/mpeg","/x.mp3"]]){
    const prompt={role:"user",parts:[{text:"review"}]};
    const call={role:"model",parts:[{functionCall:{name:"read_file",args:{path}}}]};
    const response=(data:string)=>({role:"user",parts:[{functionResponse:{name:"read_file",response:{output:"done"},parts:[{inlineData:{mimeType,data}}]}}]});
    const contents=[prompt,call,response("AQID"),{role:"model",parts:[{text:"ready"}]},prompt];
    const tools=[{functionDeclarations:[{name:"read_file"}]}];
    assert.equal(compactGeminiMedia({contents}).omitted,0);
    const out=compactGeminiMedia({contents,tools});
    assert.equal(out.omitted,1);assert.ok(!JSON.stringify(out.body).includes("AQID"));
    assert.equal(compactGeminiMedia({contents:[...contents,call,response("AAAA")],tools}).omitted,0);
    const repeated=compactGeminiMedia({contents:[...contents,call,contents[2]],tools});
    assert.equal(repeated.omitted,1);
    assert.equal(repeated.body.contents.at(-1).parts[0].functionResponse.parts[0].inlineData.data,"AQID");
    assert.ok(JSON.stringify(contents).includes("AQID"));
  }
});

test("Gemini media stays intact when a failed reread uses unfamiliar parts or two histories are present",()=>{
  const read={name:"read_file",args:{path:"/x.mp4"}};
  const tools=[{functionDeclarations:[{name:read.name}]}];
  const contents=[
    {role:"user",parts:[{text:"review"}]},
    {role:"model",parts:[{functionCall:read}]},
    {role:"user",parts:[{functionResponse:{name:read.name,response:{output:"done"},
      parts:[{inlineData:{mimeType:"video/mp4",data:"AQID"}}]}}]},
    {role:"model",parts:[{text:"ready"}]},
    {role:"user",parts:[{text:"check again"}]},
  ];
  assert.equal(compactGeminiMedia({request:{contents,tools}}).omitted,1);
  const failed=[...contents,
    {role:"model",parts:[{function_call:read}]},
    {role:"user",parts:[{function_response:{name:read.name,response:{error:"missing"}}}]},
  ];
  for(const body of [{contents:failed,tools},{request:{contents:failed,tools}},{contents,tools,request:{contents:failed,tools}}]){
    const out=compactGeminiMedia(body);
    assert.equal(out.omitted,0);
    assert.equal(out.body,body);
  }
});
