// Offline audit of issue33-live --production --long --audit --prefix.
// Run without --partial to require one complete HTTP/WS pair per seed.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { withoutRecords } from "../../plugin/src/core/notes.ts";
import { longSeeds, longTask } from "./issue33-long.ts";
import { scoreVision } from "./issue33-vision-fixture.ts";

type J = Record<string, any>;
const sum = (ns: number[]) => ns.reduce((a,b)=>a+b,0);
const fixtures = new Map<number, ReturnType<typeof longTask>>();
const isInput = (r: J) => r.transport==="http" || r.frame==="input";

function cache(u: J[]) {
  const hit=sum(u.map(v=>v.cachedInputTokens)), input=sum(u.map(v=>v.inputTokens));
  return { responses:u.length, hit, miss:input-hit, rate:+(100*hit/input).toFixed(3),
    zeros:u.filter(v=>v.cachedInputTokens===0).length };
}

export function measureLong(j: J) {
  const seed: number=j.longSeed, http=j.arm==="auto";
  assert(longSeeds.includes(seed), "unrecognised seed");
  assert.equal(j.arm,http?"auto":"managed");
  assert.equal(j.model,"gpt-6.2-sol");
  assert.deepEqual([...j.args].sort(),["--audit","--long","--prefix","--production"]);
  assert.equal(j.notArchived,0);
  if (!fixtures.has(seed)) fixtures.set(seed,longTask(seed));
  const {steps,versions,answers}=fixtures.get(seed)!;
  const first=j.steps[0];
  assert(j.steps.length===1 && first?.status==="completed","incomplete turn");
  const usage: J[]=first.usage;
  assert.deepEqual(j.labels,steps.map(([label])=>label));
  assert.equal(first.tools.length,steps.length,"tool count");
  assert(first.tools.every((s: string)=>s.endsWith(":completed")),"tool failure");
  assert.equal(usage.length,steps.length+1,"CLI usage count");
  assert.deepEqual([j.copies,j.fetched],[[],[]]);
  const originals=versions.map(({png,width,height})=>{
    const data=png.toString("base64");
    const hash=createHash("sha256").update(data).digest("hex").slice(0,16);
    return {hash,width,height,detail:null,base64:data.length};
  });
  assert.deepEqual(j.images,originals.map((v,i)=>["IMG-"+String(i+1).padStart(3,"0"),"generated",v.base64,false]));
  const at=steps.flatMap(([,parts],i)=>parts.length?[i+1]:[]);
  assert.equal(at.length,originals.length);
  const frames: J[]=j.frames.filter((f:J)=>f.generate);
  const warm: J[]=j.requests.filter((r:J)=>r.frame==="warmup");
  const wire: J[]=j.requests.filter(isInput);
  assert.equal(wire.length,j.prefix.length,"outgoing observation count");
  assert.equal(wire.length,frames.length,"client observation count");
  assert(!j.requests.some((r:J)=>r.frame?.includes("fallback")),"unexpected fallback");
  assert(warm.every(r=>r.managed && r.bytes>0));
  assert.equal(j.frames.length-frames.length,warm.length,"prewarm count");
  assert(j.frames.every((f:J)=>f.generate || (f.transport==="ws" && f.completed && !f.length && !f.previous)),
    "unexpected prewarm");
  const ok: J[]=[], extra: J[]=[], replays: number[]=[], net: number[]=[];
  for (const [k,r] of wire.entries()) {
    const i=ok.length, f=frames[k], p=j.prefix[k], u=usage[i];
    const label="submission "+(k+1);
    const n=at.filter(t=>t<=i).length, newImage=at.includes(i);
    const delta=!http && r.delta;
    const visible=delta ? originals.slice(n-Number(newImage),n) : originals.slice(0,n);
    assert.equal(r.transport,http?"http":"websocket",label);
    assert.equal(f.transport,http?"http":"ws",label);
    assert.equal(f.model,j.model,label);
    assert.equal(f.lite,frames[0].lite,label+" client mode changed");
    assert(r.auto && r.omitted===0 && r.bytes>0 && !r.canvas,label);
    assert(p.key && !p.changed.length && f.previous===p.linked,label);
    assert.equal(r.images,visible.length,label);
    assert.deepEqual(f.imageDetails.map(({hash,width,height,detail,base64}:J)=>({hash,width,height,detail,base64})),
      visible.map(v=>({...v,hash:v.hash.slice(0,12)})),label+" before CAM");
    assert.deepEqual(p.images,visible.map(({base64,...v})=>v),label+" after CAM");
    assert.equal(p.markers,http?0:delta?Number(newImage && n>1):Math.max(0,n-1),label+" group boundaries");
    if (http) {
      assert(!p.linked && r.encoding==="zstd" && p.items===f.length+Number(n>0),label);
      if (k) assert.equal(p.prefix.extends,i!==at[0] || wire[k-1].status===0,label+" HTTP prefix");
      if (r.status===0) {
        // A submission followed by the identical full input. Its receipt
        // is unknown. Never count a second set of completion tokens.
        assert(!f.completed && wire[k+1]?.bytes===r.bytes && j.prefix[k+1].prefix?.common===p.items,label);
        extra.push(r);
        continue;
      }
      assert.equal(r.status,200,label);
    } else {
      assert(r.managed && r.wireImages===visible.length && typeof r.delta==="boolean",label);
      if (delta) assert(i>0 && p.linked && f.length===1 && p.items===1+Number(newImage),label+" WS delta");
      else {
        assert(f.length>1 && p.items===f.length+n,label+" WS full input");
        if (i) replays.push(i+1);
      }
    }
    assert(f.completed && f.contextCompression.completed===(http?"disabled":"enabled"),label+" missing completion or mode change");
    assert(u && [u.inputTokens,u.outputTokens,u.cachedInputTokens].every(v=>Number.isSafeInteger(v) && v>=0) &&
      u.inputTokens>0 && u.cachedInputTokens<=u.inputTokens,label+" invalid usage");
    assert.deepEqual([f.usage?.input_tokens,f.usage?.output_tokens,f.usage?.input_tokens_details?.cached_tokens],
      [u.inputTokens,u.outputTokens,u.cachedInputTokens],label+" CLI/server usage");
    if (newImage) net.push(u.inputTokens-usage[i-1].inputTokens-usage[i-1].outputTokens);
    ok.push(r);
  }
  assert.equal(ok.length,usage.length,"completed request count");
  const score=scoreVision(first.reply,answers);
  assert.deepEqual(j.chart,score);
  const lines=withoutRecords(first.reply).trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const errors=answers.flatMap((v,i)=>score.points[i]?[]:[{line:i+1,expected:v,got:lines[i]??null}]);
  return {seed,arm:http?"H":"W",lite:frames[0].lite,tools:steps.length,correct:score.correct,total:score.total,format:score.format,errors,
    ms:first.ms,originals:originals.length,uploads:sum(ok.map(r=>http?r.images:r.wireImages)),replays,
    bytes:sum([...ok,...warm].map(r=>r.bytes)),peak:Math.max(...wire.map(r=>r.bytes)),
    extraSubmissions:extra.length,extraBytes:sum(extra.map(r=>r.bytes)),extraUploads:sum(extra.map(r=>r.images)),
    upstreamRetries:sum(wire.map(r=>r.retries??0)),cliErrors:first.attempts??0,
    from:at[0],imageRequests:at.map(i=>i+1),net,usage};
}
type Row=ReturnType<typeof measureLong>;

