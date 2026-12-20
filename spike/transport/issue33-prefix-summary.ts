// Offline. Refuse incomplete pairs and expose retries, including HTTP
// submissions without completion. Do not infer backend receipt from a send.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { series } from "./issue33-series.ts";
import { scoreVision } from "./issue33-vision-fixture.ts";

type J = Record<string,any>;
const sum = (a:number[])=>a.reduce((n,x)=>n+x,0);
const root = resolve(import.meta.dirname,"../../local/issue33-prefix");
const seed = (s:string)=>parseInt([...s].reverse().map(c=>+(c==="R")).join(""),2);
const trials:J[] = [];
for (const d of readdirSync(root,{withFileTypes:true})) {
  if (!d.isDirectory() || !/^(auto|managed)-[\w-]+$/.test(d.name)) continue;
  const j=JSON.parse(readFileSync(join(root,d.name,"summary.json"),"utf8"));
  assert(j.args.includes("--prefix") && j.args.includes("--audit") && j.model==="gpt-6.2-sol");
  assert(j.notArchived===0 && j.steps[0]?.status==="completed");
  trials.push(j);
}
function cache(usage:J[]) {
  const hit=sum(usage.map(v=>v.cachedInputTokens)),input=sum(usage.map(v=>v.inputTokens));
  return {hit,miss:input-hit,rate:+(100*hit/input).toFixed(2)};
}
function net(u:J[],i:number) {
  return u[i].inputTokens-u[i-1].inputTokens-u[i-1].outputTokens;
}
function measure(j:J) {
  const http=j.arm==="auto", late=j.args.includes("--late"), skip=late?6:0;
  const id=seed(j.expected);
  const {versions,answers,steps}=series(id,late);
  const first=j.steps[0], u:J[]=first.usage;
  assert(j.steps.length===1 && !first.attempts && first.tools.length===steps.length);
  assert.equal(u.length,steps.length+1);
  assert.equal(j.images.length,4);
  const raw = !http && !j.args.includes("--groups");
  assert(!raw || j.args.includes("--repeat"));
  const frames:J[]=j.frames.filter((f:J)=>f.generate);
  const requests:J[]=j.requests.filter((r:J)=>r.transport==="http" || r.frame==="input");
  const warm=j.requests.filter((r:J)=>r.frame==="warmup");
  assert.equal(requests.length,frames.length);
  assert.equal(requests.length,j.prefix.length);
  assert(!j.requests.some((r:J)=>r.frame?.includes("fallback")));
  const hashes=versions.map(v=>createHash("sha256").update(v.png.toString("base64")).digest("hex").slice(0,16));
  const ok:J[]=[],extra:J[]=[];
  for (const [k,r] of requests.entries()) {
    const f=frames[k], p=j.prefix[k];
    const i=ok.length, t=i-skip, image=t>0 && t<=7 && t%2===1;
    const n=Math.min(4,Math.max(0,Math.ceil(t/2)));
    const expected=http ? hashes.slice(0,n) : image ? [hashes[n-1]] : [];
    assert.deepEqual(p.images.map((im:J)=>im.hash),expected);
    assert.deepEqual(f.imageDetails.map((im:J)=>im.hash),expected.map(h=>h.slice(0,12)));
    for (const im of p.images) {
      const v=versions[hashes.indexOf(im.hash)];
      assert.deepEqual([im.width,im.height,im.detail],[v.width,v.height,null]);
    }
    assert.equal(p.markers,Number(!http && !raw && image && n>1));
    assert(p.key && !p.changed.length && r.auto && !r.omitted && r.bytes>0 && !r.retries);
    if (http) {
      assert.equal(r.images,n);
      if (k>0) assert.equal(p.prefix.extends,i!==skip+1 || requests[k-1].status===0);
      if (r.status===0) {
        assert(!f.completed && requests[k+1]?.status===200);
        assert.equal(requests[k+1].bytes,r.bytes);
        assert.equal(j.prefix[k+1].prefix?.common,p.items);
        extra.push(r); continue;
      }
      assert.equal(r.status,200);
    } else {
      assert(r.managed && r.delta===(i>0) && r.wireImages===expected.length);
      if (i) assert(p.linked && p.items===1+Number(image && (!raw || n===1)));
    }
    assert(f.completed && f.contextCompression.completed===(http?"disabled":"enabled"));
    assert.equal(f.usage.input_tokens,u[i].inputTokens);
    assert.equal(f.usage.input_tokens_details.cached_tokens,u[i].cachedInputTokens);
    ok.push(r);
  }
  assert.equal(ok.length,u.length);
  assert.deepEqual(j.labels,steps.map(v=>v[0]));
  const score=j.chart;
  assert.equal(score.total,8);
  assert.equal(score.correct,score.points.filter(Boolean).length);
  if (score.format) assert.deepEqual(scoreVision(first.reply.trim().split(/\r?\n/).filter(Boolean).slice(-8).join("\n"),answers),score);
  const bytes = sum([...warm,...ok].map(r=>r.bytes));
  const retryBytes = sum(extra.map(r=>r.bytes));
  return {arm:http?"http":raw?"raw":"groups",repeat:j.args.includes("--repeat"),id,late,score:score.correct,format:score.format,usage:u,bytes,retryBytes,
    uploads:sum(ok.map(r=>http?r.images:r.wireImages)),extras:extra.length,extraImages:sum(extra.map(r=>r.images)),
    hits:u.map(v=>v.cachedInputTokens),nets:[1,3,5,7].map(k=>net(u,k+skip)),fromImage:skip+1,
    frameCount:u.length,elapsed:first.ms};
}

