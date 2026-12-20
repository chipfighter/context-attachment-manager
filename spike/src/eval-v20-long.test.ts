import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pageFacts } from "./acceptance-pages.ts";
import { longReview, ReviewMeter } from "./eval-v20-long.ts";

test("published paired review reconciles with the host totals and keeps the unmetered attempt separate", () => {
  const data = JSON.parse(readFileSync(new URL("../../eval/validation/retrieval/v20-review.json",import.meta.url),"utf8"));
  const tasks = longReview(pageFacts(9,data.seed));
  assert.equal(data.turns.length,tasks.length);
  assert.deepEqual(data.camUnmetered,[{turn:7,status:429,usage:null}]);
  for(const arm of ["direct","cam"]){
    const meter = new ReviewMeter();
    let inputTokens = 0, cachedInputTokens = 0, outputTokens = 0;
    for(const [i,t] of data.turns.entries()){
      assert.equal(t.task,tasks[i].name);
      assert.equal(t[arm].ok,true);
      assert.deepEqual(t.targets,tasks[i].targets.map(n=>n+1));
      assert.deepEqual(t.cam.fetches,t.targets.length?[t.targets]:[]);
      assert.deepEqual(t.cam.delivered,(tasks[i].upload??tasks[i].targets).map(n=>n+1));
      for(const [input,cached,output] of t[arm].usage){
        inputTokens+=input;cachedInputTokens+=cached;outputTokens+=output;
        meter.record(i+1,[{last:{inputTokens:input,cachedInputTokens:cached,outputTokens:output},
          total:{inputTokens,cachedInputTokens,outputTokens}}],"completed",0);
      }
    }
    const {total,credits} = meter.report();
    assert.deepEqual([total.requests,total.input,total.cached,total.output,credits],
      arm==="direct"?[14,176877,166401,77,0.9590525]:[17,151217,134658,460,1.279595]);
  }
});

test("the review covers all nine pages once, with an independent final pair, without leaking PINs", () => {
  const pages = pageFacts(9,73021);
  const tasks = longReview(pages);
  assert.equal(tasks.length,14);
  assert.deepEqual(tasks.flatMap(t=>t.upload??[]),pages.map((_,i)=>i));
  assert.deepEqual(tasks.flatMap(t=>t.targets),[1,6,5]);
  assert.ok(tasks.every(t=>pages.every(p=>!t.prompt.includes(p.pin))));
});

test("count distinct host totals, stop on incomplete metering, a retry, or a usage threshold", () => {
  const last = {inputTokens:1000,cachedInputTokens:800,outputTokens:50};
  const a = {last,total:last};
  const b = {last,total:{inputTokens:2000,cachedInputTokens:1600,outputTokens:100}};
  const meter = new ReviewMeter();
  assert.deepEqual(meter.record(1,[a,a,b],"completed",0),[last,last]);
  assert.equal(meter.report().credits,0.049);
  assert.equal(meter.report().stop,false);
  meter.record(2,[],"failed",1);
  assert.equal(meter.report().stop,true);
  assert.equal(meter.report().credits,null);
  for(const usage of [{...last,inputTokens:60_000},{...last,outputTokens:2000},
    {...last,inputTokens:250_000,cachedInputTokens:250_000}]) {
    const cap = new ReviewMeter();
    cap.record(1,[{last:usage,total:usage}],"completed",0);
    assert.equal(cap.report().stop,true);
  }
  assert.throws(()=>new ReviewMeter().record(1,[b],"completed",0),/unreconciled/);
});
