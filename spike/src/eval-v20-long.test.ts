import assert from "node:assert/strict";
import test from "node:test";
import { pageFacts } from "./acceptance-pages.ts";
import { longReview, ReviewMeter } from "./eval-v20-long.ts";

// Archived v0.20 paired synthetic review ledger (preserved here as a unit-test fixture for ReviewMeter).
const archivedReviewFixture = {
  seed: 73021,
  camUnmetered: [{ turn: 7, status: 429, usage: null }],
  turns: [
    { turn: 1, task: "batch1", targets: [], direct: { ok: true, ms: 2515, usage: [[9147, 3328, 5]] }, cam: { ok: true, ms: 4256, usage: [[9707, 3328, 88]], fetches: [], delivered: [1, 2, 3] } },
    { turn: 2, task: "assign", targets: [], direct: { ok: true, ms: 1721, usage: [[9192, 9144, 6]] }, cam: { ok: true, ms: 2348, usage: [[7766, 5632, 6]], fetches: [], delivered: [] } },
    { turn: 3, task: "batch2", targets: [], direct: { ok: true, ms: 1889, usage: [[11294, 9189, 5]] }, cam: { ok: true, ms: 3446, usage: [[9985, 7763, 88]], fetches: [], delivered: [4, 5, 6] } },
    { turn: 4, task: "revise", targets: [], direct: { ok: true, ms: 1546, usage: [[11326, 11291, 5]] }, cam: { ok: true, ms: 1269, usage: [[8032, 7763, 5]], fetches: [], delivered: [] } },
    { turn: 5, task: "batch3", targets: [], direct: { ok: true, ms: 1855, usage: [[13431, 11323, 5]] }, cam: { ok: true, ms: 3569, usage: [[10257, 8029, 87]], fetches: [], delivered: [7, 8, 9] } },
    { turn: 6, task: "move", targets: [], direct: { ok: true, ms: 1563, usage: [[13464, 13428, 5]] }, cam: { ok: true, ms: 1428, usage: [[8300, 8029, 5]], fetches: [], delivered: [] } },
    { turn: 7, task: "hypothesis", targets: [], direct: { ok: true, ms: 1717, usage: [[13503, 13461, 5]] }, cam: { ok: true, ms: 16726, usage: [[8339, 8297, 5]], fetches: [], delivered: [] } },
    { turn: 8, task: "hold", targets: [], direct: { ok: true, ms: 1693, usage: [[13531, 13500, 5]] }, cam: { ok: true, ms: 1287, usage: [[8367, 8336, 5]], fetches: [], delivered: [] } },
    { turn: 9, task: "resume", targets: [], direct: { ok: true, ms: 1561, usage: [[13569, 13528, 5]] }, cam: { ok: true, ms: 1902, usage: [[8405, 8364, 5]], fetches: [], delivered: [] } },
    { turn: 10, task: "order", targets: [], direct: { ok: true, ms: 1631, usage: [[13610, 13566, 5]] }, cam: { ok: true, ms: 2196, usage: [[8446, 8402, 5]], fetches: [], delivered: [] } },
    { turn: 11, task: "missing", targets: [], direct: { ok: true, ms: 2367, usage: [[13643, 13607, 5]] }, cam: { ok: true, ms: 2103, usage: [[8479, 8443, 5]], fetches: [], delivered: [] } },
    { turn: 12, task: "one", targets: [2], direct: { ok: true, ms: 1259, usage: [[13679, 13640, 6]] }, cam: { ok: true, ms: 8231, usage: [[8515, 8476, 25], [8731, 8512, 53], [9476, 8728, 6]], fetches: [[2]], delivered: [2] } },
    { turn: 13, task: "pair", targets: [7, 6], direct: { ok: true, ms: 1485, usage: [[13723, 13676, 9]] }, cam: { ok: true, ms: 6048, usage: [[8917, 8728, 57], [10326, 8914, 9]], fetches: [[7, 6]], delivered: [7, 6] } },
    { turn: 14, task: "finish", targets: [], direct: { ok: true, ms: 1602, usage: [[13765, 13720, 6]] }, cam: { ok: true, ms: 1794, usage: [[9169, 8914, 6]], fetches: [], delivered: [] } },
  ],
} as const;

test("published paired review reconciles with the host totals and keeps the unmetered attempt separate", () => {
  const data = archivedReviewFixture;
  const tasks = longReview(pageFacts(9,data.seed));
  assert.equal(data.turns.length,tasks.length);
  assert.deepEqual(data.camUnmetered,[{turn:7,status:429,usage:null}]);
  for (const arm of ["direct", "cam"] as const) {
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
