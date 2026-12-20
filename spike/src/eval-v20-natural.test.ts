import assert from "node:assert/strict";
import test from "node:test";
import { lateArm } from "./eval-v20-late-notes.ts";
import { naturalScenes } from "./eval-v20-natural-scenes.ts";
import { propose, quote, take } from "./eval-v20-natural.ts";
import { boundedExit } from "./eval-v20-exit-risk.ts";
import { forks } from "./eval-v20-exit-forks.ts";
import { replayExit } from "./eval-v20-text-exit.ts";

test("space and batch require a mandatory rewrite and protect the last two groups",()=>{
  const parts=[24000,45000,39000,31000];
  const q=quote(6000,2900,150000,parts);
  assert.equal(propose("space",q,parts,200000,true),undefined);
  assert.equal(propose("batch",q,parts,162000,false),undefined);
  assert.equal(propose("batch",q,parts,162000,true),82536);
  assert.equal(propose("space",q,parts,162000,true),126768);
  assert(!take("batch",q,quote(5400,2899,120000,parts.slice(1)),999999,999999));
  assert(!take("limited",q,quote(4200,2900,50000,parts.slice(-1)),999999,999999));
  assert(take("batch",q,quote(5400,2900,120000,parts.slice(1)),0,0));
});

test("additional retirement changes no reconnect points and can cost more on a prompt lookup",async()=>{
  const task=naturalScenes.find(job=>job.name==="train-board")!;
  const current=await lateArm(task,false,"confirmed");
  const batch=await lateArm(task,false,"confirmed","batch");
  assert.equal(current.firstOver,null);
  assert.equal(batch.firstOver,null);
  assert.deepEqual(batch.rows.map(r=>r.full),current.rows.map(r=>r.full));
  assert(batch.extra?.length);
  assert(batch.extra.every(v=>v.warm<=0&&v.costIfNeeded>0));
  assert(batch.release.cost<current.release.cost);
});

test("the first large text tool result can be a scheduled replay before any feature line exists",()=>{
  const {stop,write,detail}=forks("development")[0];
  for(const input of [stop,write,detail]) {
    const uninterrupted={...input,finalNote:true,fullLogs:[]};
    assert.deepEqual(replayExit(boundedExit,uninterrupted),replayExit("current",uninterrupted));
    const scene={...input,finalNote:true,fullLogs:[0]};
    const chosen=replayExit(boundedExit,scene);
    assert.equal(chosen.replays,0);
    assert.equal(chosen.frames[2].kind,"scheduled");
    assert.equal(chosen.frames[2].images,0);
    assert.equal(chosen.recalls,Number(input===detail));
    assert.equal(chosen.cost<replayExit("current",scene).cost,input===write);
  }
});
