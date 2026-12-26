import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PLUGIN_ID } from "../../plugin/src/adapters/codex/install.ts";
import { sample } from "./astra-clips.ts";
import { hash } from "./astra-edit-audit.ts";
import { receiptText, resolveSlots } from "./c1-receipts.ts";

function fixture(dir:string) {
  const scope={dir,epoch:"first",thread:"fixture",turn:"current",route:"http://127.0.0.1:1"};
  const state={...scope,active:true,grant:true,plugin:PLUGIN_ID};
  const save=(changes:object={})=>writeFileSync(join(dir,"active.json"),JSON.stringify({...state,...changes}));
  const wav=Buffer.from(sample().data,"base64");
  const item={type:"custom_tool_call",id:"ctc",call_id:"outer",name:"exec"};
  const issue=(digit:string)=>{
    const ref="CAM-READY-"+digit.repeat(32);
    writeFileSync(join(dir,ref+".wav"),wav);
    writeFileSync(join(dir,ref+".json"),JSON.stringify({...scope,mode:"grant",itemId:item.id,callId:item.call_id,
      ref,marker:receiptText(ref),file:"take.wav",hash:hash(wav)}));
    return ref;
  };
  save();
  const ref=issue("1");
  const input=[item,{type:"custom_tool_call_output",call_id:item.call_id,output:receiptText(ref)}];
  return {scope,save,input,issue,ref,wav};
}

test("authorization must survive until HTTP or WS renders the output",()=>{
  using home=mkdtempDisposableSync(join(tmpdir(),"cam-proof-"));
  const {scope,save,input,wav}=fixture(home.path);
  const slots=()=>resolveSlots(scope,input,input);
  assert(slots()[0].wav.equals(wav));
  for(const change of [{active:false},{grant:false},{plugin:"another"},{thread:"fork"},{turn:"other"},
      {route:"http://127.0.0.1:2"},{epoch:"restart"}]){
    save(change);
    assert.deepEqual(slots(),[]);
  }
  save();
  assert.deepEqual(resolveSlots({...scope,bytes:true},input,input),[]);
  const moved=[{...input[0],id:"changed"},input[1]];
  assert.deepEqual(resolveSlots(scope,input,moved),[]);
  assert.deepEqual(resolveSlots(scope,moved,input),[]);
});

test("a single printed receipt cannot mask a second prepared result on that exec",()=>{
  using home=mkdtempDisposableSync(join(tmpdir(),"cam-proof-"));
  const {scope,input,issue}=fixture(home.path);
  issue("2");
  assert.deepEqual(resolveSlots(scope,input,input),[]);
});

test("a damaged snapshot cannot be replaced by a same-name export",()=>{
  using home=mkdtempDisposableSync(join(tmpdir(),"cam-proof-"));
  const {scope,input,ref,wav}=fixture(home.path);
  writeFileSync(join(home.path,"take.wav"),wav);
  writeFileSync(join(home.path,ref+".wav"),wav.subarray(0,100));
  assert.throws(()=>resolveSlots(scope,input,input),/Changed audio/);
});
