import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteClaudeBody } from "../../plugin/src/adapters/claude/engine.ts";
import { keepCacheRead, sentPrefixOf, type SentPrefix } from "../../plugin/src/adapters/protocols/anthropic-messages/cache.ts";
import { newThinkingRecord, type ThinkingRecord } from "../../plugin/src/adapters/protocols/anthropic-messages/thinking.ts";
import type { Feedback } from "../../plugin/src/core/cache-feedback.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { image, pngA, text, transcript } from "./claude-fixtures.ts";

type Json = Record<string,any>;
const session = "21111111-2222-4333-8444-555555555556";
const mark = { type:"ephemeral", ttl:"5m" };
const marked = (value: string) => text(value,{ cache_control:mark });
const user = (...content:Json[]) => ({ role:"user", content });
const assistant = (...content:Json[]) => ({ role:"assistant", content });
const prefix = (messages:Json[]) => sentPrefixOf(messages).marks.map(m => [m.message,m.block]);

test("only a new historical read can give way to a competing host write", () => {
  const prior = sentPrefixOf([user(marked("old")), assistant(text("earlier"))]);
  const messages = [user(text("old")), assistant(text("changed")), user(marked("end"))];
  const volatile = { message:2, block:0 };
  const run = (outside:number,cold:boolean,list=messages) => keepCacheRead(list,[prior],outside,volatile,cold);
  assert.deepEqual(prefix(run(2,false).messages),[[0,0],[1,0]]);
  const write = run(2,true);
  assert.deepEqual(prefix(write.messages),[[1,0],[2,0]]);
  assert.equal(write.marks?.read,null);
  assert.equal(write.messages[2].content[0].cache_control,mark);
  assert.deepEqual(run(1,true),run(1,false));
  const hostRead = [user(marked("old")), ...messages.slice(1)];
  assert.deepEqual(run(2,true,hostRead),run(2,false,hostRead));
  const shared = {message:1,block:0};
  assert.deepEqual(keepCacheRead(messages,[prior],3,shared,true),keepCacheRead(messages,[prior],3,shared));
  assert.deepEqual(prefix(messages),[[2,0]]);
});

function fixture(t:TestContext) {
  const temp = mkdtempDisposableSync(join(tmpdir(),"cam-claude-cache-"));
  t.after(() => temp.remove());
  const home = temp.path, project = join(home,"projects","P"), dir = join(home,"selection");
  mkdirSync(project,{recursive:true});
  const tr = transcript();
  tr.prompt([image(pngA),text("inspect")]);
  writeFileSync(join(project,session+".jsonl"),tr.records.map(r=>JSON.stringify(r)).join("\n")+"\n");
  function select(auto:boolean) {
    writeSelection({threadId:session,auto,autoSince:"2026-10-10T00:00:00Z",unchecked:{}},dir);
  }
  select(true);
  let previous:SentPrefix[] = [];
  function request(messages:Json[],extra:Json={},defer=false,thinking:ThinkingRecord|null=null) {
    const body = Buffer.from(JSON.stringify({model:"claude-offline",system:[marked("a"),marked("b")],
      tools:[{name:"Read"}],metadata:{user_id:"offline"},messages,...extra}));
    let commit:Feedback|undefined;
    const result = rewriteClaudeBody(body,undefined,session,dir,home,{},thinking,previous,"en",undefined,undefined,
      defer,null,cb=>{assert(!commit,"a fallback must not stage another sample");commit=cb;});
    return {result, staged:()=>!!commit, accept(read:number,write?:number) {
      assert(commit && result.prefix);
      commit({inputTokens:5000+messages.length*100,cachedTokens:read,cacheWriteTokens:write});
      previous = [result.prefix];
    }};
  }
  // Consecutive writes. Each request explicitly targets the preceding
  // terminal block and marks its own end, within the two available slots.
  const intro = "test ".repeat(3500);
  const one = [user(marked(intro))];
  const two = [...one,assistant(text("ok")),user(marked("second"))];
  const three = [user(text(intro)),...two.slice(1),assistant(text("next")),user(marked("third"))];
  const changed = [user(text(intro)),two[1],user(text("second")),three[3],user(text("changed")),
    assistant({type:"thinking",thinking:"",signature:"test-signature"},text("ready")),
    user(image(pngA),text("inspect")),{role:"system",content:[marked("end")]}];
  function probe(extra:Json={}) {
    const trial = changed.slice();
    if (previous[0].hashes.length===3) trial[2]=user(text("revised second"));
    const r = request(trial,extra,true);
    assert(!r.staged());
    const built = r.result.attempts[0].materialize(true);
    r.result.attempts.at(-1)!.materialize(true);
    const messages = JSON.parse(built.raw!.toString()).messages;
    return {messages,write:!!messages.at(-1).content.at(-1).cache_control,staged:r.staged()};
  }
  return {one,two,three,changed,select,request,probe};
}

