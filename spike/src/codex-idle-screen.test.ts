// A long log can justify keeping a screenshot only while that part of
// the previous request remains reusable. All histories are disposable.
import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { capacityFixture } from "./eval-v20-capacity.ts";
import {writeSelection} from "../../plugin/src/core/selection.ts";
import { line, THREAD, turn } from "./testfixtures.ts";

type Item = Record<string, any>;
const head = { model: "offline", instructions: "Check the grid.", store: false };
const bytes = (v: Item) => Buffer.from(JSON.stringify(v));
const inspect = (call_id: string) => ({ type: "function_call", name: "inspect_layout", call_id, arguments: "{}" });
const output = (call_id: string, output: string) => ({ type: "function_call_output", call_id, output });
const log = "grid row: OK\n".repeat(1500);
const answer = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] };
const minute = 60_000;

function fixture(t: TestContext) {
  const root = mkdtempDisposableSync(join(tmpdir(), "cam-idle-screen-"));
  t.after(() => root.remove());
  const { ctx, input, append } = capacityFixture(root.path, 36);
  const file = join(ctx.sessionsDir, globSync("**/*.jsonl", { cwd: ctx.sessionsDir })[0]);
  let id = ctx.turnId;
  const write = (data: string) => appendFileSync(file, data);
  function add(...items: Item[]) {
    input.push(...items);
    write(items.map(v => line("response_item", v)).join(""));
  }
  function follow(text = "Continue.", environment = false) {
    id += "x";
    write(turn(id) + line("turn_context", { turn_id: id, disabled_plugin_ids: [] }));
    const message = (text: string, kind: string) => ({ type: "message", role: "user",
      content: [{ type: "input_text", text }],
      internal_chat_message_metadata_passthrough: { turn_id: id, content_item_kinds: [kind] } });
    if (environment) add(message("<environment_context>Fixture</environment_context>", "context.environment"));
    add(message(text, "user.text"));
  }
  function http(extra: Item = {}, source = input, usage?:{inputTokens:number;cachedTokens:number}) {
    const commits: (() => void)[] = [];
    const stage = (f: () => void) => { commits.push(f); };
    const result = rewriteBody(bytes({ ...head, client_metadata: { thread_id: THREAD, turn_id: id },
      input: source, ...extra }), undefined, THREAD, ctx.sessionsDir, ctx.dir, id, null, undefined, {
      replayBudget: { dir: ctx.dir, limit: 2 * 1024 ** 2, stage, stageScreens: stage,
        stageFeedback:usage ? commit=>stage(()=>commit(usage)) : undefined },
    });
    const sent: Item[] = JSON.parse(result.body.toString()).input;
    const shot = sent.find(v => v.call_id === "s1" && Array.isArray(v.output));
    assert(shot);
    const images = shot.output.filter((p: Item) => p.type === "input_image");
    if (!images.length) assert(shot.output.some((p: Item) => p.text?.includes("IMG-001")));
    return { images, kept: result.report.keptScreens, accept: () => commits.forEach(f => f()) };
  }
  function initial() {
    add(inspect("before"), output("before", "grid ready"));
    append();
    add(inspect("after"), output("after", log));
    const first = http();
    assert.equal(first.images.length, 1);
    first.accept();
    add(answer);
    return first.images;
  }
  return { ctx, input, append, add, follow, initial, http, get id() { return id; },
    abort: () => write(line("event_msg", { type: "turn_aborted", turn_id: id })) };
}

test("a forced tool choice prevents a speculative release even after sustained hits", t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  for(const tool_choice of ["auto","none"]) {
    const f=fixture(t);
    f.append();
    f.add(inspect("work"),output("work",log));
    for(const [i,pause] of [0,125000,20000,10000].entries()) {
      t.mock.timers.tick(pause);
      if(i){f.add(answer);f.follow();}
      const inputTokens=60000+i*100;
      const r=f.http({tool_choice},f.input,{inputTokens,cachedTokens:i?inputTokens-100:0});
      assert.equal(r.images.length,tool_choice==="auto"&&i===3?0:1);
      r.accept();
    }
  }
});

test("HTTP keeps a confirmed screen when only transport metadata changes", t => {
  const f = fixture(t);
  const original = f.initial();
  f.follow();
  const replay = f.http({ client_metadata: { thread_id: THREAD, turn_id: f.id,
    "x-codex-ws-stream-request-start-ms": "123456789" } });
  assert.equal(replay.kept, 1);
  assert.deepEqual(replay.images, original);
});

for (const change of ["model", "instructions", "before", "after"]) {
  test("HTTP releases a screen when the reusable prefix changes at " + change, t => {
    const f = fixture(t);
    const original = f.initial();
    f.follow();
    assert.deepEqual(f.http().images, original);
    const source = structuredClone(f.input);
    const extra: Item = {};
    if (change === "model" || change === "instructions") extra[change] = "different";
    else {
      const item = source.find(v => v.call_id === change && typeof v.output === "string")!;
      // Same byte count. In particular, the changed long log still clears
      // the length threshold even though its first line no longer matches.
      item.output = "X" + item.output.slice(1);
    }
    assert.equal(f.http(extra, source).images.length, 0);
  });
}

