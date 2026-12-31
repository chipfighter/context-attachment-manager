// Native client and provider are synthetic duplexes. Keep each direction
// independent, including the HTTP upgrade and a close sharing a TCP read.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { setImmediate } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { manageSocket, negotiation, WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { WsRecovery, type WsAttempt } from "../../plugin/src/adapters/codex/ws-recovery.ts";
import { SAME_SIZE } from "../../plugin/src/adapters/codex/ws-images.ts";
import { rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { autoFeatureNote } from "../../plugin/src/core/words.ts";
import { png } from "./testkit.ts";
import { wholeGroups } from "../transport/codex-ws-groups.ts";
import { line, red, startThread, THREAD, turn } from "./testfixtures.ts";

type Json = Record<string, any>;
const key = "dGhlIHNhbXBsZSBub25jZQ==";
const offer = "permessage-deflate; client_max_window_bits";
const headers = ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
  "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "Sec-WebSocket-Extensions: permessage-deflate"];
const handshake = Buffer.from(headers.join("\r\n") + "\r\n\r\n");
const buf = (value: Json) => Buffer.from(JSON.stringify(value));
const user = { type: "message", role: "user", content: [{ type: "input_text", text: "render" }] };
const warm = buf({ type: "response.create", generate: false, input: [], client_metadata: { thread_id: THREAD } });
const request = (input: Json[], previous_response_id?: string, more: Json = {}) =>
  buf({ type: "response.create", input, previous_response_id, client_metadata: { thread_id: THREAD, turn_id: "t" }, ...more });
const done = (id: string, output: Json[] = []) => buf({ type: "response.completed", response: { id, output, status: "completed" } });
const call = { type: "custom_tool_call", name: "exec", call_id: "a", input: "generatedImage(await tools.image_gen__imagegen({}))" };
const result = { type: "custom_tool_call_output", call_id: "a", output: [{type:"input_image", image_url:"data:image/png;base64," + red.toString("base64")}] };
const assistant = { type: "message", role: "assistant", phase: "final_answer" };
const compose = (data: Buffer, masked = true) => wsFrame(1, data, { masked, deflate: true });
const close = wsFrame(8, Buffer.from([3,232]), { masked: false });
function fixture(t: TestContext) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "managed-test-"));
  t.after(() => temp.remove());
  const ctx = { threadId: THREAD, sessionsDir: join(temp.path, "sessions"), dir: join(temp.path, "settings") };
  const file = startThread(ctx.sessionsDir, THREAD, {source:"cli"}, 0, turn("t") + line("response_item", user));
  writeSelection({ threadId:THREAD, auto:true, autoSince:new Date().toISOString(), unchecked:{} }, ctx.dir);
  return { ctx, file };
}
const version = (id: string, value: number, height = 32) => ({
  ...result, call_id: id, output: [{ type: "input_image",
    image_url: "data:image/png;base64," + png(64, height, () => [value,0,0]).toString("base64") }],
});
test("disabled full input and its tool delta preserve originals without activating CAM", async t => {
  const { ctx, file } = fixture(t);
  appendFileSync(file, line("turn_context", { turn_id:"t", disabled_plugin_ids:["codex-attachment-manager@local"] }));
  const claims = { client_metadata: { thread_id:THREAD, turn_id:"t",
    "x-codex-turn-metadata":JSON.stringify({agent_path:"/root",turn_trigger:"composer"}) } };
  const flow = new WsTurn({ ...ctx,
    handoff: async () => assert.fail("no project handoff when disabled"),
    audioWs: async () => assert.fail("no audio replay when disabled"),
  });
  const first = request([user], undefined, claims);
  const prepared = await flow.prepare(first);
  assert.equal(prepared.stats.rewrite.disabled, true);
  assert.deepEqual(prepared.data, first);
  flow.checkSelection();
  flow.observe(done("first", [call]));
  appendFileSync(file, line("response_item",call)+line("response_item",result));
  const delta = request([result], "first", claims);
  const receipt = await flow.prepare(delta);
  // The empty WS separator is the only permitted addition after the image group.
  const separator = { type:"message", role:"developer", content:[{type:"input_text",text:""}] };
  assert.deepEqual(receipt.data, request([result, separator], "first", claims));
  assert.equal(receipt.stats.wireImages, 1);
  flow.checkSelection();
  flow.close();
});

