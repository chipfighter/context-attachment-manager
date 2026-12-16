import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { agFetchName, applyAgHandoff } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";
import { handoffStore, setHandoff } from "../../plugin/src/core/handoff/store.ts";
import { Handoff } from "../../plugin/src/handoff.ts";
import { callPlatformTool } from "../../plugin/src/mcp-core.ts";
import { agChoice, agFixture, googleHeaders, googleRoute, profile } from "./visual-antigravity-fixtures.ts";
import { choose, images, inspect, notes, question, workspace } from "./visual-fixtures.ts";

type App=ReturnType<typeof agFixture>;
const bootstrap=(h:Handoff,project?:string)=>h.google.bootstrap({...googleRoute,url:"/v1internal:loadCodeAssist"},googleHeaders)!(200,profile(project));
const request=(h:Handoff,a:App,json=a.json)=> h.prepare(h.google.peer(googleRoute,googleHeaders,json)!,json);
const refs=(brief:string)=>brief.match(/REF-[0-9a-f]{24}/g)!;
function receive(a:App,root:string,ids:string[]) {
  const meta={"antigravity.google/conversation_id":a.session,"antigravity.google/root_conversation_id":a.session};
  const marker=callPlatformTool("antigravity","cam_view_image",{ids},root,meta).content[0].text;
  a.call(agFetchName,{ids,toolSummary:"Check review"},marker);
  return marker;
}

test("Codex → App before the first App launch, then a verified edit returns to a fresh Codex task without Claude",async t=>{
  const w=workspace(t),a=agFixture(w),c=w.client("codex");
  unlinkSync(join(w.homes.claude,".credentials.json"));
  const h=new Handoff(w.root,{...w.homes,antigravity:a.home});
  c.ask(choose,images);
  assert.equal(await h.prepare(c.peer,c.json),null);
  c.finish(notes);
  assert.equal(handoffStore(w.root,w.project)!.read(),null);
  assert.equal(handoffStore(w.root,w.project,"antigravity")!.read()?.batches.length,1);
  bootstrap(h);
  a.ask(question);
  const decision=await request(h,a);
  assert.ok(decision && decision.brief.includes("第二张最合适") && !decision.brief.includes("REF-"));
  decision.delivered!(); a.finish("第二版");
  a.ask(inspect);
  const offer=await request(h,a);
  assert.ok(offer && offer.valid?.());
  assert.match(offer.brief,/工作目录|workspace/);
  const ids=refs(offer.brief);
  assert.equal(ids.length,3);
  const marker=receive(a,w.root,[ids[2],ids[0]]);
  const replay=await request(h,a);
  assert.ok(replay);
  const out=applyAgHandoff(a.contents,replay)!;
  assert.equal(out.images,2);
  assert.deepEqual(out.list.at(-1)!.parts[0].functionResponse.parts.map((p:any)=>p.inlineData.data),[images[2],images[0]]);
  assert.equal(replay.take(marker,"wrong-id",[ids[2],ids[0]]),null);
  replay.delivered!();
  a.finish();
  a.ask("还是改用第一版，第二版不用了。");
  assert.equal(await request(h,a),null);
  a.finish();
  const back=w.client("codex");
  back.ask(question);
  const changed=await h.prepare(back.peer,back.json);
  assert.ok(changed && changed.brief.includes("改用第一版"));
  assert.ok(changed.valid?.());
  bootstrap(h,"another-project");
  assert.equal(changed.valid?.(),false);
});

test("App → Codex requires an observed and complete native set. Paths, file numbers and tool text stay local", async t=>{
  const w=workspace(t),a=agFixture(w),c=w.client("codex");
  const homes={...w.homes,antigravity:a.home};
  const h=new Handoff(w.root,homes);
  bootstrap(h);
  a.ask([agChoice,...a.paths].join("\n"));
  for (const index of [2,0,1]) {
    assert.equal(await request(h,a),null);
    assert.equal(handoffStore(w.root,w.project,"antigravity")!.read(),null);
    a.open(index);
  }
  assert.equal(await request(h,a),null);
  c.ask(question);
  assert.equal(await h.prepare(c.peer,c.json),null);
  a.finish();
  const restarted=new Handoff(w.root,homes);
  const noAuth=w.client("codex");noAuth.ask(question);
  assert.equal(await restarted.prepare(noAuth.peer,noAuth.json),null);
  bootstrap(restarted);
  const target=w.client("codex");
  target.ask("Continue the Aurora review page design. Read the four digits on the approved version.");
  const offer=await restarted.prepare(target.peer,target.json);
  assert.ok(offer && offer.brief.includes("Use the third version"));
  assert.equal(refs(offer.brief).length,3);
  assert.doesNotMatch(offer.brief,/png|read_file|draft1|[\\/]/i);
  assert.ok(offer.valid?.());
  writeFileSync(join(a.logs,"media","step_2_media_0.png"),Buffer.from(images[0],"base64"));
  assert.equal(offer.valid?.(),false);
});

