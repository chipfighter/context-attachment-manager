// No model or credentials. A real grant, file reader, host records and
// receipt lease sit behind each simulated Responses connection.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { audioFixture } from "./media-relay-fixture.ts";
import { sample } from "../transport/astra-clips.ts";
import { line } from "./testfixtures.ts";

type Json = Record<string,any>;
const skip = !["win32","linux"].includes(process.platform);
const file = "mix.wav";
const bytes = (v: Json) => Buffer.from(JSON.stringify(v));
const completed = (id: string, output: Json[], status = "completed") => bytes({
  type: "response.completed", response: { id, output, status },
});
const sounds = (raw: Buffer): Buffer[] => JSON.parse(raw.toString()).input.flatMap((r: Json) =>
  Array.isArray(r.output) ? r.output.filter((p: Json) => p.type === "input_audio")
    .map((p: Json) => Buffer.from(p.audio_url.split(",")[1],"base64")) : []);

function setup(t: TestContext) {
  const temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-ws-audio-"));
  const f = audioFixture(temp.path);
  t.after(() => { f[Symbol.dispose](); temp.remove(); });
  const turn = f.begin("Listen to mix.wav and compare each new export with earlier takes.");
  const { peer } = turn;
  const saved = process.env.CAM_AUDIO_WS;
  delete process.env.CAM_AUDIO_WS;
  assert.equal(f.relay.websocket(peer), undefined);
  process.env.CAM_AUDIO_WS = "1";
  const audioWs = f.relay.websocket(peer);
  if (saved === undefined) delete process.env.CAM_AUDIO_WS;
  else process.env.CAM_AUDIO_WS = saved;
  assert(audioWs);
  const ctx = { threadId: peer.session, sessionsDir: join(temp.path,"home","sessions"),
    dir: join(temp.path,"state","selection"), audioWs };
  const socket = new WsTurn(ctx);
  const frame = (previous_response_id?: string, input?: Json[], extra?: Json) => bytes({
    type: "response.create", model: f.request().model, previous_response_id,
    client_metadata: { thread_id: peer.session, turn_id: peer.turn },
    input: input ?? (previous_response_id ? f.request().input.slice(-1) : f.request().input), ...extra,
  });
  const current = () => f.request().input.at(-1)!;
  async function initial() {
    const first = await socket.prepare(frame());
    assert.match(first.data.toString(), /For project WAV listening/);
    socket.checkSelection();
    return first;
  }
  async function one(wav = Buffer.from(sample().data,"base64"), change: Json = {}) {
    f.save(wav);
    await initial();
    const a = turn.call([{ file }]);
    socket.observe(completed("a",[{...current(),...change}]));
    await a.finish();
    return wav;
  }
  return { f, ctx, turn, frame, socket, initial, one, current };
}

test("a fresh socket requires full input, HTTP replays snapshots, and neither prefix ID migrates", { skip }, async t => {
  const { f, socket, ctx, one, frame, current, turn } = setup(t);
  const a = await one();
  const result = await socket.prepare(frame("a"));
  assert.deepEqual(sounds(result.data), [a]);
  socket.checkSelection();
  const b = Buffer.from(a);
  b[80] ^= 127;
  f.save(b);
  const pair = turn.call([{ file, revision: 1 }, { file }]);
  socket.observe(completed("b",[current()]));
  await pair.finish();
  const delta = frame("b");
  const next = new WsTurn(ctx);
  await assert.rejects(next.prepare(delta), /unknown response/);
  const http = await turn.edit();
  assert(http.commit() && http.complete?.());
  assert.deepEqual(sounds(http.raw),[a,a,b]);
  await assert.rejects(socket.prepare(delta), /audio requires HTTP/);
  const full = await next.prepare(frame());
  assert.equal(JSON.parse(full.data.toString()).previous_response_id, undefined);
  assert.deepEqual(sounds(full.data),[a,a,b]);
  assert.equal(full.stats.rewrite.audio.inherited,0);
  next.checkSelection();
  next.observe(completed("fresh",[]));
  assert.equal(f.status().versions,2);
});