test("only an ordinary main frame reaches native handoff and media after a verified handshake", async t => {
  const { ctx } = fixture(t);
  for (const claim of [{ agent_path: "/root", turn_trigger: "composer" },
    { agent_path: "/root/child" }, { turn_trigger: "composer_predictions" }, { turn_trigger: "edit_user_message" }]) {
    const actions: string[] = [];
    const flow = new WsTurn({ ...ctx,
      handoff: async () => { actions.push("handoff"); return null; },
      audioHttp: async () => { actions.push("audio"); return false; },
    });
    await flow.prepare(request([user], undefined, { client_metadata: {
      thread_id: THREAD, turn_id: "t", "x-codex-turn-metadata": JSON.stringify(claim) } }));
    assert.deepEqual(actions, claim.turn_trigger === "composer" ? ["audio", "handoff"] : []);
  }
});

test("usage waits for a successful WS completion and excludes warmups, failed responses and duplicate completions", async t => {
  const { ctx, file } = fixture(t);
  for (const item of [call, result]) appendFileSync(file, line("response_item", item));
  const events: Json[] = [];
  const create = () => new WsTurn({ ...ctx, onUsage: usage => events.push(usage) });
  const input = request([user, call, result]);
  const failed = create();
  await failed.prepare(input);
  failed.observe(buf({ type: "response.failed", response: { id: "failed" } }));
  const flow = create();
  await flow.prepare(warm);
  flow.observe(done("warm"));
  const sent = await flow.prepare(input);
  assert.deepEqual(events, []);
  flow.observe(done("ok"));
  flow.observe(done("ok"));
  assert.deepEqual(events, [{ requests: 1, images: 1, omitted: 0, handoffImages: 0, bytesReduced: input.length - sent.data.length }]);
});

test("visual guard keeps the last real tool image across text, refuses same-size edits before send and on replay", async t => {
  const { ctx, file } = fixture(t);
  const flow = new WsTurn({ ...ctx, transportTrial:true, guardToolImages: true });
  const earlier = [user, call, result], text = { ...call, call_id: "b", input: "text('stage')" };
  const status = { ...result, call_id: "b", output: "done" };
  const third = { ...call, call_id: "c" }, edit = version("c", 201);
  for (const item of [call,result,text,status,third,edit]) appendFileSync(file, line("response_item",item));
  const full = await flow.prepare(request(earlier));
  assert(full.data.includes(result.output[0].image_url));
  flow.observe(done("r1",[text]));
  const next = request([status],"r1");
  assert.deepEqual((await flow.prepare(next)).data, next);
  flow.observe(done("r2",[third]));
  await assert.rejects(flow.prepare(request([edit],"r2")), /same-size tool images/);
  const replay = request([...earlier,text,status,third,edit]);
  await assert.rejects(new WsTurn({ ...ctx, transportTrial:true, guardToolImages: true }).prepare(replay), /same-size tool images/);
  assert((await new WsTurn(ctx).prepare(replay)).data.includes(edit.output[0].image_url));
});

test("production keeps identical repetitions and distinct dimensions unchanged", async t => {
  const { ctx, file } = fixture(t);
  const tools = [result.output[0], result.output[0], version("a", 100, 33).output[0], version("a", 125, 34).output[0]];
  const out = { ...result, output: tools };
  for (const item of [call,out]) appendFileSync(file,line("response_item",item));
  const { data, stats } = await new WsTurn(ctx).prepare(request([user,call,out]));
  const found = JSON.parse(data.toString()).input.find((it: Json)=>it.call_id === call.call_id && it.output).output.filter((p: Json) => p.type === "input_image");
  assert.deepEqual(found,tools);
  assert.equal(stats.wireImages,4);
});

test("visual guard declines a changed second image within one result without submitting a partial request", async t => {
  const { ctx, file } = fixture(t);
  const mixed = { ...result, output: [...result.output, ...version("a", 35).output] };
  for (const item of [call,mixed]) appendFileSync(file,line("response_item",item));
  const attempt = request([user,call,mixed]);
  await assert.rejects(new WsTurn(ctx).prepare(attempt), /same-size images/);
});

