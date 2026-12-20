import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { edgeFixture, scoreVision } from "./issue33-vision-fixture.ts";

// Four versions at separate steps. The final tool result carries the question.
// The answer key is kept local. Two values per version, scored independently.
export function series(seed: number, late = false) {
  const versions = [0,37,73,119].map(n => edgeFixture((seed+n)%256,seed));
  const steps: [string, { imageUrl: string }[]][] = [];
  if (late) for (let i=0;i<6;i++) steps.push(["wait-"+i,[]]);
  for (const [i, image] of versions.entries()) {
    steps.push(["version-"+(i+1), [{ imageUrl: "data:image/png;base64,"+image.png.toString("base64") }]]);
    steps.push(["text-"+(i+1), []]);
  }
  steps.push(["end",[]]);
  return { steps, versions, answers: versions.flatMap(v => [v.answers[0],v.answers[5]]),
    question: "For each of the four images in the original display order, read the three digits at top right and the three uppercase letters at bottom left. Return exactly eight lines, one value per line. Start with the digits in image one, then its letters, then the digits and letters of image two, and so on. No headings, numbering or commentary." };
}

// node spike/transport/issue33-series.ts — offline verification of the paired runs.
if (import.meta.main) {
  type Json = Record<string,any>;
  const root = resolve(import.meta.dirname,"../../local/issue33-series");
  const sum = (a: number[]) => a.reduce((x,y)=>x+y,0);
  function cache(usage: Json[]) {
    const hit = sum(usage.map(u=>u.cachedInputTokens)), input = sum(usage.map(u=>u.inputTokens));
    return {hit,miss:input-hit,pct:+(100*hit/input).toFixed(2)};
  }
  const groups = { http: [] as Json[], canvas: [] as Json[] };
  for (const d of readdirSync(root,{withFileTypes:true})) {
    if (!d.isDirectory() || !/^(auto|managed)-[\w-]+$/.test(d.name)) continue;
    const j = JSON.parse(readFileSync(join(root,d.name,"summary.json"),"utf8"));
    const http = j.arm === "auto", first = j.steps[0];
    assert(j.args.includes("--series") && j.args.includes("--audit") && j.model === "gpt-6.2-sol");
    assert(http || (j.args.includes("--rebase") && j.args.includes("--canvas")));
    assert(first?.status === "completed" && !first.attempts && first.tools.length === 9 && first.usage.length === 10);
    assert(j.notArchived === 0 && j.images.length === 4 && j.steps.length === 1);
    const seed = parseInt([...j.expected].reverse().map(c=>+(c==="R")).join(""),2);
    const {answers,versions} = series(seed);
    const hashes = versions.map(v=>createHash("sha256").update(v.png.toString("base64")).digest("hex").slice(0,12));
    const frames: Json[] = j.frames.filter((f:Json)=>f.generate);
    const inputs: Json[] = j.requests.filter((r:Json)=>r.status===200 || r.frame==="input");
    assert.equal(inputs.length,10);
    assert.equal(frames.length,10);
    assert(!j.requests.some((r: Json)=>r.frame?.includes("fallback")));
    for (const [i,f] of frames.entries()) {
      const n = Math.min(4,Math.ceil(i/2)), image = i%2 === 1 && i < 8;
      assert.deepEqual(f.imageDetails.map((p:Json)=>p.hash),http ? hashes.slice(0,n) : image ? [hashes[n-1]] : []);
      const r = inputs[i];
      assert(r.auto && !r.omitted && r.bytes > 0);
      if (http) assert(r.transport === "http" && r.images === n);
      else assert(r.managed && r.wireImages === Number(image) && r.delta === (i>=2) && !!r.canvas === (i===3 || i===7));
      if (f.usage) {
        assert.equal(f.usage.input_tokens,first.usage[i].inputTokens);
        assert.equal(f.usage.input_tokens_details.cached_tokens,first.usage[i].cachedInputTokens);
      }
    }
    // The full answer was graded before the live runner stored its 350-character
    // tail. A tail can begin halfway through a private feature annotation.
    const score = j.chart;
    assert.equal(score.total,8);
    assert.equal(score.correct,score.points.filter(Boolean).length);
    if (score.format) {
      const visible = first.reply.trim().split(/\r?\n/).filter(Boolean).slice(-8).join("\n");
      assert.deepEqual(scoreVision(visible,answers),score);
    }
    const warm = j.requests.filter((r: Json)=>r.frame==="warmup");
    groups[http?"http":"canvas"].push({seed,score:score.correct,format:score.format,points:score.points,ms:first.ms,usage:first.usage,
      bytes:sum([...warm,...inputs].map(r=>r.bytes)),images:sum(inputs.map(r=>http?r.images:r.wireImages))});
  }
  for (const [arm,rows] of Object.entries(groups)) {
    rows.sort((a,b)=>a.seed-b.seed);
    assert.deepEqual(rows.map(r=>r.seed),[43,68,101]);
    const total = (key:string)=>sum(rows.map(r=>r[key]));
    console.log(JSON.stringify({arm,score:total("score"),bytes:total("bytes"),images:total("images"),ms:total("ms"),
      all:cache(rows.flatMap(r=>r.usage)),fromImage:cache(rows.flatMap(r=>r.usage.slice(1))),
      fromEdit:cache(rows.flatMap(r=>r.usage.slice(3))),rows:rows.map(({usage,...r})=>({...r,all:cache(usage),fromImage:cache(usage.slice(1))}))}));
  }
}
