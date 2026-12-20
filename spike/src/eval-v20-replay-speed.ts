// Local processing time only. No transport, production session or model.
// Warm file caches and measure repeated full requests. Do not persist new
// receipts between iterations or estimate end-to-end latency from these.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { buildOf } from "../../plugin/src/engine.ts";
import { capacityFixture } from "./eval-v20-capacity.ts";
import { appendLayout } from "./eval-v20-wire-long.ts";

const plans = [
  {name:"plain", n:0, side:0, lines:0},
  {name:"one", n:1, side:192, lines:0},
  {name:"two", n:2, side:256, lines:0},
  {name:"five", n:5, side:224, lines:0},
  {name:"review", n:8, side:192, lines:900},
  {name:"tools", n:23, side:64, lines:80},
  {name:"tight", n:14, side:128, lines:24, limit:384*1024},
  {name:"smaller", n:14, side:128, lines:24, limit:224*1024},
];
export async function localSpeed(repetitions=31, http=false) {
  const results = [];
  for(const plan of plans) {
    using tmp = mkdtempDisposableSync(join(tmpdir(),"cam-replay-speed-"));
    const {ctx,append,input} = capacityFixture(tmp.path, plan.side);
    const file=join(ctx.sessionsDir,globSync("**/*.jsonl",{cwd:ctx.sessionsDir})[0]);
    for(let i=0;i<plan.n;i++){
      append();
      if(plan.lines && i%3===0)appendLayout(input,file,i,plan.lines);
    }
    const request=Buffer.from(JSON.stringify({model:"synthetic",input,...(http?{}:{type:"response.create",
      client_metadata:{thread_id:ctx.threadId,turn_id:ctx.turnId}})}));
    const delays:number[]=[];
    let expected:string|undefined,bytes=0, kept=0;
    for(let i=-5;i<repetitions;i++) {
      const begin=performance.now();
      try {
        const fullLimit=plan.limit??32*1024**2;
        let data:Buffer;
        if(http) {
          const result=rewriteBody(request,undefined,ctx.threadId,ctx.sessionsDir,ctx.dir,ctx.turnId,
            null,undefined,{deferEncode:true,replayBudget:{dir:ctx.dir,limit:fullLimit,stage:()=>{}}});
          data=result.body;
          kept=result.report.sentImageHashes.length;
        }else{
          const socket = new WsTurn({...ctx,fullLimit});
          const out=await socket.prepare(request);
          socket.checkSelection();
          data=out.data;
          kept=out.stats.wireImages;
        }
        if(i>=0)delays.push(performance.now()-begin);
        const hash=createHash("sha256").update(data).digest("hex");
        expected??=hash;
        assert.equal(hash,expected);
        bytes=data.length;
      } catch(e) {
        if(!(e instanceof Error) || e.message!=="full replay exceeds limit")throw e;
        assert.equal(i,-5);
        break;
      }
    }
    delays.sort((a,b)=>a-b);
    const ms = (fraction:number)=>delays.length? Number(delays[Math.floor(fraction*delays.length)].toFixed(3)):null;
    results.push({name:plan.name, raw:request.length, bytes, kept, hash:expected, medianMs:ms(.5), p95Ms:ms(.95)});
  }
  return {build:buildOf(), node:process.version, repetitions, http, results};
}

if (import.meta.main) {
  process.env.CAM_LANG="zh";
  process.env.CAM_MAX_BODY_MIB="256";
  console.log(JSON.stringify(await localSpeed(31,process.argv.includes("--http")),null,2));
}