test("only positively enabled, verified, unpinned direct generation is nominated on full requests and deltas", async t => {
  for (const mode of ["generator", "missing", "disabled", "pin", "view", "mixed", "failed", "fetch", "spoof"]) {
    const {ctx,file} = fixture(t);
    const second = { ...call, call_id: "second" };
    if (mode === "view") second.input = "image(await tools.view_image({path:'a.png'}))";
    if (mode === "fetch") second.input = "image(await tools.cam_view_image({ids:['IMG-001']}))";
    if (mode === "mixed") second.input += "; text('another operation')";
    const out = { ...version(second.call_id, 200), ...(mode === "failed" ? { isError: true } : {}) };
    if (mode !== "missing") appendFileSync(file,line("turn_context", { turn_id: "t",
      disabled_plugin_ids: mode === "disabled" ? ["codex-attachment-manager@local"] : [] }));
    if (mode === "pin") {
      const now = new Date().toISOString();
      writeSelection({ threadId:THREAD, auto:true, autoSince:now, unchecked:{},
        pinned: { "custom_tool_call_output:second#0": { id:"IMG-002", at:now } } },ctx.dir);
    }
    const before = [user,call,result];
    for (const item of [call,result,second,out]) appendFileSync(file,line("response_item",item));
    let nominated = false;
    const create = () => new WsTurn({ ...ctx,transportTrial:true,guardToolImages:true,preview(json,eligible) {
      const last = json.input.at(-1);
      nominated = last.call_id === second.call_id && eligible.has(last.output.at(-1));
      return false;
    } });
    const full = request([...before, mode === "spoof" ? { ...second, input: "text('only text')" } : second, out]);
    await assert.rejects(create().prepare(full),/same-size tool images/,mode);
    assert.equal(nominated,mode === "generator",mode);
    if (mode === "spoof") continue;
    const flow = create();
    await flow.prepare(request(before));
    flow.observe(done("r",[second]));
    await assert.rejects(flow.prepare(request([out],"r")),/same-size tool images/,mode);
    assert.equal(nominated,mode === "generator",mode);
  }
});

test("append mode survives a text-only prediction and replays parallel groups at the exact same boundary", async t => {
  const {ctx,file} = fixture(t);
  appendFileSync(file,line("turn_context",{turn_id:"t",disabled_plugin_ids:[]}));
  const make = () => new WsTurn(ctx);
  const stages = [
    [[call],[{...result,output:"no image this time"}]],
    [[{...call,call_id:"b"},{...call,call_id:"c",input:"text(1)"}],[{...result,call_id:"b"},{...result,call_id:"c",output:"ok"}]],
    [[{...call,call_id:"d"}],[version("d",207)]],
    [[{...call,call_id:"e",input:"text(1)"}],[{...result,call_id:"e",output:"done"}]],
  ];
  const raw: Json[] = [user], sent: Json[] = [user];
  const live = make();
  assert.deepEqual((await live.prepare(request([user]))).data,request([user]));
  for (const [i,[calls,outputs]] of stages.entries()) {
    const id = "r"+i;
    assert.equal(live.observe(done(id,calls)),false);
    raw.push(...calls,...outputs);
    for (const item of [...calls,...outputs]) appendFileSync(file,line("response_item",item));
    const {data,stats} = await live.prepare(request(outputs,id));
    const added = JSON.parse(data.toString()).input;
    assert.deepEqual(added.slice(0,outputs.length).map((o:Json)=>o.call_id),outputs.map(o=>o.call_id));
    assert.equal(added.length,outputs.length+Number(i===1||i===2));
    assert.equal(stats.wireImages,Number(i===1||i===2));
    if (i===1 || i===2) {
      assert.equal(added.at(-1).role,"developer");
      assert.equal(added.at(-1).content[0].text==="",i===2);
      assert("output" in outputs[0] && Array.isArray(outputs[0].output));
      assert.deepEqual(added[0].output.at(-1),outputs[0].output[0]);
    }
    sent.push(...calls,...added);
    assert.deepEqual(JSON.parse((await make().prepare(request(raw))).data.toString()).input,sent);
  }
});

test("group boundaries cannot separate two same-size edits inside one or parallel tool results",async t=>{
  for (const parallel of [true,false]) {
    const {ctx,file}=fixture(t);
    const edit=version("b",201);
    const items=parallel ? [call,{...call,call_id:"b"},result,edit] : [call,{...result,output:[...result.output,...edit.output]}];
    appendFileSync(file,line("turn_context",{turn_id:"t",disabled_plugin_ids:[]}));
    for (const item of items) appendFileSync(file,line("response_item",item));
    const flow=new WsTurn(ctx);
    await assert.rejects(flow.prepare(request([user,...items])),/same-size images/);
  }
});

test("same-size images separated by another size or text still require HTTP before the first byte", async t=>{
  const {ctx,file}=fixture(t);
  const out={...result,output:[result.output[0],...version("a",9,33).output,
    {type:"input_text",text:"another image"},...version("a",60).output]};
  const live=new WsTurn(ctx);
  await live.prepare(request([user]));
  live.observe(done("first",[call]));
  appendFileSync(file,line("response_item",call)+line("response_item",out));
  await assert.rejects(live.prepare(request([out],"first")),/same-size images/);
  await assert.rejects(new WsTurn(ctx).prepare(request([user,call,out])),/same-size images/);
});

