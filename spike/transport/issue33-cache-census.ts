// Additional context only. Earlier audited, six-response card tasks.
// Within-task comparisons only. The tasks were not randomized or independent.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
type J = Record<string,any>;
const all:J[]=[];
for (const folder of ["live","edges"]) {
  const root=resolve(import.meta.dirname,"../../local/issue33-"+folder);
  for (const d of readdirSync(root,{withFileTypes:true})) {
    if (!d.isDirectory() || !/^(auto|managed)-[\w-]+$/.test(d.name)) continue;
    const j=JSON.parse(readFileSync(join(root,d.name,"summary.json"),"utf8"));
    if (!j.args?.includes("--audit") || !j.args.includes("--visual")) continue;
    const u:J[]=j.steps[0].usage;
    assert(j.model==="gpt-6.2-sol" && j.notArchived===0 && u.length===6);
    const http=j.arm==="auto", inputs=j.requests.filter((r:J)=>r.frame==="input" || r.status===200).slice(0,6);
    const sent=j.frames.filter((f:J)=>f.generate).slice(0,6);
    assert.equal(inputs.length,6);
    assert.equal(sent.length,6);
    for (const [i,f] of sent.entries()) {
      assert.equal(f.transport,http?"http":"ws");
      assert.equal(f.images,i===0?0:http || i===1?2:0);
      if (f.usage) assert.equal(f.usage.input_tokens_details.cached_tokens,u[i].cachedInputTokens);
      const r=inputs[i];
      assert(r.auto && !r.omitted);
      if (!http) assert(r.managed && r.delta===(i>=2));
    }
    all.push({arm:http?"http":j.args.includes("--canvas")?"canvas":"ws",u});
  }
}
for (const arm of ["http","ws","canvas"]) {
  const rows=all.filter(r=>r.arm===arm);
  const cache=(from:number,to?:number)=>{
    const values=rows.flatMap(row=>row.u.slice(from,to));
    const hit=values.reduce((n,v)=>n+v.cachedInputTokens,0),input=values.reduce((n,v)=>n+v.inputTokens,0);
    return {requests:values.length,zero:values.filter(v=>!v.cachedInputTokens).length,
      hit,miss:input-hit,rate:+(100*hit/input).toFixed(2)};
  };
  console.log(JSON.stringify({arm,first:cache(0,1),withImages:cache(1,2),tail:cache(2),all:cache(0)}));
}