test("only forwarded completions can report usage, without inventing missing cache counts", { skip }, async t => {
  const { ctx, frame } = setup(t);
  const counts: Json[] = [];
  for (const cached of [undefined,0,71,120]) {
    const socket = new WsTurn({...ctx,audioUsage: value=>counts.push(value)});
    await socket.prepare(frame());
    socket.checkSelection();
    const event = JSON.parse(completed("one",[]).toString());
    event.response.usage = {input_tokens:100, input_tokens_details:{cached_tokens:cached}};
    let confirm: (()=>void)|undefined;
    socket.observe(bytes(event),cb=>{confirm=cb;});
    assert(confirm);
    assert.equal(counts.length,0);
    confirm();
    confirm();
    assert.deepEqual(counts.splice(0),[{inputTokens:cached===120?null:100,cachedTokens:cached===120?null:cached??null}]);
  }
});

test("a different exec under the same call ID cannot claim a delta", { skip }, async t => {
  const { one, socket, frame } = setup(t);
  await one(undefined, { input: "changed()" });
  await assert.rejects(socket.prepare(frame("a")), /audio requires HTTP/);
});

test("changing the receipt, model or original host prefix blocks inherited audio", { skip }, async t => {
  for (const mode of ["receipt","model","history","settings"]) {
    const { one, socket, f, frame, current } = setup(t);
    await one();
    if (mode === "history") {
      const text = readFileSync(f.path,"utf8");
      writeFileSync(f.path,text.replace("each new export","each old export"));
    }
    const row = current();
    if (mode === "receipt") row.output.at(-1).text += " duplicate";
    const extra = mode === "model" ? { model: "other" } : mode === "settings" ? { instructions: "changed" } : {};
    await assert.rejects(socket.prepare(frame("a",[row],extra)), /audio requires HTTP|history changed/);
  }
});

test("a pending completion, a failed turn or a conflicting call cannot establish a prefix", { skip }, async t => {
  for (const mode of ["pending","failed","changed","repeated","duplicate-key","incomplete","invalid-done","bad-status"]) {
    const { socket, initial, current, turn, frame } = setup(t);
    await initial();
    turn.call([{file}]);
    const item = current(), ok = completed("r",[item]);
    if (mode === "pending") {
      let confirm: (()=>void)|undefined;
      socket.observe(ok, cb => {confirm=cb;});
      assert(confirm);
      await assert.rejects(socket.prepare(frame("r")), /concurrent/);
      socket.invalidateAudio();
      confirm();
    } else if (mode === "failed") {
      assert.throws(() => socket.observe(bytes({type:"response.failed"})));
      assert.throws(() => socket.observe(ok));
    } else if (mode === "changed") {
      socket.observe(bytes({type:"response.output_item.done",item}));
      assert.throws(() => socket.observe(completed("r",[{...item,input:"other"}])));
    } else if (mode === "repeated") {
      socket.observe(ok);
      assert.throws(() => socket.observe(ok));
    } else if (mode === "duplicate-key") {
      assert.throws(() => socket.observe(Buffer.from(ok.toString().replace('"status":','"status":"failed","status":'))));
    } else if (mode === "invalid-done") {
      assert.throws(() => socket.observe(bytes({type:"response.output_item.done",item:{...item,status:"failed"}})));
      assert.throws(() => socket.observe(ok));
    } else if (mode === "bad-status") {
      assert.throws(() => socket.observe(bytes({...JSON.parse(ok.toString()),status:"failed"})));
    } else assert.throws(() => socket.observe(completed("r",[item],"incomplete")));
    await assert.rejects(socket.prepare(frame("r")), /audio requires HTTP/);
  }
});

test("a fresh input changing model suspends the old permission even before the first listen", { skip }, async t => {
  const { f, ctx, initial, turn, frame } = setup(t);
  await initial();
  const other = new WsTurn(ctx);
  const result = await other.prepare(frame(undefined,undefined,{model:"other"}));
  assert(!result.stats.rewrite.audio);
  other.checkSelection();
  assert.equal(await turn.call([{file}]).listen(),null);
  assert.equal(f.status().versions,0);
});