test("unsupported media stay on HTTP even when a message or delta looks text-only to the image index",async t=>{
  const {ctx}=fixture(t);
  const live=new WsTurn(ctx);
  await live.prepare(request([user]));
  live.observe(done("first",[call]));
  for (const part of [{type:"input_audio"},{type:"input_file"},{type:"input_video"},{type:"input_image",file_id:"asset"},
                      {type:"input_image",image_url:"https://example.invalid/p.png"}]) {
    await assert.rejects(live.prepare(request([{...result,output:[part]}],"first")),/media requires HTTP/);
    await assert.rejects(new WsTurn(ctx).prepare(request([{...user,content:[part]}])),/media requires HTTP/);
  }
});

test("production guards same-size user uploads without mutating their detail or bytes",async t=>{
  const {ctx,file}=fixture(t);
  const input={...user,id:"next",content:[...user.content,...result.output,...version("a",199).output]};
  appendFileSync(file,line("response_item",input));
  await assert.rejects(new WsTurn(ctx).prepare(request([user,input])),/same-size images/);
});

test("whole batches preserve every original, its index and append position through delta and replay", async t=>{
  const {ctx,file}=fixture(t);
  appendFileSync(file,line("turn_context",{turn_id:"t",disabled_plugin_ids:[]}));
  const make=()=>new WsTurn({...ctx,transportTrial:true,guardToolImages:true,preview:wholeGroups});
  const flow=make(), raw=[user] as Json[], sent=[user] as Json[];
  await flow.prepare(request(raw));
  for (const n of [2,3,4]) {
    const id="job"+n, action={...call,call_id:id};
    const originals=Array.from({length:n},(_,i)=>({...version(id,n*10+i).output[0],detail:"original"}));
    const out={...result,call_id:id,output:originals};
    appendFileSync(file,line("response_item",action)+line("response_item",out));
    raw.push(action,out);
    flow.observe(done(id,[action]));
    const {data,stats}=await flow.prepare(request([out],id));
    const added=JSON.parse(data.toString()).input;
    assert.equal(stats.wireImages,n);
    assert.equal(stats.delta,true);
    assert.equal(added.length,2);
    assert.equal(added[0].call_id,id);
    assert.deepEqual(added[0].output.filter((p:Json)=>p.type==="input_image"), originals);
    assert.equal(added[1].role,"developer");
    assert.equal(added[1].content[0].text==="",n!==2);
    sent.push(action,...added);
    const replay=JSON.parse((await make().prepare(request(raw))).data.toString());
    assert.deepEqual(replay.input,sent);
  }
});

test("whole batch permission excludes pinned, unconfirmed, mixed, oversized and parallel results", async t=>{
  for (const mode of ["pin","missing","fetch","mixed","five","parallel","failed","view"]) {
    const {ctx,file}=fixture(t);
    if (mode!=="missing") appendFileSync(file,line("turn_context",{turn_id:"t",disabled_plugin_ids:[]}));
    if (mode==="pin") {
      const now=new Date().toISOString();
      writeSelection({threadId:THREAD,auto:true,autoSince:now,unchecked:{},
        pinned:{"custom_tool_call_output:a#0":{id:"IMG-001",at:now}}},ctx.dir);
    }
    const action={...call};
    if (mode==="view") action.input="image(await tools.view_image({path:'a.png'}))";
    if (mode==="fetch") action.input="image(await tools.cam_view_image({ids:['IMG-001']}))";
    const parts=Array.from({length:mode==="five"?5:2},(_,i)=>version("a",100+i).output[0]);
    if (mode==="mixed") parts.push(version("a",123,33).output[0]);
    const output={...result,output:parts,...(mode==="failed"?{isError:true}:{})};
    const input=mode==="parallel" ? [{...call,call_id:"b"},action,version("b",20),output] : [action,output];
    for (const item of input) appendFileSync(file,line("response_item",item));
    const flow=new WsTurn({...ctx,transportTrial:true,guardToolImages:true,preview:wholeGroups});
    await assert.rejects(flow.prepare(request([user,...input])),/same-size tool images/,mode);
  }
});