const paired=trials.filter(j=>{
  if (!j.args.includes("--series")) return false;
  if (!j.requests.some((r:J)=>r.frame==="fallback")) return true;
  // A non-empty prewarm cannot be linked safely. Never pool the resulting
  // full HTTP session with successful WS tasks, even if its answer is correct.
  const warm = j.frames[0];
  assert(!warm.generate && warm.length && !warm.completed && !j.requests.some((r:J)=>r.frame==="input"));
  assert(j.frames.filter((r:J)=>r.generate).every((r:J)=>r.transport==="http"));
  console.log(JSON.stringify({excluded:"nonempty warmup",args:j.args,score:j.chart?.correct,
    input:j.steps[0].usage[0].inputTokens,lite:j.frames[1].lite}));
  return false;
}).map(measure);
for (const [late,repeat] of [[false,false],[true,false],[false,true]]) {
  for (const arm of repeat ? ["http","groups","raw"] : ["http","groups"]) {
    const rows=paired.filter(r=>r.arm===arm && r.late===late && r.repeat===repeat).sort((a,b)=>a.id-b.id);
    if (!rows.length && arm==="raw") { console.log("No valid unmodified repeat"); continue; }
    if (!paired.some(r=>r.late===late && r.repeat===repeat) && (late || repeat)) continue;
    assert.deepEqual(rows.map(r=>r.id),late?[126]:repeat?[101]:[43,68,101]);
    const total=(key:keyof typeof rows[number])=>sum(rows.map(r=>Number(r[key])));
    const from=(offset:number)=>cache(rows.flatMap(r=>r.usage.slice(r.fromImage+offset)));
    console.log(JSON.stringify({arm,late,repeat,score:total("score"),bytes:total("bytes"),retries:total("extras"),
      retryBytes:total("retryBytes"),uploads:total("uploads"),extraImages:total("extraImages"),ms:total("elapsed"),
      all:cache(rows.flatMap(r=>r.usage)),afterFirst:cache(rows.flatMap(r=>r.usage.slice(1))),image:from(0),second:from(2),
      rows:rows.map(({id,nets,hits,score,format,usage,fromImage,retryBytes})=>({id,nets,hits,score,format,retryBytes,image:cache(usage.slice(fromImage))}))}));
  }
}
for (const j of trials) {
  if (j.args.includes("--series")) continue;
  const u:J[]=j.steps[0].usage;
  const first=j.prefix.slice(0,u.length);
  const out={arm:j.arm,id:seed(j.expected),args:j.args.slice(2),score:j.chart?.correct,correct:j.correct??j.visual,
    keyStable:first.every((p:J)=>p.key && !p.changed.length),
    changes:first.flatMap((p:J,i:number)=>!p.linked && p.prefix && !p.prefix.extends?[i+1]:[]),
    nets:u.slice(1).map((_,i)=>net(u,i+1)),hits:u.map(v=>v.cachedInputTokens),
    fallback:j.requests.find((r:J)=>r.frame==="fallback")?.reason};
  if (j.args.includes("--split")) {
    const sent=j.requests.filter((r:J)=>r.frame==="input").slice(0,u.length);
    assert.deepEqual(sent.map((r:J)=>r.delta),[false,true,true,true,false,true,true]);
    assert.deepEqual(first[4].images,[...first[1].images,...first[2].images]);
    assert.equal(first[4].markers,1);
    assert.deepEqual(j.originals,[true,true]);
    assert(j.correct && j.returned.length===1 && j.returned[0].targetBytes && j.fetched.length===1);
    console.log(JSON.stringify({...out,target:j.returned[0].labelledAs,restoreMarker:j.prefix.at(-1).markers}));
  } else console.log(JSON.stringify(out));
}
console.log(JSON.stringify({archived:trials.length}));
