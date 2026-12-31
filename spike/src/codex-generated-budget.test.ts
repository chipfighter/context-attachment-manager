// Isolated request-level checks. The HTTP and WS fixtures exercise the live
// reader paths separately. All generation calls here are inert rollout text.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { hasGeneratedReader } from "../../plugin/src/adapters/codex/history-readers.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityPng } from "./codex-capacity-fixture.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

type Json = Record<string, any>;
const tools = [{type:"function", name:"cam_view_image", parameters:{
  type:"object", required:["ids"], properties:{ids:{type:"array", items:{type:"string"}}},
}}];
const at = "2026-11-25T00:00:00Z";
const prompt = {type:"message", role:"user", content:[{type:"input_text", text:"render alternatives"}]};
const small = Array.from({length:66}, (_,i) => "data:image/png;base64," + capacityPng(i+1).toString("base64"));
const record = (item:Json) => line("response_item",item);
const begin = (id:string) => turn(id)+line("turn_context",{turn_id:id,disabled_plugin_ids:[]});
const source = '// @exec: {"yield_time_ms": 120000}\nconst r=await tools.image_gen__imagegen({prompt:"sample"}); generatedImage(r)';
function action(i: number): Json[] {
  const call_id = "draft"+i;
  return [{type:"custom_tool_call", name:"exec", call_id, input:source},
    {type:"custom_tool_call_output", call_id, output:[
      {type:"input_image",image_url:small[i]},
      {type:"input_text",text:"Generated images are saved to /generated_images as /generated_images/example.png by default."},
    ]}];
}

function task(t: TestContext, budget="0.1", meta: Json = {}) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-gen-"));
  const original = process.env.CAM_GENERATED_BUDGET_MB;
  process.env.CAM_GENERATED_BUDGET_MB = budget;
  t.after(() => {
    if (original === undefined) delete process.env.CAM_GENERATED_BUDGET_MB;
    else process.env.CAM_GENERATED_BUDGET_MB = original;
    temp.remove();
  });
  const dir=temp.path,sessions=join(dir,"sessions");
  const file=startThread(sessions,THREAD,meta,0,begin("a")+record(prompt));
  writeSelection({threadId:THREAD,auto:true,autoSince:at,unchecked:{}},dir);
  const input: Json[] = [prompt];
  function append(...rows: Json[]) {
    appendFileSync(file,rows.map(record).join(""));
    input.push(...rows);
  }
  function send(turnId="a", fields:Json={}) {
    const json:Json={input,tools,...fields};
    const text=JSON.stringify(json);
    const {report}=rewriteCodexInput({json,text},THREAD,sessions,dir,turnId,null,undefined,false,null,undefined,
      {dir,limit:32*1024**2,stage(){}});
    const kept = json.input.filter((r:Json)=>r.type==="custom_tool_call_output" &&
      r.output.some((p:Json)=>p.type==="input_image")).map((r:Json)=>r.call_id);
    return {rows:json.input as Json[],kept,report};
  }
  function next() {
    appendFileSync(file,line("event_msg",{type:"task_complete",turn_id:"a"})+begin("b"));
    append({...prompt,content:[{type:"input_text",text:"compare"}]});
  }
  return {append,send,input,next};
}

test("65 generated results rebuild the same windows on retries and append between crossings", t => {
  const s=task(t);
  let previous: Json[]=[];
  const changed: number[]=[];
  for(let i=0;i<65;i++) {
    s.append(...action(i));
    const {rows,kept}=s.send();
    const count=i+1;
    const omitted=count<7?0:3*(1+Math.floor((count-7)/3));
    assert.deepEqual(kept,Array.from({length:count-omitted},(_,k)=>"draft"+(k+omitted)));
    if (JSON.stringify(rows.slice(0,previous.length))!==JSON.stringify(previous)) changed.push(count);
    if ([6,7,8,10,64,65].includes(count)) assert.deepEqual(s.send().rows,rows);
    previous=rows;
  }
  assert.deepEqual(changed,Array.from({length:20},(_,i)=>7+3*i));
});

test("late notes stay in the reply without changing a previous batch on a new turn", t => {
  const s=task(t);
  for(let i=0;i<7;i++) s.append(...action(i));
  const original=s.send();
  assert.equal(original.report.generatedOmissions,3);
  const cut=original.rows.findIndex(r=>r.call_id==="draft3");
  assert(cut>5);
  const note={type:"message",role:"assistant",content:[{type:"output_text",text:"[//]: # (cam IMG-001 scene: blue)\nDone."}],
    internal_chat_message_metadata_passthrough:{turn_id:"a"}};
  s.append(note);
  assert.deepEqual(s.send().rows.slice(0,cut),original.rows.slice(0,cut));
  s.next();
  const next=s.send("b");
  assert.deepEqual(next.rows.slice(0,cut),original.rows.slice(0,cut));
  assert.equal(next.kept.length,0);
  assert(next.rows.some(item=>item.content?.[0]?.text===note.content[0].text));
});

test("do not retire a partial or mixed parallel batch, a failed call, a comment or a malformed directive", t => {
  const s=task(t);
  const [one,a]=action(0), [two,b]=action(1);
  b.output.push({type:"output_image",image_url:small[31]});
  s.append(one,two,a,b);
  const [error,result]=action(2);
  result.is_error=true;
  s.append(error,result);
  const [fake,hint]=action(3);
  fake.input='text("draft"); // generatedImage(await tools.image_gen__imagegen({}))';
  s.append(fake,hint);
  const [bad,out]=action(4);
  bad.input="// @exec: {broken}\n"+source.split("\n")[1];
  s.append(bad,out);
  const [failed,picture]=action(5);
  failed.status="failed";
  s.append(failed,picture);
  const [mixed,extra]=action(6);
  extra.output.push({type:"input_audio",data:"AA=="});
  s.append(mixed,extra);
  for(let i=7;i<14;i++) s.append(...action(i));
  const {kept,report}=s.send();
  assert.deepEqual(kept,["draft0","draft1","draft2","draft3","draft4","draft5","draft6","draft10","draft11","draft12","draft13"]);
  assert.equal(report.generatedOmissions,3);
});

test("a valid parallel action cannot be split to reach the target", t => {
  const s=task(t);
  s.append(...action(0),...action(1));
  const [one,a]=action(2),[two,b]=action(3);
  s.append(one,two,a,b);
  for(let i=4;i<7;i++)s.append(...action(i));
  assert.deepEqual(s.send().kept,["draft4","draft5","draft6"]);
});

test("oversized protected results cannot trigger a change at every append", t => {
  const s=task(t,"0.001");
  const removed:number[]=[];
  for(let i=0;i<8;i++){
    s.append(...action(i));
    removed.push(s.send().report.generatedOmissions??0);
  }
  assert.deepEqual(removed,[0,0,1,1,3,3,5,5]);
});

test("only an unambiguous usable reader authorizes a saved result",()=>{
  const fn=tools[0];
  const signature="Use image(item)\n### `cam_view_image`"+
    "\ndeclare const tools: { cam_view_image(args: { ids: string[] })";
  const exec={type:"custom",name:"exec",description:signature};
  const check=(...values:Json[])=>hasGeneratedReader({input:[],tools:values});
  assert(check(fn));
  assert(check(exec));
  assert(!check(fn,fn));
  assert(!check(fn,exec));
  assert(!check({...exec,description:signature+"\n"+signature}));
  assert(!check({...exec,defer_loading:true}));
  assert(!check({type:"namespace",name:"mcp__codex_attachment_manager",defer_loading:true,tools}));
});
