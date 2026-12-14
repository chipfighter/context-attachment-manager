import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { longTask } from "./issue33-long.ts";
import { measureLong } from "./issue33-long-summary.ts";
import { scoreVision } from "./issue33-vision-fixture.ts";

type J=Record<string,any>;
const seed=53, {steps,versions,answers}=longTask(seed);
const images=versions.map(({png,width,height})=>({
  width,height,detail:null,hash:createHash("sha256").update(png.toString("base64")).digest("hex").slice(0,16),
}));
const starts=steps.flatMap(([,parts],i)=>parts.length?[i+1]:[]);

function trial(http=false,replay=-1): J {
  const reply=answers.join("\n"), usage=[], requests=[], frames=[], prefix=[];
  for (let i=0;i<=steps.length;i++) {
    const delta=!http && i>0 && i!==replay, n=starts.filter(v=>v<=i).length;
    const visible=images.slice(delta?n-Number(starts.includes(i)):0,n);
    const inputTokens=1000+100*i, cachedInputTokens=i===4?0:100*i;
    const length=delta?1:7+2*i;
    usage.push({inputTokens,cachedInputTokens,outputTokens:20});
    requests.push({...(http ? {transport:"http",status:200,encoding:"zstd"} :
      {transport:"websocket",frame:"input",managed:true,delta,wireImages:visible.length}),
      bytes:100,images:visible.length,auto:true,omitted:0});
    frames.push({generate:true,model:"gpt-6.2-sol",completed:true,transport:http?"http":"ws",length,
      previous:delta,contextCompression:{completed:http?"disabled":"enabled"},
      imageDetails:visible.map((v,k)=>({...v,hash:v.hash.slice(0,12),
        base64:versions[n-visible.length+k].png.toString("base64").length})),
      usage:{input_tokens:inputTokens,output_tokens:20,input_tokens_details:{cached_tokens:cachedInputTokens}}});
    prefix.push({images:structuredClone(visible),key:true,changed:[],linked:delta,
      markers:http?0:delta?Number(n>1 && visible.length>0):Math.max(n-1,0),
      items:length+(http?Number(n>0):visible.length),prefix:{extends:i!==starts[0]}});
  }
  return {model:"gpt-6.2-sol",arm:http?"auto":"managed",longSeed:seed,notArchived:0,
    args:["--production","--long","--audit","--prefix"],labels:steps.map(([label])=>label),
    steps:[{status:"completed",ms:5000,usage,reply,tools:steps.map(()=>"mcpToolCall:completed")}],
    chart:scoreVision(reply,answers),images:versions.map(({png},i)=>["IMG-00"+(i+1),"generated",png.toString("base64").length,false]),
    requests,frames,prefix,fetched:[],copies:[]};
}

test("long audit verifies each original before and after CAM and counts WS replay bytes",()=>{
  const ws=trial(), good=measureLong(ws);
  assert.equal(good.uploads,images.length);
  assert.equal(good.usage[4].cachedInputTokens,0);
  assert.equal(good.correct,answers.length);
  const replay=measureLong(trial(false,steps.length-1));
  assert.equal(replay.uploads,2*images.length);
  assert.deepEqual(replay.replays,[steps.length]);
  const k=starts[1];
  for (const change of [
    (j:J)=>j.frames[k].imageDetails[0].width++,
    (j:J)=>j.prefix[0].items++,
    (j:J)=>j.frames[k].imageDetails[0].detail="high",
    (j:J)=>j.prefix[k].images[0].hash="0000000000000000",
    (j:J)=>j.prefix[k].images[0].detail="low",
    (j:J)=>j.prefix[k].markers=0,
    (j:J)=>j.requests[k].delta=false,
    (j:J)=>j.requests.push({frame:"fallback"}),
    (j:J)=>j.steps[0].usage.pop(),
    (j:J)=>j.steps[0].usage[4].cachedInputTokens++,
    (j:J)=>j.steps[0].reply="",
    (j:J)=>j.notArchived=1,
  ]) {
    const altered=structuredClone(ws);
    change(altered);
    assert.throws(()=>measureLong(altered));
  }
});

test("an uncompleted HTTP submission is visible separately and must retry the full input unchanged",()=>{
  const j=trial(true), k=starts[2];
  j.requests.splice(k,0,{...j.requests[k],status:0});
  j.frames.splice(k,0,{...j.frames[k],completed:false,usage:null});
  j.prefix.splice(k,0,structuredClone(j.prefix[k]));
  j.prefix[k+1].prefix.common=j.prefix[k].items;
  const row=measureLong(j);
  assert.equal(row.usage.length,steps.length+1);
  assert.equal(row.uploads,starts.reduce((n,i)=>n+steps.length+1-i,0));
  assert.deepEqual([row.extraSubmissions,row.extraBytes,row.extraUploads],[1,100,3]);
  j.prefix[k+1].prefix.common--;
  assert.throws(()=>measureLong(j));
});
