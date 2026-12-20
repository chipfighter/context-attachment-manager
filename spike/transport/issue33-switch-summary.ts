// Offline checks for the actual production switch, including the refused
// frame observed by the passive tap but never sent to the model provider.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { mixedTask } from "./issue33-long.ts";
import { pack } from "./issue33-pack.ts";
import { scoreVision } from "./issue33-vision-fixture.ts";

type J=Record<string,any>;
const sum=(ns:number[])=>ns.reduce((a,b)=>a+b,0);
const cache=(rows:J[])=>{
  const hit=sum(rows.map(r=>r.cachedInputTokens)), input=sum(rows.map(r=>r.inputTokens));
  return {hit,miss:input-hit,pct:+(100*hit/input).toFixed(3)};
};
function verifySwitch(j:J) {
  const direct=j.arm==="auto";
  const fixture=j.mixedSeed ? mixedTask(j.mixedSeed) : pack(j.packSeed);
  const {steps, answers}=fixture;
  assert.deepEqual(j.labels,steps.map(([label])=>label));
  const first=j.steps[0], usage=first.usage;
  const at=steps.findIndex(([,images])=>images.length>1)+1;
  assert(at>0);
  assert.equal(first.tools.length,steps.length);
  assert(first.tools.every((s:string)=>s.endsWith(":completed")));
  assert.equal(usage.length,steps.length+1);
  assert.equal(first.attempts,0);
  const wire=j.requests.filter((r:J)=>r.frame==="input" || r.transport==="http");
  const warm=j.requests.filter((r:J)=>r.frame==="warmup");
  const frames=j.frames.filter((f:J)=>f.generate);
  const refused=frames.filter((f:J)=>!f.completed);
  const completed=frames.filter((f:J)=>f.completed);
  assert.equal(refused.length,direct?0:1);
  assert.equal(completed.length,usage.length);
  assert.equal(wire.length,usage.length);
  assert.equal(j.prefix.length,wire.length);
  assert.equal(j.requests.filter((r:J)=>r.status===426).length,1);
  const failures=j.requests.filter((r:J)=>r.frame?.includes("fallback"));
  assert.deepEqual(failures.map((r:J)=>r.reason),direct?[]:["same-size images require HTTP"]);
  const image=({imageUrl}:{imageUrl:string})=>{
    const data=imageUrl.split(",")[1], bytes=Buffer.from(data,"base64");
    return {hash:createHash("sha256").update(data).digest("hex").slice(0,16),
      width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),detail:null};
  };
  if (!direct) {
    assert.equal(frames[at],refused[0]);
    assert.equal(frames[at].transport,"ws");
    assert.deepEqual(frames[at].imageDetails.map((r:J)=>r.hash),steps[at-1][1].map(p=>image(p).hash.slice(0,12)));
    assert.equal(frames[at+1].transport,"http");
  }
  for (const [i,r] of wire.entries()) {
    const http=direct || i>=at;
    const expected=(http ? steps.slice(0,i).flatMap(s=>s[1]) : i ? steps[i-1][1] : []).map(image);
    const f=completed[i], p=j.prefix[i];
    assert.equal(r.transport,http?"http":"websocket");
    assert(r.auto && !r.omitted && !r.retries && r.bytes>0);
    assert.equal(http?r.images:r.wireImages,expected.length);
    assert.equal(f.transport,http?"http":"ws");
    if (http) {
      assert.equal(r.status,200);
      if (i>at) assert(p.prefix.extends);
      if (repeated && !direct) assert.equal(p.markers,1,"WS boundary lost on HTTP replay");
    }
    else assert(r.managed && r.delta===(i>0));
    assert.equal(f.contextCompression.completed,http?"disabled":"enabled");
    assert.deepEqual(p.images,expected);
    assert.deepEqual(f.imageDetails.map((v:J)=>v.hash),expected.map(v=>v.hash.slice(0,12)));
    assert.equal(f.usage.input_tokens,usage[i].inputTokens);
    assert.equal(f.usage.input_tokens_details.cached_tokens,usage[i].cachedInputTokens);
  }
  assert.deepEqual(j.chart,scoreVision(first.reply,answers));
  assert.deepEqual([j.copies,j.fetched],[[],[]]);
  assert.equal(j.images.length,fixture.versions.length);
  return {tools:first.tools.length,switchAt:direct?null:at+1,
    hits:usage.map((u:J)=>u.cachedInputTokens),all:cache(usage),fromBatch:cache(usage.slice(at)),
    images:sum(wire.map((r:J)=>r.wireImages??r.images)),bytes:sum([...warm,...wire].map(r=>r.bytes)),
    correct:j.chart.correct,total:j.chart.total,format:j.chart.format,ms:first.ms};
}
function verifyRecovery(j:J) {
  assert.deepEqual(j.steps.map((s:J)=>s.name),["sequence","text","compact1","between","compact2","blind"]);
  const seq=j.requests.filter((r:J)=>r.frame==="input").slice(0,7);
  assert(!j.requests.some((r:J)=>r.frame?.includes("fallback") || r.transport==="http"));
  assert.deepEqual(seq.map((r:J)=>r.delta),[false,true,true,true,false,true,true]);
  assert.deepEqual(seq.map((r:J)=>r.wireImages),[0,1,1,0,2,0,0]);
  const original=[...j.prefix[1].images,...j.prefix[2].images];
  assert.deepEqual(j.prefix[4].images,original);
  assert.deepEqual(j.originals,[true,true]);
  const i=j.args.includes("--visual")?0:1;
  const id="IMG-00"+(i+1);
  assert.deepEqual(j.fetched,[[id]]);
  assert.deepEqual(j.copies,[id]);
  // Code mode can display just the original image, without the tool's label.
  assert(j.returned.length===1 && j.returned[0].targetBytes &&
    [null,id].includes(j.returned[0].labelledAs));
  assert.deepEqual(j.prefix.slice(7).flatMap((v:J)=>v.images.map((m:J)=>m.hash)),[original[i].hash]);
  return {visual:j.visual,correct:j.correct,recovered:id,blind:cache(j.steps.at(-1).usage)};
}
const repeated=process.argv.includes("--repeat");
const root=resolve(import.meta.dirname,repeated?"../../local/issue33-switch-repeat":"../../local/issue33-production");
const actual:string[]=[];
for (const d of readdirSync(root,{withFileTypes:true})) {
  if (!d.isDirectory() || !/^(auto|managed)-[\w-]+$/.test(d.name)) continue;
  const j=JSON.parse(readFileSync(join(root,d.name,"summary.json"),"utf8"));
  if (j.args.includes("--long")) continue;
  assert(j.args.includes("--production") && j.model==="gpt-6.2-sol" && j.notArchived===0);
  assert(j.steps.every((s:J)=>s.status==="completed"));
  const key=j.arm+"-"+(j.mixedSeed?"mixed":j.packSeed?"pack":"recovery");
  actual.push(key);
  console.log(key,JSON.stringify(j.args.includes("--recall")?verifyRecovery(j):verifySwitch(j)));
}
assert.deepEqual(actual.sort(),repeated?["auto-mixed","managed-mixed"]:["auto-mixed","managed-mixed","managed-pack","managed-recovery"]);
