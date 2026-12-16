import assert from "node:assert/strict";
import test from "node:test";
import { createCAM, compactGeminiMedia } from "../../sdk/src/index.ts";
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