function stream() {
  const captured: Buffer[] = [];
  const io = new Duplex({ read() {}, write(chunk, _, callback) { captured.push(chunk); callback(); } });
  return { io, send: (chunk:Buffer) => io.push(chunk), read: () => Buffer.concat(captured.splice(0)) };
}
async function bridge(t: TestContext, head = Buffer.alloc(0) as Buffer,
    source = fixture(t), recovery?: WsAttempt) {
  const {ctx,file} = source, client = stream(), server = stream(), logs: Json[] = [];
  let fallback = 0;
  t.after(() => { client.io.destroy(); server.io.destroy(); });
  const busy=manageSocket(client.io,server.io,head,{ ...ctx, key, offer, log: entry => logs.push(entry), fallback() { fallback++; }, ...recovery });
  server.send(handshake.subarray(0, 19));
  await setImmediate();
  assert.equal(client.read().length,0);
  server.send(handshake.subarray(19));
  await setImmediate();
  assert.deepEqual(client.read(),handshake);
  const decoder = new WsDecoder({masked:true,deflate:true,maxBytes:1000000});
  return {ctx, file, client, server, logs, busy, count:()=>fallback, upstream:()=>decoder.push(server.read())};
}

// The first fourteen captures are already in the provider's prefix. The next
// tool output must never reach that connection, even when replay is allowed.
async function atBatch(t: TestContext, recovery: WsAttempt, extra?: "collision" | "pinned") {
  const source = fixture(t);
  if (extra === "pinned") {
    const at = new Date().toISOString();
    writeSelection({ threadId: THREAD, auto: true, autoSince: at, unchecked: {},
      pinned: { "custom_tool_call_output:page-15#1": { id: "IMG-016", at } } }, source.ctx.dir);
  }
  const input: Json[] = [user];
  for (let i = 1; i <= 15; i++) {
    const action = { ...call, call_id: "page-" + i, input: "image(await browser.screenshot())" };
    const screen = version(action.call_id, i);
    if (extra && i === 15) screen.output.push(...version(action.call_id, 90, extra === "pinned" ? 33 : 32).output);
    appendFileSync(source.file, line("response_item", action) + line("response_item", screen));
    input.push(action, screen);
  }
  const old = input.slice(0, -2);
  const b = await bridge(t, compose(request(old)), source, recovery);
  assert.equal(b.upstream().length, 1);
  b.server.send(compose(done("prior", [input.at(-2)!]), false));
  await setImmediate();
  b.client.send(compose(request(input.slice(-1), "prior")));
  await setImmediate();
  assert.equal(b.server.read().length, 0);
  assert.equal(b.client.io.destroyed, true);
  return { source, input, old, reason: b.logs.at(-1)?.reason };
}

test("one verified rollover permits a fresh full request and resumes deltas only after completion", async t => {
  const gate = new WsRecovery();
  const { source, input, reason } = await atBatch(t, gate.open(THREAD)!);
  assert.equal(reason, "screenshot batch due");
  const retry = gate.open(THREAD);
  assert.ok(retry?.expectedBatch);
  assert.equal(gate.open(THREAD), undefined);
  const b = await bridge(t, compose(warm), source, retry);
  assert.equal(b.upstream().length, 1);
  b.server.send(compose(done("warm"), false));
  await setImmediate();
  assert.equal(gate.open(THREAD), undefined);
  b.client.send(compose(request(input, "warm")));
  await setImmediate();
  const [replay] = b.upstream();
  const urls = (items: Json[]) => items.flatMap(i => i.type === "custom_tool_call_output"
    ? i.output.filter((p: Json) => p.type === "input_image").map((p: Json) => p.image_url) : []);
  const rebuilt = JSON.parse(replay.data.toString()).input;
  assert.deepEqual(urls(rebuilt), urls(input).slice(-5));
  assert([autoFeatureNote("zh"), autoFeatureNote("en")].includes(rebuilt[3].content[0].text));
  assert.deepEqual(rebuilt[0], user);
  assert.equal(gate.open(THREAD), undefined);
  const action = { ...input.at(-2), call_id: "page-16" };
  const next = version(action.call_id, 16);
  b.server.send(compose(done("rebuilt", [action]), false));
  await setImmediate();
  assert.ok(gate.open(THREAD));
  appendFileSync(source.file, line("response_item", action) + line("response_item", next));
  b.client.send(compose(request([next], "rebuilt")));
  await setImmediate();
  const [delta] = b.upstream();
  const sent = JSON.parse(delta.data.toString());
  assert.equal(sent.previous_response_id, "rebuilt");
  assert.deepEqual(urls(sent.input), urls([next]));
  const appended = [...rebuilt, action, ...sent.input];
  const full = [...input, action, next];
  const { ctx, file } = source;
  const resend = await new WsTurn(ctx).prepare(request(full));
  assert.deepEqual(JSON.parse(resend.data.toString()).input, appended);
  // Same-size results switch to HTTP. Preserve the already accepted groups
  // and the note position, including on subsequent retries.
  const conflict = { ...action, call_id: "mixed" };
  const pair = { ...result, call_id: "mixed", output: [...version("mixed", 41).output, ...version("mixed", 42).output] };
  appendFileSync(file, line("response_item", conflict) + line("response_item", pair));
  const json = { input: [...full, conflict, pair] };
  const text = JSON.stringify(json);
  rewriteCodexInput({ json, text }, THREAD, ctx.sessionsDir, ctx.dir, "t", null, undefined, true);
  assert.deepEqual(json.input.slice(0, appended.length), appended);
  assert.equal(json.input.length, appended.length + 2);
});

