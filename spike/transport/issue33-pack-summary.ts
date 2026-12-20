// Offline audit. Compare in display order and account separately for
// retries, warmups, blank controls and failures before the first input.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { withoutRecords } from "../../plugin/src/core/notes.ts";
import { cases, pack } from "./issue33-pack.ts";
import { separator } from "./issue33-separator.ts";
import { scoreVision } from "./issue33-vision-fixture.ts";

type J = Record<string,any>;
const sum = (a:number[])=>a.reduce((n,x)=>n+x,0);
function image(url:string) {
  const encoded=url.split(",")[1], png=Buffer.from(encoded,"base64");
  const hash=createHash("sha256").update(encoded).digest("hex").slice(0,16);
  return {hash,width:png.readUInt32BE(16),height:png.readUInt32BE(20),detail:null};
}

const fixtures=new Map<number,ReturnType<typeof pack>>();
export function measurePack(j:J) {
  if (!fixtures.has(j.packSeed)) fixtures.set(j.packSeed,pack(j.packSeed));
  const {steps,sizes,versions,answers,type}=fixtures.get(j.packSeed)!;
  const http=j.arm==="auto", pixel=j.args.includes("--separate");
  assert.equal(j.model,"gpt-6.2-sol");
  assert.equal(j.notArchived,0);
  assert.deepEqual([...j.args].sort(),["--audit","--prefix","--pack",...(j.args.includes("--replicate")?["--replicate"]:[]),...(http?[]:[pixel?"--separate":"--groups"])].sort());
  assert.equal(j.arm,http?"auto":"managed");
  assert.deepEqual(j.labels,steps.map(v=>v[0]));
  const first=j.steps[0], usage:J[]=first.usage;
  assert(j.steps.length===1 && !first.attempts && first.status==="completed");
  assert.equal(usage.length,steps.length+1);
  assert.equal(first.tools.length,steps.length);
  assert(first.tools.every((s:string)=>s.endsWith(":completed")));
  assert.deepEqual(j.images,versions.map(({png},i)=>["IMG-"+String(i+1).padStart(3,"0"),"generated",png.toString("base64").length,false]));
  assert.deepEqual([j.copies,j.fetched],[[],[]]);
  const frames:J[]=j.frames.filter((f:J)=>f.generate);
  const wire:J[]=j.requests.filter((r:J)=>r.transport==="http" || r.frame==="input");
  const warm:J[]=j.requests.filter((r:J)=>r.frame==="warmup");
  assert(!j.requests.some((r:J)=>r.frame?.includes("fallback")));
  assert.equal(frames.length,wire.length);
  assert.equal(j.prefix.length,wire.length);
  const ok:J[]=[], retries:J[]=[];
  const net:number[]=[];
  const from=steps.findIndex(s=>s[1].length>0)+1;
  for (const [k,r] of wire.entries()) {
    const f=frames[k], p=j.prefix[k], i=ok.length;
    const batch=i>0 ? steps[i-1][1] : [];
    const raw=http ? steps.slice(0,i).flatMap(s=>s[1]) : batch;
    const original=raw.map(v=>image(v.imageUrl));
    const sent=pixel ? original.flatMap((im,n)=>n?[image(separator),im]:[im]) : original;
    // The passive tap sees the request before labels and blank controls.
    assert.deepEqual(f.imageDetails.map((v:J)=>v.hash),original.map(v=>v.hash.slice(0,12)));
    assert.deepEqual(p.images.map(({hash,width,height,detail}:J)=>({hash,width,height,detail})),sent);
    assert.equal(p.markers,Number(!http && i>0 && steps[i-1][0]==="batch-1"));
    assert(p.key && !p.changed.length && r.auto && !r.omitted && r.bytes>0 && !r.retries);
    assert.equal(r.images,original.length);
    if (http) {
      assert.equal(r.transport,"http");
      if (k) assert.equal(p.prefix.extends,i!==from || wire[k-1].status===0);
      if (r.status===0) {
        assert(!f.completed && wire[k+1]?.status===200);
        assert.equal(wire[k+1].bytes,r.bytes);
        assert.equal(j.prefix[k+1].prefix.common,p.items);
        retries.push(r);
        continue;
      }
      assert.equal(r.status,200);
    } else {
      assert(r.managed && r.delta===(i>0) && r.wireImages===sent.length);
      if (i) assert(p.linked && p.items===1+Number(batch.length>0));
    }
    assert(f.completed && f.contextCompression.completed===(http?"disabled":"enabled"));
    assert.equal(f.usage.input_tokens,usage[i].inputTokens);
    assert.equal(f.usage.output_tokens,usage[i].outputTokens);
    assert.equal(f.usage.input_tokens_details.cached_tokens,usage[i].cachedInputTokens);
    if (batch.length) net.push(usage[i].inputTokens-usage[i-1].inputTokens-usage[i-1].outputTokens);
    ok.push(r);
  }
  assert.equal(ok.length,usage.length);
  const score=scoreVision(first.reply,answers);
  assert.deepEqual(j.chart,score);
  const lines=withoutRecords(first.reply).trim().split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  const faults=answers.flatMap((a,i)=>score.points[i]?[]:[{i,expected:a,got:lines[i]}]);
  const exact=versions.filter((_,i)=>score.points.slice(1+4*i,5+4*i).every(Boolean)).length;
  const fail=Number(!score.format || faults.length>0);
  const labels=Number(JSON.stringify(first.reply.match(/\bIMG-\d+/g))===JSON.stringify(j.images.map((v:J)=>v[0])));
  const heads=new Set(sizes.map((_,i)=>sum(sizes.slice(0,i))));
  const headErrors=faults.filter(({i})=>i && heads.has(Math.floor((i-1)/4))).length;
  const tailErrors=faults.filter(({i})=>i && !heads.has(Math.floor((i-1)/4))).length;
  return {seed:j.packSeed,arm:http?"H":pixel?"P":"W",type,sizes,usage,net,fail,exact,
    total:score.total,correct:score.correct,count:Number(score.points[0]),reported:lines[0],faults,
    from,labels,headErrors,tailErrors,ms:first.ms,
    bytes:sum([...warm,...ok].map(r=>r.bytes)),uploads:sum(ok.map(r=>http?r.images:r.wireImages)),
    retries:retries.length,retryBytes:sum(retries.map(r=>r.bytes)),retryImages:sum(retries.map(r=>r.images))};
}
type Row=ReturnType<typeof measurePack>;
export function cache(u:J[]) {
  const hit=sum(u.map(v=>v.cachedInputTokens)),input=sum(u.map(v=>v.inputTokens));
  return {hit,miss:input-hit,rate:+(100*hit/input).toFixed(3),zeros:u.filter(v=>!v.cachedInputTokens).length,n:u.length};
}
function report(rows:Row[]) {
  const total=(k:keyof Row)=>sum(rows.map(v=>Number(v[k])));
  return {tasks:rows.length,fail:total("fail"),count:total("count"),exact:total("exact"),
    labels:total("labels"),errors:[total("headErrors"),total("tailErrors")],
    score:[total("correct"),total("total")],bytes:total("bytes"),uploads:total("uploads"),ms:total("ms"),
    retries:[total("retries"),total("retryBytes"),total("retryImages")],
    all:cache(rows.flatMap(r=>r.usage)),first:cache(rows.map(r=>r.usage[0])),
    visual:cache(rows.flatMap(r=>r.usage.slice(r.from))),after:cache(rows.flatMap(r=>r.usage.slice(r.from+1)))};
}
if (import.meta.main) {
  const repeat=process.argv.includes("--replicate");
  const root=resolve(import.meta.dirname,"../../local/issue33-pack"+(repeat?"-repeat":""));
  const partial=process.argv.includes("--partial");
  const rows:Row[]=[];
  for (const d of readdirSync(root,{withFileTypes:true})) {
    if (!d.isDirectory() || !/^(auto|managed)-[\w-]+$/.test(d.name)) continue;
    const file=join(root,d.name,"summary.json");
    if (partial && !existsSync(file)) continue;
    const j=JSON.parse(readFileSync(file,"utf8"));
    if (partial && !j.requests) continue;
    assert.equal(j.args.includes("--replicate"),repeat);
    try { rows.push(measurePack(j)); }
    catch (e) { console.error("Audit failed",j.packSeed,j.arm,j.args); throw e; }
  }
  rows.sort((a,b)=>a.seed-b.seed || a.arm.localeCompare(b.arm));
  for (const r of rows) console.log(r.seed,r.arm,r.reported,r.correct+"/"+r.total,r.net.join("/"),
    cache(r.usage).rate,r.bytes,r.ms,r.usage.map(u=>u.cachedInputTokens).join("/"),r.fail && r.arm!=="P"?JSON.stringify(r.faults):"");
  if (repeat && !partial) {
    assert.deepEqual(rows.filter(r=>r.arm==="W").map(r=>r.seed),[34,36,37,38]);
    assert(!rows.some(r=>r.arm==="P"));
    assert.deepEqual(rows.filter(r=>r.arm==="W").map(r=>r.seed),rows.filter(r=>r.arm==="H").map(r=>r.seed));
  }
  const matched=rows.filter(r=>r.arm==="H" && rows.some(w=>w.arm==="W" && w.seed===r.seed &&
    r.usage[0].cachedInputTokens===w.usage[0].cachedInputTokens)).map(r=>r.seed);
  for (const arm of ["H","W","P"]) {
    const selected=rows.filter(r=>r.arm===arm);
    if (!partial && !repeat) assert.deepEqual(selected.map(r=>r.seed),cases.filter(([s])=>arm!=="P"||s<=33).map(([s])=>s));
    if (arm!=="P") {
      for (const type of ["chart","edge","matched-first"]) {
        const subset=selected.filter(r=>type==="matched-first" ? matched.includes(r.seed) : r.type===type);
        if (subset.length) console.log(arm,type,JSON.stringify(report(subset)));
      }
    }
    for (const batches of [0,1,2]) {
      const group=selected.filter(r=>!batches || r.sizes.length===batches);
      if (group.length && (arm!=="P" || !batches)) console.log(arm,batches,JSON.stringify(report(group)));
    }
  }
}
