// Verify the operator and model boundaries together on a private Codex home.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { codexProject, type CodexMediaEvidence } from "../../plugin/src/adapters/codex/media-scope.ts";
import { prepareCodexAudio } from "../../plugin/src/adapters/codex/media.ts";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { MediaStore } from "../../plugin/src/core/media/store.ts";
import { sample } from "../transport/astra-clips.ts";

const skip = !["win32","linux"].includes(process.platform);
const cam = fileURLToPath(new URL("../../plugin/src/cam.ts", import.meta.url));
function project(dir: string) {
  const home=join(dir,"host"), root=join(dir,"state"), cwd=join(dir,"雨夜");
  const folder=join(home,"sessions","2026","12","24");
  mkdirSync(folder,{recursive:true});
  mkdirSync(cwd);
  const owner=randomUUID(), account=randomUUID();
  function session(thread:string, identity=owner) {
    const file=join(folder,"rollout-2026-12-24T10-10-10-"+thread+".jsonl");
    const row=(type:string,payload:object)=>appendFileSync(file,JSON.stringify({type,payload})+"\n");
    row("session_meta",{id:thread,creator_user_id:identity,creator_account_id:account,cwd,source:"vscode"});
    let index=-1;
    function call() {
      const turn=randomUUID(), itemId="id_"+turn, callId="outer_"+turn;
      row("event_msg",{type:"task_started",turn_id:turn});
      row("turn_context",{turn_id:turn,cwd,disabled_plugin_ids:[]});
      row("response_item",{type:"message",role:"user",content:[]});
      row("response_item",{type:"custom_tool_call",name:"exec",namespace:"functions",id:itemId,call_id:callId});
      index+=2;
      const evidence: CodexMediaEvidence={thread,turn,itemId,callId,cutoff:index,official:true,automatic:true,
        session:thread,account,meta:{threadId:thread,itemId,plugin_id:PLUGIN_ID,callId:"nested_"+turn,
          "x-codex-turn-metadata":{session_id:thread,thread_id:thread,turn_id:turn}}};
      return {evidence,finish(){
        row("response_item",{type:"custom_tool_call_output",call_id:callId,output:"reference"});
        index++;
        row("event_msg",{type:"task_complete",turn_id:turn});
      }};
    }
    return {call,thread};
  }
  return {home,root,cwd,session};
}

test("one operator grant, different Codex turns and main threads, independent snapshots", {skip},()=>{
  using d=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),"cam-user-"));
  const {home,root,cwd,session}=project(d.path);
  const a=session(randomUUID()), b=session(randomUUID()), c=session(randomUUID(),randomUUID());
  const authority=codexProject(home,a.thread);
  const file="take.wav", path=join(cwd,file), bytes=Buffer.from(sample().data,"base64");
  writeFileSync(path,bytes);
  using store=new MediaStore(root);
  const capability=(e:CodexMediaEvidence,epoch:string)=>({epoch,thread:e.thread,turn:e.turn,
    engine:"one",model:"offline",route:"official"});
  const first=a.call(), e=first.evidence;
  const options=[{file,start:2}];
  assert.throws(()=>prepareCodexAudio(store,home,e,capability(e,"guess"),options));
  const epoch=store.grant(authority);
  assert.equal(store.access(codexProject(home,b.thread)),epoch);
  assert.equal(store.access(codexProject(home,c.thread)),null);
  const pending=prepareCodexAudio(store,home,e,capability(e,epoch),options);
  const parallel={...e,meta:{...e.meta,callId:"different_nested_call"}};
  assert.throws(()=>prepareCodexAudio(store,home,parallel,capability(e,epoch),options),/changed/);
  const version=pending.group.views[0].version;
  first.finish();
  const replacement=Buffer.from(bytes);
  replacement[20000]^=127;
  writeFileSync(path,replacement);
  const next=a.call().evidence;
  const pair=prepareCodexAudio(store,home,next,capability(next,epoch),[{file},{version}]);
  const sounds=store.restore(pair.call,pair.group.receipt);
  assert.deepEqual(sounds.map(r=>r.data),[replacement,bytes]);
  assert.throws(()=>prepareCodexAudio(store,home,e,capability(e,epoch),options));
  const other=b.call().evidence;
  assert.throws(()=>prepareCodexAudio(store,home,other,capability(other,epoch),[{version}]));
  const newThread=prepareCodexAudio(store,home,other,capability(other,epoch),[{file}]);
  assert.equal(newThread.group.views[0].revision,1);
  assert.notEqual(newThread.group.views[0].version,pair.group.views[0].version);
  store.revoke(authority);
  assert.throws(()=>store.restore(pair.call,pair.group.receipt));
});

