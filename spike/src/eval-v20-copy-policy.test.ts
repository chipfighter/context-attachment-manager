import assert from "node:assert/strict";
import test from "node:test";
import { copyPlans } from "../../plugin/src/adapters/codex/copy-policy.ts";
import { policies, prepare, replay, tasks } from "./eval-v20-copy-policy.ts";

const group = (item:number, bytes:number, ...ids:string[]) => ({item,bytes,age:100-item,ids});
test("copy plans rank intact fetch groups without changing the caller's order",()=>{
  const old=group(10,90,"IMG-001");
  const pair=group(20,100,"IMG-002","IMG-003");
  const big=group(30,200,"IMG-004");
  const recent=group(40,100,"IMG-005");
  const groups=Object.freeze([old,pair,big,recent]);
  assert.deepEqual(copyPlans(groups,90).next().value,[old]);
  const again=group(60,100,"IMG-001");
  const plans=[...copyPlans([...groups,again],90)];
  assert.deepEqual(plans[0],[old]);
  assert.deepEqual(new Set(plans.at(-1)),new Set([...groups,again]));
  assert.deepEqual([...groups],[old,pair,big,recent]);
});

test("invalid or just delivered fetches stay out and retries have bounded growth",()=>{
  const bad=[group(100,40,"IMG-001"),group(5,0,"IMG-002"),group(1,3,"IMG-001","?"),group(7,1)];
  assert.deepEqual([...copyPlans(bad,1)],[]);
  const many=Array.from({length:4096},(_,i)=>({...group(i,30,"IMG-001"),age:5000-i}));
  assert.deepEqual([...copyPlans(many,0)],[]);
  const plans=[...copyPlans(many,1)];
  assert.equal(plans.length,13);
  assert.equal(new Set(plans.at(-1)).size,many.length);
});

test("tight replays recover when keeping fetched copies prevents progress",()=>{
  for (const task of tasks) {
    const trace=prepare(task);
    assert(replay(trace,"native",520,true).rejected);
    const keep=replay(trace,"keep",520,true);
    const ranked=replay(trace,"pressure",520,true);
    assert(!ranked.rejected && ranked.peak<=task.limitKiB*1024);
    if (["museum","warehouse","planetarium"].includes(task.name)) {
      assert(keep.rejected && ranked.folds.length);
      const oldest=replay(trace,"oldest",520,true);
      assert.equal(ranked.accepted,oldest.accepted);
      assert.equal(ranked.recalls,oldest.recalls);
      // Capacity ranking has no price target. Identical decisions must still bill identically.
      if (ranked.folds.join()===oldest.folds.join()) assert.equal(ranked.stop,oldest.stop);
    } else {
      assert.deepEqual(ranked,{...keep,policy:"pressure"});
    }
    const full=replay(trace,"keep");
    assert.deepEqual(replay(trace,"pressure"),{...full,policy:"pressure"});
    if (!Object.keys(task.reviews).length) for (const policy of policies.slice(1))
      assert.deepEqual(replay(trace,policy),{...full,policy});
  }
});

test("early retirement can save on writing while adding calls or costing more at tool exit",()=>{
  const trace=prepare(tasks[5]);
  const keep=replay(trace,"keep");
  const prefix=replay(trace,"prefix");
  assert.equal(prefix.recalls!-keep.recalls!,4);
  assert(prefix.stop!>keep.stop! && prefix.write!<keep.write!);
  const planet=prepare(tasks[4]);
  const risk=replay(planet,"risk");
  assert(risk.write!>replay(planet,"keep").write!);
  assert.deepEqual(risk.folds,replay(planet,"risk",1500,false,true).folds);
  const again={...planet,task:{...planet.task,reviews:{...planet.task.reviews,76:19}}};
  const pressure=replay(again,"pressure",520,true);
  assert.deepEqual(pressure.folds,replay(planet,"pressure",520,true).folds);
  const oldest=replay(again,"oldest",520,true);
  assert(pressure.write && oldest.write);
  assert.equal(pressure.accepted-oldest.accepted,pressure.recalls!-oldest.recalls!);
  if (pressure.folds.join()===oldest.folds.join()) assert.equal(pressure.write,oldest.write);
});
