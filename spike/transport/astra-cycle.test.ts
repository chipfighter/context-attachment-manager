import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { Cycle, correct, firstGroup, policies } from "./astra-cycle.ts";
import { StudioAudit, hash } from "./astra-edit-audit.ts";
import { mixBank } from "./astra-takes.ts";

test("matched 24-step replay keeps the complete pair in order, including when crossing an eviction boundary", () => {
  const sine = Int16Array.from({ length: 160000 }, (_, i) => Math.round(18000 * Math.sin(i / 25)));
  const bank = mixBank(2173, sine, sine, sine);
  for (const policy of policies) {
    const cycle: Cycle = Object.assign(Object.create(Cycle.prototype), { policy, bank, issued: [], reviews: [], delivered: 0 });
    const input: object[] = [];
    let prior = 1, resets = 0;
    for (let n = 1; n <= 24; n++) {
      const result = cycle.perform("item/tool/call", { tool: "render_next", arguments: { review: n === 1 ? "START" : cycle.key(n-1) } });
      assert(result?.success);
      const output = result.contentItems[0].text;
      input.push({ type: "function_call", call_id: String(n), name: "render_next" },
        { type: "function_call_output", call_id: String(n), output });
      const { body, row } = cycle.inspect({ input }, "zstd");
      const request = JSON.parse(decodeBody(body, "zstd")!.toString());
      assert.deepEqual(cycle.inspect({ input }, "zstd").body, body);
      assert(!JSON.stringify(input).includes("audio_url"));
      const first = firstGroup(n, policy);
      if (first !== prior) resets++;
      prior = first;
      const sent: number[] = [];
      for (let i = 1; i <= n; i++) {
        const parts = request.input[i*2-1].output;
        const media = parts.filter((p: any) => p.type === "input_audio");
        const expected = i < first ? [] : i % 4 ? [i] : [[1,2,3,5,7,9][i/4-1],i];
        assert.equal(media.length, expected.length);
        expected.forEach((v,j) => {
          const data = Buffer.from(media[j].audio_url.split(",")[1], "base64");
          assert(data.equals(bank[v-1].data));
          sent.push(v);
        });
      }
      assert.deepEqual(sent, row.sent);
    }
    assert.equal(resets, { keep: 0, latest: 23, batch: 5, wide: 2 }[policy]);
  }
});

test("blind scores distinguish missing and incorrect judgments", () => {
  assert.deepEqual(correct("1h- 压低雨声", "1H-"), { knocks: true, bell: true, rain: null });
  assert.deepEqual(correct("2LV", "1LR"), { knocks: false, bell: true, rain: false });
  assert.deepEqual(correct("?", "3HV"), { knocks: false, bell: false, rain: false });
});

test("whole Code Mode groups expire together; a fresh comparison survives even when a prior version exits", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cycle-"));
  const storage = join(temp.path,"clips"), work = join(temp.path,"work");
  mkdirSync(storage); mkdirSync(work);
  const audit = new StudioAudit(n => firstGroup(n,"batch"));
  const input: object[] = [];
  for (let i=1; i<=7; i++) {
    const output = [];
    for (const v of [i, i === 7 ? 1 : i+10]) {
      const key = (i*100 + v).toString().padStart(32,"0"), ref = "CAM-CLIP-" + key;
      const data = Buffer.from([v]);
      writeFileSync(join(storage,key+".wav"), data);
      writeFileSync(join(storage,key+".json"), JSON.stringify({ ref, hash: hash(data), thread:"t", turn:"u" }));
      output.push({ type:"input_text",text:ref });
    }
    input.push({ type:"custom_tool_call", name:"exec", call_id:String(i) },
      { type:"custom_tool_call_output", call_id:String(i), output });
    const { body, row } = audit.inspect({ input },storage,work,"t","u",undefined);
    assert.equal(row.fresh.length, 2);
    assert.equal(row.expanded, i === 7 ? 6 : i*2);
    if (i === 7) {
      const parts = JSON.parse(body.toString()).input.flatMap((x: any) => x.output ?? []);
      assert.deepEqual(parts.filter((p:any) => p.type === "input_audio")
        .map((p:any) => Buffer.from(p.audio_url.split(",")[1],"base64")[0]), [5,15,6,16,7,1]);
    }
  }
});