function totals(rows: Row[]) {
  const total=(key:keyof Row)=>sum(rows.map(r=>Number(r[key])));
  return {tasks:rows.length,score:[total("correct"),total("total")],exact:rows.filter(r=>r.format && r.correct===r.total).length,
    originals:total("originals"),uploads:total("uploads"),bytes:total("bytes"),ms:total("ms"),
    extraSubmissions:total("extraSubmissions"),extraBytes:total("extraBytes"),extraUploads:total("extraUploads"),
    upstreamRetries:total("upstreamRetries"),cliErrors:total("cliErrors"),
    all:cache(rows.flatMap(r=>r.usage)),first:cache(rows.map(r=>r.usage[0])),
    fromImage:cache(rows.flatMap(r=>r.usage.slice(r.from)))};
}

if (import.meta.main) {
  const root=resolve(import.meta.dirname,"../../local/issue33-production");
  const partial=process.argv.includes("--partial");
  const rows: Row[]=[];
  let issues=0;
  for (const d of existsSync(root)?readdirSync(root,{withFileTypes:true}):[]) {
    if (!d.isDirectory() || !/^(auto|managed)-[\w-]+$/.test(d.name)) continue;
    const path=join(root,d.name,"summary.json");
    let j:J={};
    try {
      if (!existsSync(path)) {
        const progress=join(root,d.name,"data","prefix.jsonl");
        const n=existsSync(progress)?readFileSync(progress,"utf8").split("\n").length-1:0;
        throw Error("missing summary ("+n+" outgoing observations so far)");
      }
      j=JSON.parse(readFileSync(path,"utf8"));
      if (!j.args.includes("--long")) continue;
      assert(d.name.startsWith(j.arm+"-"),"directory arm mismatch");
      rows.push(measureLong(j));
    } catch (e) {
      issues++;
      const requests:J[]=Array.isArray(j?.requests)?j.requests:[], first=j?.steps?.[0];
      const sent=requests.filter(r=>isInput(r) || r.frame==="warmup");
      console.error(JSON.stringify({trial:d.name,seed:j?.longSeed,problem:e instanceof Error?e.message:String(e),
        status:first?.status,cliErrors:first?.attempts,notArchived:j?.notArchived,usage:first?.usage?.length,
        inputs:requests.filter(isInput).length,upstreamRetries:sum(requests.map(r=>r.retries??0)),
        recordedBytes:sum(sent.map(r=>r.bytes??0)),recordedUploads:sum(sent.map(r=>r.wireImages??r.images??0)),
        failed:requests.filter(r=>r.transport==="http" && r.status!==200).map(r=>r.status),
        fallback:requests.filter(r=>r.frame?.includes("fallback")).map(r=>r.reason)}));
    }
  }
  rows.sort((a,b)=>a.seed-b.seed || a.arm.localeCompare(b.arm));
  for (const {usage,from,...row} of rows) console.log(JSON.stringify({...row,all:cache(usage),fromImage:cache(usage.slice(from)),
    hits:usage.map(u=>u.cachedInputTokens)}));
  for (const seed of longSeeds) {
    const pair=rows.filter(r=>r.seed===seed);
    for (const arm of ["H","W"]) {
      const count=pair.filter(r=>r.arm===arm).length;
      if (count!==1) { issues++; console.error(JSON.stringify({arm,seed,count,expected:1})); }
    }
    if (new Set(pair.map(r=>r.lite)).size>1) {
      issues++;
      console.error(JSON.stringify({seed,problem:"inconsistent client mode"}));
    }
  }
  // Partial rows are useful while the live runner is working. Aggregate
  // comparisons require complete pairs and no failed or duplicate trials.
  if (!issues) for (const arm of ["H","W"]) console.log(JSON.stringify({arm,...totals(rows.filter(r=>r.arm===arm))}));
  else if (!partial) process.exitCode=1;
}
