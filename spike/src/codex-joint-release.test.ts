import assert from "node:assert/strict";
import {appendFileSync,globSync,mkdtempDisposableSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import test,{type TestContext} from "node:test";
import {rewriteBody} from "../../plugin/src/adapters/codex/engine.ts";
import {measurementRows} from "../../plugin/src/adapters/codex/log-rows.ts";
import {cheaperToRelease} from "../../plugin/src/adapters/codex/screen-cache.ts";
import {logToolFor,preview,readLog} from "../../plugin/src/adapters/codex/tool-logs.ts";
import {capacityFixture} from "./eval-v20-capacity.ts";
import {line,turn,THREAD} from "./testfixtures.ts";

const rows=Array.from({length:360},(_,i)=>
  'slot='+(i+1)+' stock='+(i%10+1)+' displayed='+(i===183?0:i%10+1)+' batch=morning channel=web');
const table=rows.join("\n")+"\n";
const reader=logToolFor("en");
const tools=[{type:"function",name:reader.name,parameters:reader.inputSchema}];
const selection={threadId:THREAD,auto:true,autoSince:"2026-09-24T10:00:00Z",unchecked:{}};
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
      THREAD,ctx.sessionsDir,ctx.dir,id,null,undefined,{replayBudget:{limit:2*1024**2,dir:ctx.dir,stage,stageScreens:stage}});
    const wire:Item[]=JSON.parse(result.body.toString()).input;
    const text=(key:string)=>wire.find(v=>v.call_id===key&&v.type==="function_call_output")!.output as string;
    return {text,report:result.report,accept:()=>staged.forEach(fn=>fn())};
  }
  const read=(key:string)=>readLog(ctx.sessionsDir,ctx.dir,selection,id,{id:key,start:129,count:1});
  return {send,input,log,next,read,receipt:()=>globSync("replay/history-*.jsonl",{cwd:ctx.dir}).map(
    path=>readFileSync(join(ctx.dir,path),"utf8")).join("")};
}

test("joint release only touches earlier, recoverable results after the changed screenshot",t=>{
  const f=fixture(t);
  const initial=f.send();
  assert.equal(initial.text("after"),table);
  initial.accept();
  f.next();
  f.log("fresh");
  const trial=f.send();
  assert.equal(trial.report.sampledLogs,1);
  assert.equal(trial.text("before"),table);
  assert.equal(trial.text("fresh"),table);
  const text=trial.text("after");
  assert(text.includes("184 | "+rows[183]));
  const key=text.match(/LOG-[a-f0-9]{32}/)![0];
  assert.equal(f.read(key),undefined);
  assert.equal(f.receipt(),"");
  trial.accept();
  assert.equal(f.read(key)?.text,rows[128]+"\n");
  assert(!f.receipt().includes("slot="));
  f.next("Continue.");
  assert.equal(f.send().text("after"),text);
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

test("measurement excerpts retain sparse changes and reject unstructured or failed output",()=>{
  const sampled=preview("LOG-fixture",table,true);
  assert(sampled.sampled);
  assert(sampled.text.includes("184 | "+rows[183]));
  const comments=Array.from({length:328},(_,i)=>
    "criterion=C"+(i+1)+" draft_chars="+(i+29)+" pdf_chars="+([102,173].includes(i)?0:i+29)+" visibility=published");
  const clipped=measurementRows(comments.join("\n"))!;
  for(const n of [103,174])assert(clipped.includes(n+" | "+comments[n-1]));
  for(const text of ["Exit code: 1\n"+table,"Process exited with code -1\n"+table,table+"Warning: stale data\n",
    rows.map((_,i)=>'<item id="'+i+'" width="24" height="18"/>').join("\n"),
    "regular prose with no columns\n".repeat(500),table.repeat(14),table+"x".repeat(300)])
    assert.equal(measurementRows(text),undefined);
});

test("continuous comparisons reset the writing horizon, including short references",t=>{
  const f=fixture(t,4);
  for(let i=0;i<7;i++)f.log("extra"+i);
  f.send().accept();
  for(const question of ["What color was the first image?","the second?","the third?","the last?"]){
    f.next(question);
    const out=f.send();
    assert.equal(out.report.keptScreens,4);
    assert.equal(out.text("after"),table);
    out.accept();
  }
});

test("a draft after the picture and an expensive round trip can outweigh future savings",()=>{
  const work={idle:0,advice:"hot" as const,writing:4,shared:131072,visual:520,previous:50000,removed:130800,other:0};
  assert(cheaperToRelease(work));
  assert(!cheaperToRelease({...work,writing:1}));
  assert(!cheaperToRelease({...work,other:64000}));
  assert(!cheaperToRelease({...work,previous:200000}));
});
