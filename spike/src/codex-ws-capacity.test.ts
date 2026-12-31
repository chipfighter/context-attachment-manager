import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { capacityFixture } from "./codex-capacity-fixture.ts";

for (const edge of [false,true]) test("append when replay exceeds the decoder from "+(edge?"image parts":"Base64 alone"), async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-delta-"));
  const {ctx,input,append} = capacityFixture(tmp.path,144);
  const previous = process.env.CAM_MAX_BODY_MIB;
  try {
    process.env.CAM_MAX_BODY_MIB = "1";
    const ws = new WsTurn(ctx);
    const frame = (n: number, full = false) => Buffer.from(JSON.stringify({ type:"response.create",
      client_metadata:{thread_id:ctx.threadId,turn_id:ctx.turnId},
      input:full ? input : input.slice(-1), previous_response_id:full ? undefined : "r"+(n-1) }));
    for(let n=1;n<=17;n++) {
      append(1,edge ? n<=2?131:132 : 144);
      const pulse = frame(n,n===1);
      assert.ok(pulse.length < 1024**2);
      if(n===15) {
        assert.ok(frame(n,true).length > 1024**2);
        const chars=input.filter(m=>m.output).reduce((sum,m)=>sum+m.output[0].image_url.split(",")[1].length,0);
        assert.equal(chars<1024**2,edge);
      }
      const result = await ws.prepare(pulse);
      assert.equal(result.stats.wireImages,1);
      assert.equal(result.stats.delta,n>1);
      assert.equal(!!result.stats.rewrite.rolloverDeferred,n>=15);
      const out = JSON.parse(result.data.toString()).input.find((i:any)=>i.call_id==="s"+n && i.output);
      assert.deepEqual(out.output.at(-1),input.at(-1)!.output[0]);
      ws.observe(Buffer.from(JSON.stringify({type:"response.completed",response:{id:"r"+n,status:"completed",
        output:[{type:"function_call",name:"screenshot",arguments:"{}",call_id:"s"+(n+1)}]}})));
    }
    // Forced reconnection with a larger limit still makes the normal rewrite.
    process.env.CAM_MAX_BODY_MIB = "2";
    const fresh=await new WsTurn(ctx).prepare(frame(17,true));
    assert.equal(fresh.stats.wireImages,7);
    assert.equal(fresh.stats.rewrite.replaced.length,10);
    writeSelection({threadId:ctx.threadId,auto:false,unchecked:{}},ctx.dir);
    append();
    await assert.rejects(ws.prepare(frame(18)),/automatic selection required/);
  } finally {
    if(previous===undefined) delete process.env.CAM_MAX_BODY_MIB;
    else process.env.CAM_MAX_BODY_MIB=previous;
  }
});