test("strict signing neither learns nor applies existing cold advice, including deferred attempts", t => {
  const f = fixture(t);
  for (const messages of [f.one, f.two, f.three]) f.request(messages).accept(0, 5000);
  assert(f.probe().write, "control must prefer the terminal write");
  const strict = { ...newThinkingRecord(), strict: true };
  assert(!f.request(f.one, {}, false, strict).staged(), "unchanged requests also skip calibration");
  for (const late of [false, true]) {
    const record = { ...strict, strict: !late };
    const r = f.request(f.changed, {}, true, record);
    record.strict = true;
    const attempts = r.result.attempts.map(attempt => attempt.materialize(true));
    const sent = JSON.parse(attempts[0].body.toString()).messages;
    assert(!sent.at(-1).content.at(-1).cache_control, "strict placement keeps the historical read");
    assert.deepEqual(sent, f.probe({model: "other"}).messages);
    assert.deepEqual(JSON.parse(attempts.at(-1)!.body.toString()).messages, f.changed);
    assert(!r.staged(), "neither initial nor fallback attempts may submit samples");
  }
  const unknown = f.request(f.changed, {}, true, { ...strict, edited: true });
  const first = unknown.result.attempts[0].materialize(true);
  assert.deepEqual(first.report.thinking, { kept: 0, left: 1 });
  assert(!first.body.includes("test-signature") && first.body.includes(pngA));
  assert.deepEqual(JSON.parse(unknown.result.attempts.at(-1)!.body.toString()).messages, f.changed);
  assert(!unknown.staged());
});

test("a concurrent signature rejection stops a pending cache sample from training", t => {
  const f = fixture(t);
  f.request(f.one).accept(0, 5000);
  f.request(f.two).accept(0, 5000);
  const record = newThinkingRecord();
  const pending = f.request(f.three, {}, false, record);
  record.strict = true;
  pending.accept(0, 5000);
  assert(!f.probe().write);
});

test("two confirmed Claude misses preserve the last write without touching images, TTLs or thinking",t=>{
  const f = fixture(t);
  f.request(f.one).accept(0,5000);
  f.request(f.two).accept(0,5000);
  assert(!f.probe().write);
  f.request(f.three).accept(0,5000);
  const cold = f.probe();
  assert(cold.staged && cold.write);
  const other = f.probe({model:"other"});
  assert(!other.write);
  const plain = (messages:Json[])=>JSON.stringify(messages,(k,v)=>k==="cache_control"?undefined:v);
  assert.equal(plain(cold.messages),plain(other.messages));
  assert(plain(cold.messages).includes(pngA) && plain(cold.messages).includes("test-signature"));
  assert.deepEqual(cold.messages.at(-1).content.at(-1).cache_control,mark);
  assert(!f.probe({metadata:{user_id:"unrelated"}}).write);
  assert(!f.probe({system:[marked("other"),marked("b")]}).write);
  assert(!f.probe({tools:[{name:"different"}]}).write);
  assert(!f.probe({tools:[]}).staged);
  assert(!f.probe({cache_control:mark}).staged);
  f.select(false);
  assert(!f.probe().staged);
});

for (const reason of ["missing write","zero write","impossible write","changed text","different TTL","missing read mark","hit"]) {
  test("Claude leaves normal cache placement intact after " + reason,t=>{
    const f = fixture(t);
    f.request(f.one).accept(0,5000);
    const middle = structuredClone(f.two);
    if (reason==="changed text") middle[0]=user(marked("TEST ".repeat(3500)));
    if (reason==="different TTL") middle[0].content[0].cache_control={type:"ephemeral",ttl:"1h"};
    if (reason==="missing read mark") delete middle[0].content[0].cache_control;
    const writes:Record<string,number|undefined> = {"missing write":undefined,"zero write":0,"impossible write":9000};
    f.request(middle).accept(0,reason in writes ? writes[reason] : 5000);
    f.request(f.three).accept(reason==="hit"?5000:0,reason==="hit"?100:5000);
    assert(!f.probe().write);
  });
}
