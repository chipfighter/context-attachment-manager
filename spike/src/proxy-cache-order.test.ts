import assert from "node:assert/strict";
import test from "node:test";
import { deliveredPrefixes } from "../../plugin/src/proxy-cache.ts";
import { keepCacheRead, REMEMBERED, sentPrefixOf } from "../../plugin/src/adapters/protocols/anthropic-messages/cache.ts";

const message = (role: string, text: string, marked = false) => ({role, content: [
  {type:"text", text, ...(marked ? {cache_control:{type:"ephemeral"}} : {})},
]});

test("a slow earlier delivery cannot mask the more recent Claude breakpoint", () => {
  const cache = deliveredPrefixes();
  const short = sentPrefixOf([message("user","a",true)]);
  const long = sentPrefixOf([message("user","a"),message("assistant","b",true),message("user","c",true)]);
  const earlier = cache.stage("same",short);
  const later = cache.stage("same",long);
  assert.equal(cache.get("same"),undefined);
  later();
  earlier();
  const revised = [message("user","a"),message("assistant","b"),message("user","d",true)];
  const placed = keepCacheRead(revised,cache.get("same")!,2);
  assert.deepEqual(placed.marks?.read,{message:1,block:0});
  assert.equal(cache.get("other"),undefined);
});

test("delivery order is bounded and abandoned responses never enter the read history", () => {
  const cache = deliveredPrefixes();
  const batch = Array.from({length:10},(_,i)=>sentPrefixOf([message("user","v"+i,true)]));
  const complete = batch.map(prefix=>cache.stage("task",prefix));
  for (const i of [0,8,4,1,6,5,3,2,7]) complete[i]();
  const saved = cache.get("task")!;
  assert.equal(saved.length,REMEMBERED);
  assert.deepEqual(saved.map(x=>x.hashes),batch.slice(0,-1).reverse().slice(0,REMEMBERED).map(x=>x.hashes));
});