test("HTTP stops carrying an older screen after the confirmed writing turn is aborted", t => {
  const f = fixture(t);
  f.initial();
  f.follow();
  const writing = f.http();
  assert.equal(writing.kept, 1);
  writing.accept();
  f.abort();
  f.follow();
  assert.equal(f.http().images.length, 0);
});

test("an environment message cannot hide the real user's request to remove screenshots", t => {
  const f = fixture(t);
  f.initial();
  f.follow("Do not include images. Text only.", true);
  assert.equal(f.http().images.length, 0);
});

test("long drafts preserve prior confirmed work but an explicit withdrawal still wins",t=>{
  const f=fixture(t);
  const original=f.initial();
  const draft="Edit the paragraph before handing it over.\n".repeat(300);
  f.follow(draft);
  const first=f.http();
  assert.deepEqual(first.images,original);
  first.accept();
  f.add(answer);
  f.follow(draft+"\nDo not send screenshots.");
  assert.equal(f.http().images.length,0);
});

for (const idle of [1, 40]) {
  test("WS measures inactivity from the confirmed text delta (" + idle + " min idle)", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const f = fixture(t);
    const frame = (input: Item[], previous_response_id?: string) => bytes({ type: "response.create", ...head,
      input, previous_response_id, client_metadata: { thread_id: THREAD, turn_id: f.id } });
    const socket = new WsTurn(f.ctx);
    const done = (id: string, item: Item) => socket.observe(bytes({ type: "response.completed",
      response: { id, status: "completed", output: [item] } }));
    await socket.prepare(frame(f.input));
    f.append();
    done("r1", f.input.at(-2)!);
    const shot = await socket.prepare(frame(f.input.slice(-1), "r1"));
    assert.equal(shot.stats.wireImages, 1);
    const call = inspect("after");
    done("r2", call);
    f.add(call);
    f.add(output("after", log));
    const text = await socket.prepare(frame(f.input.slice(-1), "r2"));
    assert(text.stats.delta && !text.stats.wireImages);
    // Time spent awaiting the result is not idle time. Use the completion
    // timestamp, even when the last image went out much earlier.
    t.mock.timers.tick(39 * minute);
    done("r3", answer);
    f.add(answer);
    t.mock.timers.tick(idle * minute);
    f.follow();
    const next = await new WsTurn(f.ctx).prepare(frame(f.input));
    assert.equal(next.stats.wireImages, idle === 1 ? 1 : 0);
  });
}

test("a confirmed WS progress message does not erase the following source on full replay",async t=>{
  const f=fixture(t);
  f.append();
  const frame=(input:Item[],previous_response_id?:string)=>bytes({type:"response.create",...head,input,
    previous_response_id,client_metadata:{thread_id:THREAD,turn_id:f.id}});
  const socket=new WsTurn(f.ctx);
  await socket.prepare(frame(f.input));
  const note={...answer,content:[{type:"output_text",text:"Checking the implementation."}]};
  const call=inspect("source");
  socket.observe(bytes({type:"response.completed",response:{id:"r1",status:"completed",output:[note,call]}}));
  f.add(note,call,output("source","const x = resolvePath();\n".repeat(1000)));
  await socket.prepare(frame(f.input.slice(-1),"r1"));
  socket.observe(bytes({type:"response.completed",response:{id:"r2",status:"completed",output:[answer]}}));
  f.add(answer);
  f.follow("Write a checklist.");
  assert.equal((await new WsTurn(f.ctx).prepare(frame(f.input))).stats.wireImages,1);
});

test("an inherited WS batch cannot revive a previously pinned picture after it is unpinned",async t=>{
  const f=fixture(t);
  const frame=(input:Item[],previous_response_id?:string)=>bytes({type:"response.create",...head,input,
    previous_response_id,client_metadata:{thread_id:THREAD,turn_id:f.id}});
  f.append(1,36);
  f.append(1,38);
  f.add(inspect("a"),output("a",log));
  f.http().accept();
  f.add(answer);
  f.follow("Continue.");
  const socket=new WsTurn(f.ctx);
  const initial=await socket.prepare(frame(f.input));
  assert.equal(initial.stats.wireImages,2);
  f.append(1,40);
  function done(id:string,item:Item) {
    socket.observe(bytes({type:"response.completed",response:{id,status:"completed",output:[item]}}));
  }
  done("a1",f.input.at(-2)!);
  await socket.prepare(frame(f.input.slice(-1),"a1"));
  const call=inspect("b");
  done("a2",call);
  f.add(call,output("b",log));
  await socket.prepare(frame(f.input.slice(-1),"a2"));
  done("a3",answer);
  f.add(answer);
  const at="2026-09-24T10:00:00Z";
  const sel={threadId:THREAD,auto:true,autoSince:at,unchecked:{}};
  f.follow();
  writeSelection({...sel,pinned:{"function_call_output:s2#0":{id:"IMG-002",at}}},f.ctx.dir);
  const held=f.http();
  assert.equal(held.images.length,1);
  assert.equal(held.kept,2);
  held.accept();
  f.add(answer);
  f.follow();
  writeSelection(sel,f.ctx.dir);
  const released=f.http();
  assert.equal(released.images.length,0);
  assert.equal(released.kept,1);
  released.accept();
  f.add(answer);
  f.follow("Look at the first image again.");
  assert.equal(f.http().images.length,0);
});