test("a replacement exec cannot reuse its ticket on a full WS or HTTP reconnect", { skip }, async t => {
  const { f, ctx, one, turn, frame } = setup(t);
  await one();
  const input = f.request().input;
  const action = input.at(-2)!;
  const old = action.input;
  action.input = old + " // replaced";
  const text = readFileSync(f.path,"utf8").replace(JSON.stringify(old), JSON.stringify(action.input));
  writeFileSync(f.path,text);
  await assert.rejects(new WsTurn(ctx).prepare(frame(undefined,input)), /audio requires HTTP|full rewrite failed|rollout pending/);
  const q = { ...f.request(), input };
  const stage = await f.relay.start(turn.peer,q);
  assert(stage);
  const edit = stage(q,{},bytes(q).length,4*1024**2);
  assert(edit && !edit.counts.groups && edit.counts.missing===1);
  assert.deepEqual(sounds(edit.raw),[]);
});

test("a verified tool removal on the current result prevents even a matching audio continuation", { skip }, async t => {
  const { f, one, turn, socket, frame, current } = setup(t);
  await one();
  const notice = f.request().input[1];
  notice.content[0].text = notice.content[0].text.replace("Deferred tool","Removed deferred tool");
  assert.equal(notice.internal_chat_message_metadata_passthrough.turn_id,turn.peer.turn);
  appendFileSync(f.path,line("response_item",notice));
  await assert.rejects(socket.prepare(frame("a",[current(),notice])),/audio requires HTTP/);
});

test("revocation during encoding and on text-only continuation both stop inheritance", { skip }, async t => {
  for (const late of [true,false]) {
    const { one, socket, f, frame } = setup(t);
    await one();
    await socket.prepare(frame("a"));
    if (late) {
      f.revoke();
      assert.throws(() => socket.checkSelection(), /audio permission changed/);
      continue;
    }
    socket.checkSelection();
    const call = { type:"function_call", name:"other", call_id:"ordinary", arguments:"{}" };
    const row = { type:"function_call_output", call_id:"ordinary", output:"finished" };
    appendFileSync(f.path,line("response_item",call)+line("response_item",row));
    socket.observe(completed("b",[call]));
    f.revoke();
    await assert.rejects(socket.prepare(frame("b",[row])),/audio requires HTTP/);
  }
});

function longWave(frames: number) {
  const wav = Buffer.from(Buffer.from(sample().data,"base64").subarray(0,44+2*frames));
  wav.writeUInt32LE(wav.length-8,4);
  wav.writeUInt32LE(24,24);
  wav.writeUInt32LE(48,28);
  wav.writeUInt32LE(wav.length-44,40);
  return wav;
}

test("one more source frame crosses the inherited PCM budget and requires an independent HTTP plan", { skip }, async t => {
  for (const extra of [0,1]) {
    const { f, socket, one, frame, current, turn } = setup(t);
    await one(longWave(16777));
    const first = await socket.prepare(frame("a"));
    assert.equal(first.stats.rewrite.audio.decoded,33554000);
    socket.checkSelection();
    const b = longWave(16777+extra);
    f.save(b);
    const call = turn.call([{file}]);
    socket.observe(completed("b",[current()]));
    await call.finish();
    if (!extra) {
      const next = await socket.prepare(frame("b"));
      assert.deepEqual(sounds(next.data),[b]);
      assert.equal(next.stats.rewrite.audio.decoded,67108000);
    } else {
      await assert.rejects(socket.prepare(frame("b")),/audio requires HTTP/);
      const http = await turn.edit();
      assert.deepEqual([http.counts.omitted,http.counts.missing,http.counts.groups],[1,0,1]);
      assert.deepEqual(sounds(http.raw),[b]);
      assert(http.commit() && http.complete?.());
    }
  }
});
