import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ForkReplayHints } from "../plugin/src/adapters/codex/fork-replay.ts";
import { forkInput } from "../plugin/src/adapters/codex/ws-fork.ts";
import { imageDigest } from "../plugin/src/core/images.ts";

const id = {threadId:randomUUID(),forkedFrom:randomUUID(),turnId:randomUUID()};
const clean = {auto:true,images:2,replaced:[{},{}],sentImageHashes:[]};
const now = 1000;

test("matching a multi-image row compares exact data without reopening it through lazy getters",()=>{
  let loaded=0;
  const parts=["QUJD","QUJE"].map(data=>{
    const part={type:"input_image",detail:"high",get image_url(){loaded++; throw Error("unexpected read");}};
    imageDigest(part,data,"image/png");
    return part;
  });
  const incoming=["QUJD","QUJE"].map(data=>({type:"input_image",detail:"high",image_url:"data:image/png;base64,"+data}));
  const history=[{type:"message",content:parts}];
  const match=content=>forkInput([{type:"message",content}],history);
  assert.ok(match(incoming));
  assert.ok(!match(incoming.toReversed()));
  assert.ok(!match([{...incoming[0],detail:"low"},incoming[1]]));
  assert.ok(!match([{...incoming[0],image_url:"data:image/gif;base64,QUJD"},incoming[1]]));
  assert.ok(!forkInput([{type:"additional_tools"},{type:"message",content:incoming}],history));
  assert.equal(loaded,0);
});

test("a transport hint is transient, bound to the fork and invalidated by the next HTTP request",()=>{
  const window = new ForkReplayHints();
  const first = window.begin(id);
  assert.equal(window.eligible(id,now),false);
  first(1024,clean,now);
  assert.equal(window.eligible({...id,turnId:randomUUID()},now),true);
  assert.equal(window.eligible({...id,forkedFrom:randomUUID()},now),false);
  assert.equal(window.eligible(id,now+300000),false);
  const older=window.begin(id);
  window.begin(id);
  older(1024,clean,now);
  assert.equal(window.eligible(id,now),false);
  window.begin(id)(1024,clean,now);
  assert.equal(window.begin({...id,forkedFrom:null}),undefined);
  assert.equal(window.eligible(id,now),false);
});

test("manual, partial, oversized, compacted and ambiguous histories never invite an upgrade",()=>{
  const window=new ForkReplayHints();
  for (const patch of [{parentThreadId:randomUUID()},{subagentKind:"child"},{forkedFrom:id.threadId},
    {forkedFrom:"bad"},{turnId:null},{threadId:null}]) assert.equal(window.begin({...id,...patch}),undefined);
  for (const bytes of [null,0,24*1024**2+1,260*1024**2]) {
    window.begin(id)(bytes,clean,now);
    assert.equal(window.eligible(id,now),false);
  }
  for (const patch of [{auto:false},{images:0},{images:3},{sentImageHashes:["x"]},{locked:["x"]},
    {unknown:1},{skipped:true},{historyUnavailable:true},{compacted:{}},{revisionConflict:["a"]},
    {sideChatOf:randomUUID()},{audio:{}},{handoff:{}},{archivedImages:1},{generatedOmissions:1}]) {
    window.begin(id)(1024,{...clean,...patch},now);
    assert.equal(window.eligible(id,now),false);
  }
});

test("old hints are bounded even if a client abandons pending uploads",()=>{
  const window=new ForkReplayHints();
  window.begin(id)(100,clean,now);
  for (let i=0;i<128;i++) window.begin({...id,threadId:randomUUID()});
  assert.equal(window.eligible(id,now),false);
});