test("No transfer to an unrelated session, stale step, different profile, disabled directory or spoofed receipt",async t=>{
  for(const kind of ["project","step","native-prompt","profile","receipt","off","unrelated","account","other-install"]) {
    const w=workspace(t), c=w.client("codex"), a=agFixture(w,kind==="project"?w.homes.codex:w.project);
    const h=new Handoff(w.root,{...w.homes,antigravity:a.home});bootstrap(h);
    c.ask(choose,images); await h.prepare(c.peer,c.json); c.finish(notes);
    a.ask(kind==="unrelated"?"Check the backend unit tests":inspect);
    const json=a.json;
    if (kind==="profile") writeFileSync(join(a.home,"antigravity/installation_id"),randomUUID());
    if (kind==="other-install") writeFileSync(join(a.home,"config/mcp_config.json"),"{}");
    if (kind==="step") {json.request.labels.last_step_index="3";json.requestId=json.requestId.slice(0,-1)+"4";}
    if (kind==="native-prompt") writeFileSync(a.file,readFileSync(a.file,"utf8").replace(inspect,question));
    if (kind==="off") setHandoff(w.root,false,w.project);
    const offer=await request(h,a,json);
    if(kind==="receipt" || kind==="account") {
      assert.ok(offer && offer.valid?.());
      const ids=[refs(offer.brief)[0]];
      const marker=receive(a,w.root,ids);
      if(kind==="account") {bootstrap(h,"foreign-profile");assert.equal(offer.valid?.(),false);continue;}
      const fake=callPlatformTool("antigravity","cam_view_image",{ids},w.root,{
        "antigravity.google/conversation_id":a.session,"antigravity.google/root_conversation_id":a.session}).content[0].text;
      const after=await request(h,a);
      assert.ok(after);
      const contents=JSON.parse(JSON.stringify(a.contents).replace(marker,fake));
      assert.equal(applyAgHandoff(contents,after)?.images,0);
      setHandoff(w.root,false);
      assert.equal(applyAgHandoff(a.contents,after)?.images,0);
    } else assert.equal(offer,null,kind);
  }
});

test("Two providers with matching drafts cannot decide one another's history for a new Codex session",async t=>{
  const w=workspace(t),a=agFixture(w),claude=w.client("claude");
  const h=new Handoff(w.root,{...w.homes,antigravity:a.home});bootstrap(h);
  claude.ask(choose,images);h.event({event:"prompt",session:claude.session,promptId:claude.turn});
  await h.prepare(claude.peer,claude.json);claude.finish(notes);
  a.ask("这是极光审核页的三个设计稿。第三张最合适，就用这版。",images);
  await request(h,a); a.finish();
  assert.equal(handoffStore(w.root,w.project,"antigravity")!.read()?.batches.length,1);
  assert.equal(handoffStore(w.root,w.project)!.read()?.batches.length,1);
  const c=w.client("codex");c.ask(question);
  assert.equal(await h.prepare(c.peer,c.json),null);
});

test("Two ambiguous drafts in one client do not let a third draft win automatically", async t=>{
  for(const [claudes,apps] of [[2,1],[1,2]]) {
    const w=workspace(t), app=agFixture(w);
    const h=new Handoff(w.root,{...w.homes,antigravity:app.home});bootstrap(h);
    for(let i=0;i<claudes;i++){
      const c=w.client("claude");c.ask(choose,images);
      h.event({event:"prompt",session:c.session,promptId:c.turn});
      await h.prepare(c.peer,c.json);c.finish(notes);
    }
    for(let i=0;i<apps;i++){
      const a=i?agFixture(w):app;
      a.ask("这是极光审核页的三个设计稿。第三张最合适，就用这版。",images);
      await request(h,a);a.finish();
    }
    const c=w.client("codex");c.ask(question);
    assert.equal(!!await h.prepare(c.peer,c.json),false);
  }
});

test("Restarting without an App identity cannot detach an existing project from its verified user", async t=>{
  const w=workspace(t),a=agFixture(w),homes={...w.homes,antigravity:a.home};
  const h=new Handoff(w.root,homes);bootstrap(h);
  a.ask("这是极光审核页的三个设计稿。第三张最合适，就用这版。",images);
  await request(h,a);a.finish();
  const ledger=handoffStore(w.root,w.project,"antigravity")!;
  const prior=ledger.read();
  assert.ok(prior?.actors.antigravity);
  const restarted=new Handoff(w.root,homes);
  const c=w.client("codex");c.ask(choose,images);await restarted.prepare(c.peer,c.json);c.finish(notes);
  assert.equal(ledger.read()?.actors.antigravity,prior.actors.antigravity);
  assert.equal(ledger.read()?.batches[0].origin.proof,prior.batches[0].origin.proof);
  bootstrap(restarted,"another-profile");
  const b=agFixture(w);b.ask(inspect);
  assert.equal(await request(restarted,b,{...b.json,project:"another-profile"}),null);
});

test("A choice in Codex cannot revise different designs from two other clients", async t=>{
  const w=workspace(t), a=agFixture(w), b=w.client("claude"), c=w.client("codex");
  const h=new Handoff(w.root,{...w.homes,antigravity:a.home});bootstrap(h);
  b.ask(choose,images);h.event({event:"prompt",session:b.session,promptId:b.turn});
  await h.prepare(b.peer,b.json);b.finish(notes);
  a.ask("这是极光登录页的三个设计稿。第三张最合适，就用这版。",images);await request(h,a);a.finish();
  for(const text of [question,"沿用上次登录页那版，核对右下角的四位码。"]){
    c.ask(text);const offer=await h.prepare(c.peer,c.json);assert.ok(offer);offer.delivered?.();c.finish();
  }
  c.ask("还是改用第一版，第二版不用了。");
  await h.prepare(c.peer,c.json);c.finish();
  const changes=(pair:"claude"|"antigravity")=>handoffStore(w.root,w.project,pair)!.read()!.batches[0].changes.length;
  assert.equal(changes("claude"),0);
  assert.equal(changes("antigravity"),1);
});