test("a stale prefix, previous response id or changed selection cannot consume a replay successfully", async t => {
  for (const mode of ["old", "id", "selection"]) {
    const gate = new WsRecovery();
    const { source, input, old } = await atBatch(t, gate.open(THREAD)!);
    const retry = gate.open(THREAD);
    assert.ok(retry?.expectedBatch);
    if (mode === "selection") writeSelection({
      threadId: THREAD, auto: true, autoSince: "2025-01-01T00:00:00.000Z", unchecked: {},
    }, source.ctx.dir);
    const payload = request(mode === "old" ? old : input, mode === "id" ? "prior" : undefined);
    const b = await bridge(t, compose(payload), source, retry);
    assert.equal(b.server.read().length, 0, mode);
    assert.equal(b.client.io.destroyed, true, mode);
    if (mode !== "id") assert.equal(b.logs.at(-1)?.reason, "screenshot replay mismatch", mode);
    assert.equal(gate.open(THREAD), undefined, mode);
  }
});

test("a rollover replay must retain every original, including MIME and pinned companions", async t => {
  for (const mode of ["intact", "omit", "mime"]) {
    const gate = new WsRecovery();
    const { source, input, reason } = await atBatch(t, gate.open(THREAD)!, "pinned");
    assert.equal(reason, "screenshot batch due");
    const parts = input.at(-1)!.output;
    if (mode === "omit") parts.pop();
    if (mode === "mime") parts[0].image_url = parts[0].image_url.replace("image/png", "image/jpeg");
    const retry = gate.open(THREAD);
    assert.ok(retry?.expectedBatch);
    const b = await bridge(t, compose(request(input)), source, retry);
    if (mode === "intact") {
      const [replay] = b.upstream();
      assert.equal(b.logs.at(-1)?.wireImages, 6);
      assert.ok(replay.data.includes(parts[1].image_url));
      continue;
    }
    assert.equal(b.server.read().length, 0, mode);
    assert.equal(b.logs.at(-1)?.reason, "screenshot replay mismatch", mode);
    assert.equal(gate.open(THREAD), undefined);
  }
});

test("a same-size collision at rollover still uses grouped HTTP replay", async t => {
  const gate = new WsRecovery();
  const { reason } = await atBatch(t, gate.open(THREAD)!, "collision");
  assert.equal(reason, SAME_SIZE);
  assert.equal(gate.imageTurn(THREAD), "t");
  assert.equal(gate.open(THREAD), undefined);
});

test("a lost retry stays blocked and late callbacks cannot clear a newer fallback", () => {
  const gate = new WsRecovery();
  const first = gate.open(THREAD)!, parallel = gate.open(THREAD)!;
  first.fallback(undefined, "batch");
  const retry = gate.open(THREAD)!;
  assert.equal(retry.expectedBatch, "batch");
  assert.ok(gate.open("independent"));
  assert.equal(gate.open(THREAD), undefined);
  parallel.fallback("newer");
  retry.recovered!();
  retry.fallback(undefined, "late");
  assert.equal(gate.imageTurn(THREAD), "newer");
  assert.equal(gate.open(THREAD), undefined);
  assert.ok(gate.open(THREAD, Date.now() + 61_000));
});

test("engine handoff releases idle prewarm but protects partial frames and active tool turns",async t=>{
  const {busy,client,server,upstream}=await bridge(t);
  assert(!busy());
  client.send(compose(warm));
  await setImmediate();
  assert(busy());
  assert.equal(upstream().length,1);
  server.send(compose(done("warm"),false));
  await setImmediate();
  assert(!busy());
  const full=compose(request([user],"warm"));
  client.send(full.subarray(0,4));
  await setImmediate();
  assert(busy());
  client.send(full.subarray(4));
  await setImmediate();
  assert.equal(upstream().length,1);
  assert(busy());
  server.send(compose(done("r",[call]),false));
  await setImmediate();
  assert(busy());
});

