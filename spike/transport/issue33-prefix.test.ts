import assert from "node:assert/strict";
import test from "node:test";
import { prefixProbe } from "./issue33-prefix.ts";
import { separate, separator } from "./issue33-separator.ts";
import { groups } from "./issue33-groups.ts";
import { visionFixture } from "./issue33-vision-fixture.ts";
import { featureNote } from "../../plugin/src/core/words.ts";

const first = {type:"input_image",image_url:"data:image/png;base64,"+visionFixture(1).png.toString("base64")};
const second = {...first,image_url:"data:image/png;base64,"+visionFixture(2).png.toString("base64")};
const label = {type:"input_text",text:"[IMG-002]"};
const output = {type:"custom_tool_call_output",call_id:"a",output:[first,label,second]};
const secret="never_store_this";
const user={type:"message",role:"user",content:[{type:"input_text",text:secret}]};

test("prefix comparisons distinguish identical retries, edits, true continuations and full restarts",()=>{
  const observe=prefixProbe();
  const base={model:"test",tools:[{name:secret}],prompt_cache_key:secret,input:[user]};
  const start=observe({...base,previous_response_id:secret});
  assert.equal(start.prefix,null);
  const extended=observe({...base,input:[user,output]});
  assert.deepEqual(extended.prefix,{common:1,previous:1,extends:true});
  assert.deepEqual(observe({...base,input:[user,output]}).prefix,{common:2,previous:2,extends:true});
  const changed=observe({...base,tools:[],prompt_cache_key:"b",input:[user,{...output,output:[second]}]});
  assert.deepEqual(changed.prefix,{common:1,previous:2,extends:false});
  assert.deepEqual(changed.changed,["tools","prompt_cache_key"]);
  const delta=observe({...base,previous_response_id:secret,input:[output]});
  assert(!delta.prefix && delta.linked && delta.onlyResults);
  assert.equal(observe(base).prefix,null);
  const file=observe({...base,input:[{...output,output:[{type:"input_image",file_id:secret}]}]});
  const exported=JSON.stringify([start,extended,changed,delta,file]);
  assert(!exported.includes(secret) && !exported.includes(first.image_url));
});

test("experimental group ends preserve labels, exact bytes, existing feature instructions and parallel results",()=>{
  const text={...output,call_id:"b",output:[label]};
  const feature={type:"message",role:"developer",content:[{type:"input_text",text:featureNote("en")}]};
  for (const hasNote of [true,false]) {
    const input=[user,output,text,...(hasNote?[feature]:[])];
    const before=structuredClone(input), body={input};
    assert.equal(groups(body,new WeakSet([first])),false);
    assert.equal(body.input,input);
    const result=groups(body,new WeakSet([second]));
    assert(result && typeof result==="object" && "ends" in result && result.ends?.has(second));
    assert.deepEqual(input,before);
    assert.deepEqual(body.input.slice(0,3),[user,output,text]);
    assert.equal(body.input.length,4);
    assert.deepEqual(body.input[3],hasNote?feature:{type:"message",role:"developer",content:[{type:"input_text",text:""}]});
  }
});

test("diagnostic pixel is an extra part only, and never mutates the two fixture images or original list",()=>{
  const body={input:[output]}, before=structuredClone(body);
  assert.equal(separate(body,new WeakSet()),false);
  assert.deepEqual(body,before);
  assert.equal(separate(body,new WeakSet([second])),true);
  assert.deepEqual(body.input[0].output,[first,{type:"input_image",image_url:separator},label,second]);
  assert.deepEqual(output,before.input[0]);
});
