import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { cases, pack } from "./issue33-pack.ts";
import { cache, measurePack } from "./issue33-pack-summary.ts";
import { scoreVision } from "./issue33-vision-fixture.ts";

test("blind packs contain 46 originals with independently checkable positions",()=>{
  const hashes=new Set<string>();
  let points=0;
  for (const [seed,sizes] of cases) {
    const {steps,versions,answers,question}=pack(seed);
    assert.deepEqual(steps.filter(s=>s[1].length).map(s=>s[1].length),sizes);
    assert(!/IMG-|\b[2-5]\b/.test(question));
    assert.deepEqual(answers,[String(versions.length),...versions.flatMap(v=>v.answers)]);
    assert.equal(new Set(versions.map(v=>v.answers.join(" "))).size,versions.length);
    for (const {png} of versions) hashes.add(createHash("sha256").update(png).digest("hex"));
    points+=answers.length;
  }
  assert.equal(points,196);
  assert.equal(hashes.size,46);
});

test("cache includes zero hits and weights by tokens",()=>{
  assert.deepEqual(cache([{inputTokens:100,cachedInputTokens:0},{inputTokens:900,cachedInputTokens:800}]),
    {hit:800,miss:200,rate:80,zeros:1,n:2});
});

test("batch audit flags reordering, spurious images, lost links and failed archiving",()=>{
  const {versions,steps,answers}=pack(31);
  const images=versions.map(({png})=>({
    hash:createHash("sha256").update(png.toString("base64")).digest("hex").slice(0,16),
    width:png.readUInt32BE(16),height:png.readUInt32BE(20),detail:null,
  }));
  const reply=answers.join("\n");
  const usage=Array.from({length:5},(_,i)=>({inputTokens:100+i*10,outputTokens:5,cachedInputTokens:100}));
  const j={
    model:"gpt-6.2-sol",arm:"managed",notArchived:0,packSeed:31,
    args:["--audit","--prefix","--pack","--groups"],labels:steps.map(s=>s[0]),
    steps:[{status:"completed",reply,usage,tools:steps.map(()=>"tool:completed")}],
    images:versions.map(({png},i)=>["IMG-00"+(i+1),"generated",png.toString("base64").length,false]),
    copies:[],fetched:[],chart:scoreVision(reply,answers),
    requests:usage.map((_,i)=>({frame:"input",transport:"websocket",managed:true,delta:i>0,bytes:60,auto:true,
      images:i===1?2:0,wireImages:i===1?2:0})),
    frames:usage.map((u,i)=>({generate:true,completed:true,contextCompression:{completed:"enabled"},
      imageDetails:i===1?images.map(v=>({hash:v.hash.slice(0,12)})):[],
      usage:{input_tokens:u.inputTokens,output_tokens:u.outputTokens,input_tokens_details:{cached_tokens:u.cachedInputTokens}}})),
    prefix:usage.map((_,i)=>({key:true,changed:[],markers:0,linked:i>0,items:i===1?2:1,images:i===1?images:[]})),
  };
  const ok=measurePack(j);
  assert.equal(ok.correct,9);
  assert.equal(ok.uploads,2);
  assert.equal(ok.bytes,300);
  for (const change of [
    (v:typeof j)=>v.prefix[1].images.reverse(),
    (v:typeof j)=>v.prefix[1].images.push(images[0]),
    (v:typeof j)=>v.prefix[1].images[0].height++,
    (v:typeof j)=>v.prefix[3].linked=false,
    (v:typeof j)=>v.requests[4].frame="fallback",
    (v:typeof j)=>v.notArchived++,
    (v:typeof j)=>v.frames[0].usage.input_tokens++,
  ]) {
    const broken=structuredClone(j);
    change(broken);
    assert.throws(()=>measurePack(broken));
  }
});