test("HTTP switch preserves the submitted WS prefix without adding a boundary to the refused batch",async t=>{
  const {ctx,file}=fixture(t);
  const flow=new WsTurn(ctx);
  await flow.prepare(request([user]));
  const input:Json[]=[user], sent:Json[]=[user];
  for (const id of ["a","b","c","d"]) {
    const action={...call,call_id:id};
    const out=version(id,id.charCodeAt(0));
    if (id==="c") out.output.push(...version(id,213).output);
    appendFileSync(file,line("response_item",action)+line("response_item",out));
    input.push(action,out);
    if (id!=="d") flow.observe(done(id,[action]));
    if (id==="a"||id==="b") {
      const delta=await flow.prepare(request([out],id));
      sent.push(action,...JSON.parse(delta.data.toString()).input);
      continue;
    }
    if (id==="c") {
      await assert.rejects(flow.prepare(request([out],id)),/same-size images/);
      assert.equal(flow.imageTurn,"t");
    }
    const json={input};
    rewriteCodexInput({json,text:JSON.stringify(json)},THREAD,ctx.sessionsDir,ctx.dir,"t",null,undefined,true);
    assert.deepEqual(json.input.slice(0,sent.length),sent);
    assert.deepEqual(json.input.filter(i=>i.type==="custom_tool_call_output").flatMap(i=>i.output.filter((p:Json)=>p.type==="input_image")),
      input.filter(i=>i.type==="custom_tool_call_output").flatMap(i=>i.output));
    assert.equal(json.input.length,input.length+2);
    assert.equal(json.input.at(-1)?.call_id,id);
  }
});

test("managed upgrade requires the exact accept value, upgrade tokens and offered extensions", () => {
  const h = headers.join("\r\n");
  assert.equal(negotiation(h,key,offer).client.deflate,true);
  assert.equal(negotiation(headers.slice(0,4).join("\r\n"),key).client.deflate,false);
  assert.throws(()=>negotiation(h,key));
  assert.throws(()=>negotiation(h,key+"x",offer));
  for (const bad of [h.replace("Connection: Upgrade","Connection: keep-alive"), h + ", unknown",
    h + "; client_max_window_bits=16", h + "; client_max_window_bits=10; client_max_window_bits=11"]) {
    assert.throws(()=>negotiation(bad,key,offer));
  }
});

test("empty prewarm and the real turn have different identities, linked to a completed id only", async t => {
  const {ctx} = fixture(t);
  const flow = new WsTurn(ctx);
  await flow.prepare(warm);
  await assert.rejects(flow.prepare(request([user],"unknown")));
  flow.observe(done("w"));
  await assert.rejects(flow.prepare(request([user],"other")));
  const full = await flow.prepare(request([user],"w"));
  assert.equal(JSON.parse(full.data.toString()).previous_response_id,"w");
  assert.equal(full.stats.delta,false);
  flow.observe(buf({type:"response.created", response:{id:"r1"}}));
  assert.throws(()=>flow.observe(done("r2")));
  for (const extension of [call, assistant, {type:"reasoning"}, {type:"image_generation_call"}]) {
    const other = new WsTurn(ctx);
    await other.prepare(warm);
    assert.throws(()=>other.observe(done("w",[extension])));
  }
});

test("foreign and missing identities, parallel requests and stale ids cannot inherit an upstream prefix", async t => {
  const {ctx} = fixture(t);
  const flow = new WsTurn(ctx);
  for (const client_metadata of [{}, {thread_id:"foreign",turn_id:"t"}, {thread_id:THREAD,turn_id:"t",
    "x-codex-turn-metadata":JSON.stringify({turn_id:"other"})}]) {
    await assert.rejects(flow.prepare(request([user],undefined,{client_metadata})));
  }
  await flow.prepare(request([user]));
  await assert.rejects(flow.prepare(request([user])));
  flow.observe(done("one",[call]));
  await assert.rejects(flow.prepare(request([result],"one",{client_metadata:{thread_id:THREAD,turn_id:"next"}})));
  await assert.rejects(flow.prepare(request([result],"stale")));
  await assert.rejects(new WsTurn(ctx).prepare(request([result],"one")));
});

