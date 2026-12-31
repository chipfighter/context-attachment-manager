import assert from "node:assert/strict";
import {appendFileSync,globSync,mkdtempDisposableSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import test,{type TestContext} from "node:test";
import {rewriteBody} from "../../plugin/src/adapters/codex/engine.ts";
import {logToolFor} from "../../plugin/src/adapters/codex/tool-logs.ts";
import {capacityFixture} from "./codex-capacity-fixture.ts";
import {line,turn,THREAD} from "./testfixtures.ts";

const rows=Array.from({length:360},(_,i)=>
  'slot='+(i+1)+' stock='+(i%10+1)+' displayed='+(i===183?0:i%10+1)+' batch=morning channel=web');
const table=rows.join("\n")+"\n";
const reader=logToolFor("en");
const tools=[{type:"function",name:reader.name,parameters:reader.inputSchema}];
type Item=Record<string,any>;

function fixture(t:TestContext,count=1) {
  const root=mkdtempDisposableSync(join(tmpdir(),"cam-joint-"));
  t.after(()=>root.remove());
  const {input,ctx,append}=capacityFixture(root.path,36);
  const file=join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
  let id="t";
  const write=(s:string)=>appendFileSync(file,s);
  function add(v:Item){input.push(v);write(line("response_item",v));}
  function log(call_id:string,output=table) {
    add({type:"function_call",call_id,name:"inspect_layout",arguments:"{}"});
    add({type:"function_call_output",call_id,output});
  }
  log("before");
  append(count);
  log("after");
  function next(text="Do not send screenshots.",conflict=false,draft="Done.") {
    add({type:"message",role:"assistant",content:[{type:"output_text",text:draft}]});
    id+="x";
    write(turn(id));
    if(conflict)write(line("turn_context",{turn_id:id,disabled_plugin_ids:["codex-attachment-manager@local"]}));
    write(line("turn_context",{turn_id:id,disabled_plugin_ids:[]}));
    add({type:"message",role:"user",content:[{type:"input_text",text}]});
  }
  function send(inputTools=tools,source=input) {
    const staged:(()=>void)[]=[];
    const stage=(fn:()=>void)=>{staged.push(fn);};
    const result=rewriteBody(Buffer.from(JSON.stringify({tools:inputTools,input:source})),undefined,
      THREAD,ctx.sessionsDir,ctx.dir,id,null,undefined,{replayBudget:{limit:2*1024**2,dir:ctx.dir,stage}});
    const wire:Item[]=JSON.parse(result.body.toString()).input;
    const text=(key:string)=>wire.find(v=>v.call_id===key&&v.type==="function_call_output")!.output as string;
    return {text,report:result.report,accept:()=>staged.forEach(fn=>fn())};
  }
  return {send,input,log,next,receipt:()=>globSync("replay/history-*.jsonl",{cwd:ctx.dir}).map(
    path=>readFileSync(join(ctx.dir,path),"utf8")).join("")};
}

test("releasing a screenshot alone never shortens an adjacent log",t=>{
  const f=fixture(t);
  const initial=f.send();
  assert.equal(initial.text("after"),table);
  initial.accept();
  f.next();
  f.log("fresh");
  const trial=f.send();
  assert.equal(trial.report.omittedLogs,undefined);
  assert.equal(trial.text("before"),table);
  assert.equal(trial.text("fresh"),table);
  assert.equal(trial.text("after"),table);
  trial.accept();
  assert.equal(f.receipt(),"");
  f.next("Continue.");
  assert.equal(f.send().text("after"),table);
  assert.equal(f.send([]).text("after"),table);
});

test("unconfirmed, disabled or unverified results cannot start a joint cut",t=>{
  for(const mode of ["no delivery","no reader","conflicting context","changed result"]){
    const f=fixture(t);
    const first=f.send(mode==="no reader"?[]:tools);
    if(mode!=="no delivery")first.accept();
    f.next("No images.",mode==="conflicting context");
    const raw=structuredClone(f.input);
    const original=raw.find(v=>v.call_id==="after"&&v.output)!;
    if(mode==="changed result")original.output=table.replace("slot=23 ","slot=22 ");
    const result=f.send(mode==="no reader"?[]:tools,raw);
    assert.equal(result.report.omittedLogs,undefined,mode);
    assert.equal(result.text("after"),original.output,mode);
  }
});
