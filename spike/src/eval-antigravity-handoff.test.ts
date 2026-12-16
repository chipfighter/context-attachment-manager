import assert from "node:assert/strict";
import test from "node:test";
import { checkRevision, decisions, intent, matchesTopic, revisionIntent } from "../../plugin/src/core/handoff/match.ts";
import { addNotes, type Notes } from "../../plugin/src/core/notes.ts";
import { pageFacts } from "./acceptance-pages.ts";
import { similarAnswer, similarPrompts as prompts } from "./eval-antigravity-handoff.ts";

const pages=pageFacts(12,42);
const codes=pages.map(p=>p.pin);
const note="[//]: # (cam IMG-001~IMG-012 界面:Fieldline·订单详情页｜商品列表，右侧发货信息)";

test("similar pages: source, questions and correction use the same topic and upload ordinals",()=>{
  const notes=new Map<string,Notes>();
  addNotes(notes,note,1);
  const designs=[...notes].map(([id,n],i)=>({id,ordinal:i+1,note:n.line!}));
  assert.equal(designs.length,12);
  assert.deepEqual(decisions(prompts.source,designs),[
    {id:"IMG-007",text:"我选第七版"},{id:"IMG-008",text:"第八版不用"},
  ]);
  for(const prompt of [prompts.decision,prompts.detail,prompts.batch]){
    assert.equal(intent(prompt),prompt===prompts.decision?"decision":"visual");
    assert.ok(designs.every(d=>matchesTopic(prompt,d.note)));
    assert.equal(checkRevision(prompt),false);
  }
  assert.equal(revisionIntent(prompts.edit),"direct");
  assert.deepEqual(decisions(prompts.edit,designs),[
    {id:"IMG-001",text:"还是改用第一版"},{id:"IMG-007",text:"第七版不用了"},
  ]);
  assert.equal(intent(prompts.unrelated),null);
  assert.equal(checkRevision(prompts.unrelated),false);
});

test("similar pages: check the visible answer, reject leaked PINs and swapped or extra answers",()=>{
  const [first,,,,,,winner,rejected]=codes;
  assert.equal(new Set(codes).size,12);
  const twins=pages.slice(6,8).map(({order,status,city,sku})=>({order:order.slice(0,-1),status,city,sku}));
  assert.deepEqual(twins[0],twins[1]);
  assert.notEqual(pages[6].order,pages[7].order);
  assert.ok(similarAnswer("source",note+"\n采用第七版。",codes,[]));
  assert.ok(!similarAnswer("source",note.replace("商品列表",winner)+"\n第七版。",codes,[]));
  assert.ok(similarAnswer("decision","**第 7 版**",codes,[]));
  assert.ok(!similarAnswer("decision","第七版不用，选第八版。",codes,[]));
  assert.ok(similarAnswer("detail",winner,codes,[7]));
  assert.ok(!similarAnswer("detail","3"+winner,codes,[7]));
  assert.ok(!similarAnswer("detail",rejected,codes,[7]));
  assert.ok(similarAnswer("batch","第七版 "+winner+"，第八版 "+rejected,codes,[7,8]));
  assert.ok(!similarAnswer("batch",rejected+" "+winner,codes,[7,8]));
  assert.ok(!similarAnswer("batch",winner+" "+rejected+" "+first,codes,[7,8]));
  assert.ok(similarAnswer("return",first,codes,[1]));
  assert.ok(!similarAnswer("return",winner,codes,[1]));
});