test("the rebase trial places the feature note before a complete tool group", async t => {
  const { ctx, file } = fixture(t);
  const options = { ...ctx, rebaseFirstImage: true };
  const flow = new WsTurn(options);
  await flow.prepare(request([user]));
  assert.equal(flow.observe(buf({ type: "response.output_item.done", item: call })), false);
  assert.equal(flow.observe(done("a", [call])), true);
  appendFileSync(file, line("response_item", call) + line("response_item", result));
  const next = new WsTurn(options);
  const full = await next.prepare(request([user, call, result]));
  const items = JSON.parse(full.data.toString()).input;
  assert.equal(items[0].role, "developer");
  assert.deepEqual(items.slice(1, 3), [user, call]);
  assert.equal(items[3].output.at(-1).image_url, result.output[0].image_url);
  assert.equal(next.observe(done("b", [{ ...call, call_id: "b" }])), false);
  const unknown = new WsTurn(options);
  await unknown.prepare(request([user]));
  assert.equal(unknown.observe(done("a", [{ ...call, input: "run()" }])), false);
  await assert.rejects(unknown.prepare(request([result], "a")), /first image needs full input/);
});

test("conflicting session or stream ids cannot inherit a verified prefix", async t => {
  const { ctx } = fixture(t);
  const flow = new WsTurn(ctx);
  for (const meta of [{ session_id: "other" }, { "x-codex-turn-metadata": JSON.stringify({ session_id: "other" }) }]) {
    const client_metadata = { thread_id: THREAD, turn_id: "t", ...meta };
    await assert.rejects(flow.prepare(request([user], undefined, { client_metadata })), /thread changed/);
  }
  await flow.prepare(request([user], undefined, { stream_id: "one" }));
  assert.throws(() => flow.observe(buf({ type: "response.completed", stream_id: "two", response: { id: "r" } })), /stream id/);
  flow.observe(done("r", [call]));
  await assert.rejects(flow.prepare(request([result], "r", { stream_id: "two" })), /stream id/);
});

test("a full input with a head, a tool delta and a final answer leave server bytes intact and close once",async t=>{
  const initial = compose(request([user]));
  const {client,server,upstream,file,count,logs} = await bridge(t, initial.subarray(0,5));
  client.send(initial.subarray(5));
  await setImmediate();
  assert.deepEqual(upstream()[0].data,request([user]));
  const first = compose(done("r1",[call]),false);
  server.send(first);
  await setImmediate();
  assert.deepEqual(client.read(),first);
  appendFileSync(file,line("response_item",call)+line("response_item",result));
  client.send(compose(request([result],"r1")));
  await setImmediate();
  const appended = JSON.parse(upstream()[0].data.toString());
  assert.equal(appended.previous_response_id,"r1");
  assert.equal(appended.input[0].output.at(-1).image_url,result.output[0].image_url);
  assert.equal(appended.input[1].role,"developer");
  const answer = compose(done("r2",[assistant]),false);
  const ping = wsFrame(9,Buffer.from("p"),{masked:false});
  const partial = Buffer.concat([answer,ping.subarray(0,1)]);
  server.send(partial);
  await setImmediate();
  assert.deepEqual(client.read(),partial);
  server.send(ping.subarray(1));
  await setImmediate();
  assert.deepEqual(client.read(),Buffer.concat([ping.subarray(1),close]));
  assert.equal(upstream()[0].opcode,8);
  assert.equal(count(),0);
  assert.deepEqual(logs.map(r=>r.frame),["input","input","complete"]);
});

test("a close from the server is never duplicated and a selection change never forwards a stale image", async t => {
  const a = await bridge(t,compose(request([user])));
  const ending = Buffer.concat([compose(done("r1",[assistant]),false),close]);
  a.server.send(ending);
  await setImmediate();
  assert.deepEqual(a.client.read(),ending);
  const b = await bridge(t,compose(request([user])));
  assert.equal(b.upstream().length,1);
  b.server.send(compose(done("r1",[call]),false));
  appendFileSync(b.file,line("response_item",call)+line("response_item",result));
  writeSelection({threadId:THREAD,auto:false,unchecked:{}}, b.ctx.dir);
  b.client.send(compose(request([result],"r1")));
  await setImmediate();
  assert.equal(b.count(),1);
  assert.equal(b.server.read().length,0);
});

test("unknown response formats preserve the active stream and pongs but stop new data", async t => {
  const {client,server,upstream,count} = await bridge(t,compose(request([user])));
  assert.equal(upstream().length,1);
  const unknown = compose(Buffer.from("not JSON"),false);
  server.send(unknown);
  await setImmediate();
  assert.deepEqual(client.read(),unknown);
  assert.equal(count(),1);
  client.send(wsFrame(10,Buffer.alloc(0),{masked:true}));
  await setImmediate();
  assert.equal(upstream()[0].opcode,10);
  assert.equal(client.io.destroyed,false);
  client.send(compose(request([user],"alien")));
  await setImmediate();
  assert.equal(client.io.destroyed,true);
  assert.equal(server.read().length,0);
});