test("CLI status is local and non-interactive commands can never change consent",()=>{
  using d=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),"cam-consent-"));
  const {home,root,cwd,session}=project(d.path);
  const {thread}=session(randomUUID());
  function cli(...args:string[]) {
    return spawnSync(process.execPath,[cam,"media",...args],{
      cwd,windowsHide:true,timeout:10000,input:"yes\n",encoding:"utf8",
      env:{...process.env,CODEX_HOME:home,CAM_DATA_DIR:root,CAM_NO_ENGINE:"1",CAM_AUTO_UPDATE:"0"},
    });
  }
  for(const args of [["grant",thread],["grant",thread,"--yes"],["grant","--all"],["revoke",thread],["clear","--all"]])
    assert.equal(cli(...args).status,1);
  const result=cli("status",thread);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),{command:"media",action:"status",active:false,versions:0,bytes:0});
});

test("operator confirmation is bound to one directory and is not repeated for a second main thread", {skip},()=>{
  using d=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),"cam-prompt-"));
  const {home,root,cwd,session}=project(d.path);
  const a=session(randomUUID()), b=session(randomUUID());
  // Simulate a terminal only in an isolated child with a synthetic home. The
  // production command has no flag, input stream or environment consent path.
  const control=new URL("../../plugin/src/adapters/codex/media-control.ts",import.meta.url);
  const child=spawnSync(process.execPath,["--input-type=module","-e",`
    import assert from "node:assert/strict";
    import { mock } from "node:test";
    import { Interface } from "node:readline/promises";
    import { mediaControl } from ${JSON.stringify(control.href)};
    const [home,root,a,b]=process.argv.slice(1);
    const command=(action,id)=>mediaControl([action,id],home,root,"en");
    Object.defineProperty(process.stdin,"isTTY",{value:true});
    Object.defineProperty(process.stdout,"isTTY",{value:true});
    const messages=[];
    mock.method(console,"log",m=>messages.push(m));
    const prompt=mock.method(Interface.prototype,"question",async text=>{
      const code=/Enter ([a-f0-9]{6}) to confirm/.exec(text);
      assert(code);
      return prompt.mock.callCount()===0?"":code[1];
    });
    await command("grant",a);
    assert.equal(messages.at(-1),"Cancelled.");
    await command("status",b);
    assert.equal(JSON.parse(messages.at(-1)).active,false);
    await command("grant",a);
    assert.equal(JSON.parse(messages.at(-1)).active,true);
    await command("grant",b);
    assert.equal(prompt.mock.callCount(),2);
    assert.equal(JSON.parse(messages.at(-1)).active,true);
    await command("revoke",b);
    await command("status",a);
    assert.equal(JSON.parse(messages.at(-1)).active,false);
    assert.equal(prompt.mock.callCount(),3);
  `,home,root,a.thread,b.thread],{cwd,windowsHide:true,timeout:20000,encoding:"utf8",
    env:{SystemRoot:process.env.SystemRoot,TEMP:d.path,TMP:d.path,HOME:home,USERPROFILE:home,
      CODEX_HOME:home,CAM_DATA_DIR:root,CAM_AUTO_UPDATE:"0",CAM_NO_ENGINE:"1"}});
  assert.equal(child.status,0,child.stderr);
});
