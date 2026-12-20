// Standalone large, text-only HTTP replay. No model, network or real history.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool, toolsFor } from "../../plugin/src/mcp-codex.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";

if (import.meta.main) {
  using root = mkdtempDisposableSync(join(tmpdir(),"cam-log-scale-"));
  process.env.CODEX_HOME = process.env.CAM_DATA_DIR = root.path;
  const sessions = join(root.path,"sessions"), dir = selectionDirOf(root.path);
  const file = startThread(sessions,THREAD,{source:"cli"});
  const limit = 32 * 1024 ** 2;
  const count = 768;
  const input: Record<string,any>[] = [];
  const record = (row: Record<string,any>) => {
    input.push(row);
    appendFileSync(file,line("response_item",row));
  };
  writeSelection({threadId:THREAD,auto:true,unchecked:{},autoSince:"2026-01-01T00:00:00Z"},dir);
  appendFileSync(file,turn("run")+line("turn_context",{turn_id:"run",disabled_plugin_ids:[]}));
  record({type:"message",role:"user",content:[{type:"input_text",text:"Audit the nightly test shards."}]});
  const result = (batch:number,n:number) => ("shard "+batch+" check "+n+" ok").padEnd(127,".")+"\n";
  for (let i=1;i<=count;i++) {
    const call_id = "batch"+i;
    record({type:"function_call",name:"run_tests",arguments:JSON.stringify({shard:i}),call_id});
    record({type:"function_call_output",call_id,output:Array.from({length:352},(_,n)=>result(i,n+1)).join("")});
  }
  const command = {type:"function",name:"run_tests",parameters:{type:"object",properties:{shard:{type:"integer"}}}};
  const tool = toolsFor("en").find(t=>t.name==="cam_read_log")!;
  const native = Buffer.from(JSON.stringify({tools:[command],input}));
  const source = Buffer.from(JSON.stringify({tools:[command,{type:"function",name:tool.name,parameters:tool.inputSchema}],input}));
  const confirmations:(()=>void)[]=[];
  const apply = (body:Buffer) => rewriteBody(body,undefined,THREAD,sessions,dir,"run",null,undefined,
    {replayBudget:{limit,dir,stage:fn=>confirmations.push(fn)}});
  assert(native.length>limit);
  assert.deepEqual(apply(native).body,native);
  assert.equal(confirmations.length,0);
  const cut = apply(source);
  assert(cut.body.length<=limit&&cut.report.omittedLogs>0);
  const sent = JSON.parse(cut.body.toString()).input;
  assert.equal(sent.length,input.length);
  const id = sent[2].output.match(/^\[CAM (LOG-[a-f0-9]{32}) /)?.[1];
  assert(id);
  assert.deepEqual(sent.at(-1),input.at(-1));
  for (let i=1;i<=count;i++) {
    assert.deepEqual(sent[2*i-1],input[2*i-1]);
    assert.equal(sent[2*i].call_id,"batch"+i);
    if(i>cut.report.omittedLogs)assert.deepEqual(sent[2*i],input[2*i]);
  }
  assert.equal(confirmations.length,1);
  confirmations[0]();
  assert(cut.body.equals(apply(source).body));
  const page = callTool(tool.name,{id,start:175,count:1},
    {threadId:THREAD,callId:"read","x-codex-turn-metadata":{thread_id:THREAD,turn_id:"run"}},sessions);
  assert(!page.isError);
  assert.equal(JSON.parse(page.content[0].text).text,result(1,175));
  console.log(JSON.stringify({count,limit,native:native.length,managed:cut.body.length,omitted:cut.report.omittedLogs,
    replayIdentical:true,readLine:175}));
}
