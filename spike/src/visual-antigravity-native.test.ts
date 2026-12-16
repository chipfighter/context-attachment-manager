import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { agNative, agWire, readAgBatch } from "../../plugin/src/adapters/antigravity/handoff-native.ts";
import { agTurn } from "../../plugin/src/adapters/antigravity/handoff-profile.ts";
import { nativeReadBudget } from "../../plugin/src/handoff-native.ts";
import { decisions, matchesTopic } from "../../plugin/src/core/handoff/match.ts";
import { images, question, workspace } from "./visual-fixtures.ts";
import { agChoice, agFixture } from "./visual-antigravity-fixtures.ts";

test("App order comes from the user's named designs, including when read_file runs in reverse", t=>{
  const w=workspace(t), a=agFixture(w);
  a.askFiles(agChoice);
  assert.equal(agWire(a.contents,a.project),null);
  a.open(2);
  assert.equal(agWire(a.contents,a.project),null);
  a.open(0);a.open(1);
  const input=agWire(a.contents,a.project)!;
  assert.equal(input.initial,true);
  assert.equal(input.prompt,agChoice);
  const read=()=>agNative(a.session,a.home,nativeReadBudget());
  const view=read()!, v=view.turns[0];
  assert.equal(v.id,agTurn(a.contents[0].parts[0].text));
  assert.equal(view.step,6);
  assert.equal(v.complete,false);
  assert.deepEqual(input.uploads,v.uploads.map(u=>u.digest));
  assert.deepEqual(readAgBatch([v.uploads[2],v.uploads[0]]),[images[2],images[0]]);
  assert.ok(v.uploads.every(u=>u.note && matchesTopic("Continue the Aurora review page design. Read the four digits on the approved version.",u.note)));
  assert.equal(decisions(v.prompt,v.uploads.map((u,i)=>({...u,ordinal:i+1,note:u.note!})))[0].id,v.uploads[2].id);
  a.finish(); assert.equal(read()!.turns[0].complete,true);
  const m=join(a.logs,"media","step_2_media_0.png");
  writeFileSync(m,Buffer.from(images[1],"base64"));
  assert.equal(readAgBatch([v.uploads[2]]),null);
  assert.notDeepEqual(read()?.turns[0].uploads.map(u=>u.digest),input.uploads);
});

test("Native user media can be scoped only to a named screen, with no arbitrary path reads", t=>{
  const w=workspace(t), a=agFixture(w);
  a.ask("这是极光审核页的三个设计稿。第二张最合适，就用这版。",images);
  const input=agWire(a.contents,a.project)!;
  assert.equal(input.initial,true);
  const v=agNative(a.session,a.home,nativeReadBudget())!.turns[0];
  assert.deepEqual(input.uploads,v.uploads.map(u=>u.digest));
  assert.ok(v.uploads[0].note && matchesTopic(question,v.uploads[0].note));
  assert.deepEqual(readAgBatch(v.uploads),images);
  const raw=readFileSync(a.file,"utf8");
  const row=JSON.parse(raw);
  row.media[0].uri=row.media[1].uri;
  writeFileSync(a.file,JSON.stringify(row)+"\n");
  assert.equal(agNative(a.session,a.home,nativeReadBudget()),null);
  writeFileSync(a.file,raw);
  assert.equal(agNative(a.session,a.home,nativeReadBudget(32)),null);
});

test("An incidental tool image, unmatched path, duplicate, foreign user or malformed history is never a source", t=>{
  const w=workspace(t);
  for (const kind of ["unasked","other","outside","duplicate","role","truncated","wrong call"]) {
    const a=agFixture(w);
    const paths=kind==="unasked"?[]:kind==="outside"?[join(w.root,"other.png")]:kind==="duplicate"?[a.paths[0],a.paths[0]]:[a.paths[0]];
    if(kind==="outside") a.ask([agChoice,...paths].join("\n"));
    else a.askFiles(agChoice,paths);
    if(kind==="wrong call") a.call("test_tool",{Path:a.paths[0]},"Showing binary file of type image/png",images[0]);
    else if(kind==="outside") a.call("read_file",{Path:paths[0]},"Showing binary file of type image/png",images[0]);
    else a.open(kind==="other"?1:0);
    if(kind==="role"||kind==="truncated") {
      const raw=readFileSync(a.file,"utf8");
      writeFileSync(a.file,kind==="role"?raw.replace("USER_EXPLICIT","USER_IMPLICIT"):raw.slice(0,-12));
    }
    const view=agNative(a.session,a.home,nativeReadBudget());
    assert.ok(!view?.turns[0]?.uploads.some(u=>u.supported),kind);
  }
});
