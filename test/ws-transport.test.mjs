// Synthetic files and in-memory Duplex streams only. No proxy listener or provider.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "cam-ws-"));
after(() => rmSync(home, { recursive: true, force: true }));
Object.assign(process.env, { HOME: home, USERPROFILE: home, CAM_DATA_DIR: join(home, "data"), CODEX_HOME: join(home, "codex") });
const { requestIdentity, rewriteBody } = await import("../plugin/src/adapters/codex/engine.ts");
const { managedThread, wsUpgrade, retryForkOpening } = await import("../plugin/src/adapters/codex/ws-input.ts");
const { WsRecovery } = await import("../plugin/src/adapters/codex/ws-recovery.ts");
const { manageSocket, WsTurn } = await import("../plugin/src/adapters/codex/ws.ts");
const { wsFrame, WsDecoder } = await import("../plugin/src/core/engine/ws-frames.ts");
const { encodePngRgba } = await import("../plugin/src/core/thumbnail.ts");
const { writeSelection } = await import("../plugin/src/core/selection.ts");

const threadId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const turnId = "turn-1";
const key = "dGhlIHNhbXBsZSBub25jZQ==";
const user = { type: "message", role: "user", content: [{ type: "input_text", text: "private-text" }] };
const request = { type: "response.create", input: [user], client_metadata: { thread_id: threadId, turn_id: turnId } };

function fixture() {
  const root = mkdtempSync(join(home, "fixture-"));
  const sessionsDir = join(root, "sessions"), dir = join(root, "selection");
  const day = new Date().toISOString().slice(0, 10);
  const folder = join(sessionsDir, ...day.split("-"));
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `rollout-${day}T00-00-00-${threadId}.jsonl`);
  const append = (type, payload) => appendFileSync(file, JSON.stringify({ type, payload }) + "\n");
  function history(meta = {}) {
    append("session_meta", { id: threadId, source: "cli", ...meta });
    append("event_msg", { type: "task_started", turn_id: turnId });
    append("response_item", user);
  }
  const select = auto => writeSelection({ threadId, unchecked: {}, auto, autoSince: "2026-01-01T00:00:00Z" }, dir);
  select(true);
  const recovery = new WsRecovery();
  function upgrade(meta = {}, extra = {}, options = {}) {
    const headers = { "sec-websocket-version": "13", upgrade: "WebSocket", "sec-websocket-key": key,
      "x-codex-turn-metadata": JSON.stringify({ thread_id: threadId, ...meta }), ...extra };
    return wsUpgrade({ headers, method: "GET" }, requestIdentity(headers), {
      sessionsDir, dir, official: true, recovering: () => false, open: thread => recovery.open(thread), ...options,
    });
  }
  return { threadId, sessionsDir, dir, history, append, upgrade, select, file };
}

test("the upgrade reports only the blocking gate, without consuming a later one-shot retry", () => {
  const f = fixture();
  f.history();
  f.upgrade().attempt.fallback(undefined, "private-batch");
  for (const [reason, meta, headers, flags] of [
    ["recovery", {}, {}, { recovering: () => true }],
    ["unsupported-route", {}, {}, { official: false }],
    ["unsupported-upgrade", {}, { "sec-websocket-version": "wrong" }],
    ["metadata-fork", { forked_from_thread_id: "private-parent" }],
    ["parent-thread", {}, { "x-codex-parent-thread-id": "private-parent" }],
    ["subagent", { subagent_kind: "private-child" }],
    ["conflicting-identity", {}, { "thread-id": "private-other" }],
    ["conflicting-identity", { session_id: "private-other" }],
    ["missing-identity", {}, { "x-codex-turn-metadata": "bad" }],
  ]) assert.deepEqual(f.upgrade(meta, headers, flags), { wsReason: reason });
  assert.equal(f.upgrade().attempt.expectedBatch, "private-batch");
  assert.deepEqual(f.upgrade(), { wsReason: "retry-blocked" });
});

test("missing rollout permits prewarm, known forks and unavailable selections still refuse", () => {
  const f = fixture();
  assert.equal(managedThread(f.sessionsDir, threadId), undefined);
  assert.ok(f.upgrade().attempt);
  f.select(false);
  assert.deepEqual(f.upgrade(), { wsReason: "auto-off" });
  writeFileSync(join(f.dir, threadId + ".json"), "private-invalid-json");
  assert.deepEqual(f.upgrade(), { wsReason: "unverified" });
  for (const [meta, reason] of [
    [{ forked_from_id: "private-parent" }, "rollout-fork"],
    [{ id: "wrong" }, "rollout-identity"],
    [{ source: "exec" }, "unsupported-thread"],
  ]) {
    const child = fixture();
    child.history(meta);
    assert.equal(managedThread(child.sessionsDir, threadId), false);
    assert.deepEqual(child.upgrade(), { wsReason: reason });
  }
});

function bridge(t, f) {
  const stream = () => new Duplex({ read() {}, write(chunk, encoding, done) { this.emit("sent", chunk); done(); } });
  const client = stream(), server = stream(), logs = new EventEmitter();
  t.after(() => { client.destroy(); server.destroy(); });
  const rows = [], writes = [];
  server.on("sent", chunk => writes.push(chunk));
  manageSocket(client, server, Buffer.alloc(0), {
    ...f, key, ...f.upgrade().attempt, onResponseUsage() {},
    log(row) { rows.push(row); logs.emit("row", row); },
  });
  server.push(Buffer.from("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
    "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n"));
  const send = async data => {
    const next = once(logs, "row");
    client.push(wsFrame(1, Buffer.from(JSON.stringify(data)), { masked: true }));
    return (await next)[0];
  };
  const complete = (id, output) => server.push(wsFrame(1, Buffer.from(JSON.stringify({
    type: "response.completed", response: { id, status: "completed", output },
  })), { masked: false }));
  return { rows, writes, send, complete, logs, client, server };
}

test("a warmup-linked full input and tool delta on the same socket end normally", { timeout: 3000 }, async t => {
  const f = fixture();
  f.history();
  const b = bridge(t, f);
  await b.send({ ...request, input: [], generate: false });
  b.complete("warm", []);
  await b.send({ ...request, previous_response_id: "warm" });
  const call = { type: "function_call", call_id: "c1", name: "tool", arguments: "{}" };
  const output = { type: "function_call_output", call_id: "c1", output: "private-result" };
  b.complete("first", [call]);
  f.append("response_item", call);
  f.append("response_item", output);
  await b.send({ ...request, input: [output], previous_response_id: "first" });
  const end = once(b.logs, "row");
  b.complete("second", [{ type: "message", role: "assistant" }]);
  await end;
  assert.deepEqual(b.rows.map(({ frame, inputSeq, delta }) => [frame, inputSeq, delta]), [
    ["warmup", undefined, undefined], ["input", 1, false], ["input", 2, true], ["complete", undefined, undefined],
  ]);
  assert.doesNotMatch(JSON.stringify(b.rows), /private-/);
});

test("late evidence of a fork refuses the input without sending it or disclosing the parent", { timeout: 3000 }, async t => {
  for (const frame of [true, false]) {
    const f = fixture();
    const b = bridge(t, f);
    f.history(frame ? {} : { forked_from_id: "private-parent" });
    const meta = { ...request.client_metadata };
    if (frame) meta["x-codex-turn-metadata"] = JSON.stringify({ forked_from_thread_id: "private-parent" });
    const fallback = await b.send({ ...request, client_metadata: meta });
    assert.deepEqual(fallback, { frame: "fallback", reason: frame ? "unsupported websocket" : "unsupported thread",
      wsReason: frame ? "frame-fork" : "rollout-fork" });
    assert.equal(b.writes.length, 0);
    assert.deepEqual(f.upgrade(), { wsReason: frame ? "retry-blocked" : "rollout-fork" });
  }
});

test("changing automatic selection after the full input blocks the next delta", { timeout: 3000 }, async t => {
  const f = fixture();
  f.history();
  const b = bridge(t, f);
  assert.equal((await b.send(request)).delta, false);
  const call = { type: "function_call", call_id: "c1", name: "tool", arguments: "{}" };
  const output = { type: "function_call_output", call_id: "c1", output: "private-result" };
  b.complete("first", [call]);
  f.append("response_item", call);
  f.append("response_item", output);
  f.select(false);
  assert.deepEqual(await b.send({ ...request, previous_response_id: "first", input: [output] }),
    { frame: "fallback", reason: "automatic selection required" });
  assert.equal(b.writes.length, 1);
  assert.deepEqual(f.upgrade(), { wsReason: "auto-off" });
  f.select(true);
  assert.deepEqual(f.upgrade(), { wsReason: "retry-blocked" });
});

test("unrecognized response is preserved and reported separately from a rejected input", { timeout: 3000 }, async t => {
  const f = fixture();
  f.history();
  const b = bridge(t, f);
  await b.send(request);
  const forwarded = once(b.client, "sent"), fallback = once(b.logs, "row");
  const raw = wsFrame(1, Buffer.from("private-provider-message"), { masked: false });
  b.server.push(raw);
  assert.deepEqual(await forwarded, [raw]);
  assert.deepEqual(await fallback, [{ frame: "observe-fallback", reason: "unsupported response" }]);
  assert.deepEqual(f.upgrade(), { wsReason: "retry-blocked" });
});

const parent = "11111111-2222-3333-4444-555555555555";
const forkMeta = { forked_from_thread_id: parent };
const metaKey = "x-codex-turn-metadata";
const forkRequest = { ...request, client_metadata: { ...request.client_metadata, [metaKey]: JSON.stringify(forkMeta) } };
function syntheticImage(seed = 8) {
  const pixels = Buffer.alloc(256 * 256 * 4);
  let value = seed;
  for (let i = 0; i < pixels.length; i++) {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    pixels[i] = i % 4 === 3 ? 255 : value >>> 24;
  }
  return { type: "input_image", image_url: "data:image/png;base64," + encodePngRgba(256, 256, pixels).toString("base64") };
}
const photo = syntheticImage();

test("warm the worker on a same-size refusal before any retry, never send the rejected input", async t => {
  for (const collide of [true, false]) {
    const f = fixture();
    const input = [{ ...user, content: [...user.content, photo, syntheticImage(42)] }];
    f.append("session_meta", { id: threadId, source: "cli" });
    f.append("event_msg", { type: "task_started", turn_id: turnId });
    f.append("turn_context", { turn_id: turnId, disabled_plugin_ids: [] });
    f.append("response_item", input[0]);
    let warmed = 0;
    const b = bridge(t, { ...f, warmHttp() { warmed++; } });
    const result = await b.send(collide ? { ...request, input } : { ...request, previous_response_id: "wrong" });
    assert.equal(result.frame, "fallback");
    if (collide) assert.equal(result.reason, "same-size images require HTTP");
    assert.equal(warmed, collide ? 1 : 0);
    assert.equal(b.writes.length, 0);
  }
});

const metaField = "internal_chat_message_metadata_passthrough";
const pack = value => Buffer.from(JSON.stringify(value));

test("HTTP checks the current grant for each actual transfer, including secondary sends", async () => {
  const { beforeMediaSend } = await import("../plugin/src/proxy.ts");
  const { SelectionUnavailable } = await import("../plugin/src/adapters/codex/selection.ts");
  for (const media of ["handoff","projectAudio"]) {
    let live = true, allowed = true, checks = 0;
    const verify = () => { checks++; return allowed; };
    const unrelated = () => assert.fail("wrong source");
    const guard = beforeMediaSend({[media]:true}, () => live,
      media === "handoff" ? verify : unrelated, media === "projectAudio" ? verify : unrelated);
    guard();
    assert.equal(checks, 1);
    allowed = false;
    assert.throws(guard, SelectionUnavailable);
    assert.equal(checks, 2);
    live = false;
    allowed = true;
    assert.throws(guard, SelectionUnavailable);
    assert.equal(checks, 2);
    assert.throws(beforeMediaSend({[media]:true}, () => true), SelectionUnavailable);
    assert.throws(beforeMediaSend({[media]:true}, () => true, unrelated, unrelated), SelectionUnavailable);
    assert.equal(beforeMediaSend({}, unrelated, verify, verify), undefined);
    assert.equal(beforeMediaSend({}, unrelated, verify, verify, unrelated), unrelated);
  }
});

test("a withdrawn brief cannot reach the wire or be confirmed, even with an unchanged target", {timeout:5000}, async t => {
  for (const change of ["revoked","missing","retired","throws","valid","unused"]) {
    const f = fixture();
    f.history();
    let delivered = 0, checks = 0;
    const offer = {
      prompt: change === "unused" ? "different" : "private-text", brief: "shared decision", take: () => null,
      delivered: () => { delivered++; },
      valid: change === "missing" ? undefined : () => {
        checks++;
        if (change === "throws") throw Error("unavailable");
        return change !== "revoked";
      },
    };
    const b = bridge(t, {...f, handoff: async () => offer, handoffLive: () => change !== "retired"});
    const result = await b.send(request);
    if (change === "valid" || change === "unused") {
      assert.equal(result.frame, "input");
      assert.equal(delivered, 0);
      assert.equal(b.writes.length, 1);
      const end = once(b.logs, "row");
      b.complete("end", [{type:"message",role:"assistant"}]);
      await end;
      assert.equal(checks, change === "valid" ? 1 : 0);
      assert.equal(delivered, change === "valid" ? 1 : 0);
    } else {
      assert.equal(result.frame, "fallback", change);
      assert.equal(b.writes.length, 0);
      assert.equal(delivered, 0);
    }
  }
});

test("a source changing after preparing a PNG delta vetoes that exact frame without re-consuming its receipt", async t => {
  const f = fixture();
  f.history();
  let live = true, reads = 0, delivered = 0;
  const ws = new WsTurn({...f, handoff: async (_turn, _body, delta) => delta ? {
    brief: "existing", prompt: "private-text", valid: () => live, delivered: () => { delivered++; },
    take: () => {
      reads++;
      return [{ref:"REF-"+"a".repeat(24),data:photo.image_url.split(",")[1]}];
    },
  } : null });
  t.after(() => ws.close());
  await ws.prepare(pack(request));
  ws.checkSelection();
  const call = { type:"function_call", call_id:"c1", name:"cam_view_image", arguments:"{}" };
  const result = { type:"function_call_output", call_id:"c1", output:"[CAM_REF_V1 synthetic]" };
  ws.observe(pack({type:"response.completed",response:{id:"initial",status:"completed",output:[call]}}));
  f.append("response_item",call);
  f.append("response_item",result);
  const frame = await ws.prepare(pack({...request,previous_response_id:"initial",input:[result]}));
  assert.equal(frame.stats.wireImages,1);
  live = false;
  assert.throws(() => ws.checkSelection(), /handoff changed/);
  assert.throws(() => ws.observe(pack({type:"response.completed",response:{id:"late",output:[]}})),/unconfirmed/);
  assert.equal(reads,1);
  assert.equal(delivered,0);
});
const primer = {
  ...user, id: "base", role: "developer", [metaField]: { content_item_kinds: ["model.base_instructions"] },
};
const prime = {
  ...request, generate: false, input: [primer], client_metadata: { thread_id: threadId, turn_id: "",
    [metaKey]: JSON.stringify({ request_kind: "prewarm", turn_id: "" }) },
};

test("only an unambiguous, task-free base-instruction prewarm can pass", async () => {
  const f = fixture();
  const ws = new WsTurn(f);
  for (const input of [[primer, user], [{ ...primer, content: [photo] }], [{ ...primer, role: "user" }],
    [{ ...primer, content: [...primer.content, photo] }], [{ ...primer, [metaField]: {} }]]) {
    await assert.rejects(ws.prepare(pack({ ...prime, input })), /unexpected warmup/);
  }
  for (const turn_id of [turnId, null, 0]) await assert.rejects(ws.prepare(pack({ ...prime,
    client_metadata: { ...prime.client_metadata, turn_id } })), /unexpected warmup/);
  await assert.rejects(ws.prepare(Buffer.from(JSON.stringify(prime).replace('"input":', '"input":[{}],"input":'))));
  const result = await ws.prepare(pack(prime));
  assert.equal(result.stats.frame, "warmup");
  assert.deepEqual(result.data, pack(prime));
  ws.close();
});

function textChain() {
  const f = fixture();
  f.append("session_meta", { id: threadId, source: "cli" });
  const ws = new WsTurn(f);
  const items = [];
  function ask(i, image = false, disabled_plugin_ids = []) {
    const turn_id = "turn-" + i;
    const content = [{ type: "input_text", text: "turn " + i }, ...(image ? [photo] : [])];
    const tags = { turn_id, content_item_kinds: image ? ["user.text", "user.image"] : ["user.text"] };
    const message = { type: "message", id: "u" + i, role: "user", content, [metaField]: tags };
    items.push(message);
    f.append("event_msg", { type: "task_started", turn_id });
    f.append("turn_context", { turn_id, disabled_plugin_ids });
    f.append("response_item", { ...message, [metaField]: { ...tags,
      content_item_metadata: content.map(() => ({ provenance: { type: "user" } })) } });
    const turn = { turn_id, sampling_request_id: "11111111-2222-3333-4444-" + String(i).padStart(12, "0") };
    return { type: "response.create", model: "local", input: [message],
      client_metadata: { thread_id: threadId, turn_id, [metaKey]: JSON.stringify(turn) } };
  }
  function answer(i, text = "done", extra = {}, observe = true, failure = false) {
    const turn_id = "turn-" + i;
    const msg = { type: "message", id: "answer-" + i, role: "assistant", content: [{ type: "output_text", text }] };
    items.push(msg);
    const close = observe && ws.observe(pack({ type: "response.completed",
      response: { id: "r" + i, status: "completed", output: [msg], ...extra } }));
    f.append("response_item", msg);
    f.append("event_msg", { type: "task_complete", turn_id, ...(failure && {error:"failed"}) });
    return close;
  }
  return { f, ws, items, ask, answer };
}

test("a standalone manual compaction can retire an exact completed text prefix only", async () => {
  for (const change of ["ok","early context","failed","wrong owner","changed model","extra input","changed answer","disabled","revoked","late cut"]) {
    const { f, ws, ask, answer } = textChain();
    try {
      const input=ask(1);
      const meta=JSON.parse(input.client_metadata[metaKey]);
      input.client_metadata[metaKey]=JSON.stringify({...meta,request_kind:"turn",model:"local"});
      await ws.prepare(pack(input));
      ws.checkSelection();
      answer(1,"done",{},change!=="changed answer",change==="failed");
      if (change==="changed answer")
        ws.observe(pack({type:"response.completed",response:{id:"r1",status:"completed",
          output:[{type:"message",id:"answer-1",role:"assistant",content:[{type:"output_text",text:"different"}]}]}}));
      const turn_id="manual";
      f.append("event_msg",{type:"task_started",turn_id});
      if (change==="disabled") f.append("turn_context",{turn_id,disabled_plugin_ids:["codex-attachment-manager"]});
      if (change==="early context") f.append("turn_context",{turn_id,disabled_plugin_ids:[]});
      const details={...meta,turn_id,request_kind:"compaction",compaction:{
        phase:"standalone_turn",trigger:"manual",reason:"user_requested"}};
      if (change==="wrong owner") details.parent_thread_id="unrelated";
      const frame=pack({...input,model:change==="changed model"?"other":"local",previous_response_id:"r1",
        input:[{type:"compaction_trigger"},...(change==="extra input"?[user]:[])],
        client_metadata:{thread_id:threadId,turn_id,[metaKey]:JSON.stringify(details)}});
      if (!["ok","early context","late cut","revoked"].includes(change)) {await assert.rejects(ws.prepare(frame),undefined,change);continue;}
      const sent=await ws.prepare(frame);
      assert.deepEqual(sent.data,frame);
      if(change==="late cut")f.append("compacted",{replacement_history:[]});
      if(change==="revoked")f.select(false);
      if(change!=="ok" && change!=="early context"){assert.throws(()=>ws.checkSelection());continue;}
      ws.checkSelection();
      assert.equal(ws.observe(pack({type:"response.completed",response:{id:"c",status:"completed",output:[{type:"compaction"}]}})),true);
    } finally {ws.close();}
  }
});

test("first image after text keeps the original and contributes to the replay proof", async () => {
  const { ws, ask, answer } = textChain();
  await ws.prepare(pack(prime));
  ws.observe(pack({ type: "response.completed", response: { id: "p", status: "completed", output: [] } }));
  await ws.prepare(pack({ ...ask(1), previous_response_id: "p" }));
  assert.equal(answer(1), false);
  const result = await ws.prepare(pack({ ...ask(2, true), previous_response_id: "r1" }));
  assert.equal(result.stats.delta, true);
  assert.equal(result.stats.wireImages, 1);
  assert.equal(JSON.parse(result.data).input.flatMap(m => m.content).find(p => p.type === "input_image").image_url, photo.image_url);
  const prefix = ws.flight.prefix;
  assert.ok(prefix.fixedBytes >= photo.image_url.length - 32 && prefix.imageChain);
  assert.ok(!prefix.text);
  ws.checkSelection();
  assert.equal(answer(2), true);
  ws.close();
});

function cut(n) {
  return { type: "compaction", id: "c" + n, encrypted_content: "opaque-" + n };
}

function compressedChain(keep = false, interrupted = false) {
  const c = textChain();
  const first = c.ask(1, true).input[0];
  c.answer(1, "draft", {}, false);
  c.f.append("compacted", { replacement_history: [cut(1)] });
  c.ask(2, interrupted);
  if (interrupted) c.f.append("event_msg", { type: "turn_aborted", turn_id: "turn-2" });
  else c.answer(2, "edit", {}, false);
  const replacement = keep ? [first, cut(2)] : [cut(2)];
  c.f.append("compacted", { replacement_history: replacement });
  const req = c.ask(3);
  return { ...c, req: { ...req, input: [...replacement, ...req.input] } };
}

test("after two compactions only a fresh complete snapshot can resume ordinary text", async () => {
  for (const retain of [true, false]) {
    const { ws, f, req, ask, answer } = compressedChain(retain);
    const first = await ws.prepare(pack(req));
    assert.equal(first.stats.delta, false);
    assert.equal(first.stats.wireImages, 0);
    assert.match(first.data.toString(), /IMG-001/);
    const full = rewriteBody(pack({ model: req.model, input: req.input }), undefined, threadId, f.sessionsDir, f.dir, "turn-3");
    assert.deepEqual(JSON.parse(first.data).input, JSON.parse(full.body).input);
    ws.checkSelection();
    assert.equal(answer(3), false);
    for (let n = 4; n <= 6; n++) {
      const delta = { ...ask(n), previous_response_id: "r" + (n-1) };
      const next = await ws.prepare(pack(delta));
      assert.equal(next.stats.delta, true);
      assert.deepEqual(next.data, pack(delta));
      ws.checkSelection();
      assert.equal(answer(n), false);
    }
    f.append("compacted", { replacement_history: [cut(3)] });
    await assert.rejects(ws.prepare(pack({ ...ask(7), previous_response_id: "r6" })));
    ws.close();
  }
});

test("incomplete or superseded rebuilds cannot grant a continuation", async () => {
  for (const mutation of ["omitted retained message", "stale", "mismatched content", "extra field", "interrupted", "disabled"]) {
    const { ws, req, f } = compressedChain(mutation === "omitted retained message", mutation === "interrupted");
    const body = structuredClone(req);
    if (mutation === "omitted retained message") body.input.shift();
    if (mutation === "mismatched content") body.input[0].encrypted_content += "x";
    if (mutation === "extra field") body.input[0].unknown = true;
    if (mutation === "stale") f.append("compacted", { replacement_history: [cut(3)] });
    if (mutation === "disabled") {
      f.append("turn_context", { turn_id: "turn-3", disabled_plugin_ids: ["codex-attachment-manager"] });
      await assert.rejects(ws.prepare(pack(body)), /disabled compacted turn/);
      ws.close();
      continue;
    }
    const first = await ws.prepare(pack(body)).catch(e => {
      assert.match(e.message,/rollout pending|full rewrite failed|unverified/);
      return null;
    });
    if (first) assert.equal(ws.flight.prefix.text, undefined, mutation);
    ws.close();
  }
});

test("a second compaction while the rebuilt frame is being encoded retires its proof", async () => {
  const { ws, f, req } = compressedChain();
  await ws.prepare(pack(req));
  f.append("compacted", { replacement_history: [cut(3)] });
  assert.throws(() => ws.checkSelection(), /changed/);
  ws.close();
});

test("a rebuilt turn cannot hide a changed permission between intact append boundaries", async () => {
  const { ws, f, req } = compressedChain();
  const original=readFileSync(f.file,"utf8");
  const slot='"disabled_plugin_ids":[]';
  const blocked='"disabled_plugin_ids":["codex-attachment-manager"]';
  const offset=original.lastIndexOf(slot);
  const before=original.slice(0,offset), after=original.slice(offset+slot.length);
  const padding=JSON.stringify({type:"event_msg",payload:{type:"token_count",detail:"s".repeat(600)}})+"\n";
  writeFileSync(f.file,before+slot.padEnd(blocked.length)+after+padding);
  await ws.prepare(pack(req));
  ws.checkSelection();
  writeFileSync(f.file,before+blocked+after+padding+padding);
  assert.throws(()=>ws.checkSelection(),/changed/);
  ws.close();
});

test("a disabled turn remains revoked if a later context re-enables the plugin", async () => {
  const { ws, f, req }=compressedChain();
  const original=readFileSync(f.file,"utf8").trimEnd().split("\n");
  original.splice(-2,0,JSON.stringify({ type:"turn_context", payload: {
    turn_id:"turn-3", disabled_plugin_ids:["codex-attachment-manager@local"]
  }}));
  writeFileSync(f.file,original.join("\n")+"\n");
  await assert.rejects(ws.prepare(pack(req)),/disabled|full rewrite failed/);
  ws.close();
});

async function resumedUpload() {
  const c = textChain();
  c.ask(1, true);
  c.answer(1, "draft", {}, false);
  const request = c.ask(2);
  const full = await c.ws.prepare(pack({ ...request, input: c.items }));
  assert.equal(full.stats.wireImages, 0);
  assert.match(full.data.toString(), /IMG-001/);
  c.ws.checkSelection();
  return c;
}

test("a stable omitted upload can keep a long series of verified text deltas", async () => {
  const { ws, ask, answer } = await resumedUpload();
  for (let i = 3; i <= 36; i++) {
    assert.equal(answer(i - 1), false);
    const request = { ...ask(i), previous_response_id: "r" + (i - 1) };
    const next = await ws.prepare(pack(request));
    assert.equal(next.stats.delta, true);
    assert.deepEqual(next.data, pack(request));
    ws.checkSelection();
  }
  ws.close();
});

test("changes to notes, selection, settings, lineage or compaction retire the upload proof", async () => {
  for (const change of ["note", "auto-off", "disabled", "model", "compaction", "new image", "different user text"]) {
    const { f, ws, ask, answer } = await resumedUpload();
    answer(2, change === "note" ? "[//]: # (cam IMG-001 blue)" : "ok");
    if (change === "auto-off") f.select(false);
    if (change === "compaction") for (let n = 1; n <= 2; n++) f.append("compacted", { message: "summary " + n });
    const req = ask(3, change === "new image", change === "disabled" ? ["codex-attachment-manager"] : []);
    if (change === "model") req.model = "another";
    if (change === "different user text") req.input[0].content[0].text = "changed";
    await assert.rejects(ws.prepare(pack({ ...req, previous_response_id: "r2" })), undefined, change);
    ws.close();
  }
});

test("cross-turn preflight rejects late compaction, aborts and opt-outs, including for an upload", async () => {
  for (const image of [false, true]) for (const [type, payload] of [
    ["compacted", { message: "changed" }], ["event_msg", { type: "turn_aborted", turn_id: "turn-2" }],
    ["turn_context", { turn_id: "turn-2", disabled_plugin_ids: ["codex-attachment-manager"] }],
  ]) {
    const { f, ws, ask, answer } = textChain();
    await ws.prepare(pack(ask(1)));
    answer(1);
    await ws.prepare(pack({ ...ask(2, image), previous_response_id: "r1" }));
    f.append(type, payload);
    assert.throws(() => ws.checkSelection(), /changed/);
    ws.close();
  }
});

test("an interrupted or erroneous completion cannot authorize a new turn", async () => {
  for (const extra of [{ error: {} }, { incomplete_details: {} }, null]) {
    const { ws, ask, answer } = textChain();
    await ws.prepare(pack(ask(1)));
    if (!extra) ws.observe(pack({ type: "response.cancelled" }));
    assert.equal(answer(1, "stop", extra), true);
    ws.close();
  }
});

const first = { ...user, id: "private-upload", content: [{ type: "input_text", text: "draft" }, photo] };
const firstRequest = { ...forkRequest, input: [first, user] };

function forkFixture({ child, cutoff = 0, current = user, priorTurn = "parent-turn", permissions = [], task } = {}) {
  const f = fixture();
  const record = (type, payload) => JSON.stringify({ type, payload }) + "\n";
  const inherited = record("session_meta", { id: parent, source: "cli" }) +
    record("event_msg", { type: "task_started", turn_id: priorTurn }) +
    record("response_item", first);
  writeFileSync(f.file.replace(threadId, parent), inherited + record("response_item",
    { ...user, content: [{ type: "input_text", text: "outside-cutoff" }] }));
  f.append("session_meta", { id: threadId, source: "vscode", forked_from_id: parent,
    history_base: { thread_id: parent, end_byte_offset: Buffer.byteLength(inherited) + cutoff, end_ordinal_exclusive: 3 },
    ...child });
  f.append("event_msg", { type: "task_started", turn_id: turnId, ...task });
  f.append("turn_context", { turn_id: turnId, disabled_plugin_ids: permissions });
  f.append("response_item", current);
  return { ...f, upgrade: (meta = forkMeta, headers, options = { allowFork: true }) => f.upgrade(meta, headers, options) };
}

test("fork discovery is opt-in, with a real inherited cut and an independent automatic selection", () => {
  const f = forkFixture();
  assert.equal(managedThread(f.sessionsDir, threadId), false);
  assert.equal(f.upgrade(forkMeta, {}, {}).wsReason, "metadata-fork");
  assert.equal(f.upgrade(forkMeta, {}, { allowFork: "true" }).wsReason, "metadata-fork");
  assert.ok(f.upgrade().attempt.verifiedFork);
  assert.equal(f.upgrade({}).wsReason, "rollout-fork");
  assert.ok(!fixture().upgrade(forkMeta, {}, { allowFork: true }).attempt); // no rollout, possible side chat
  for (const [meta, headers] of [
    [{ forked_from_thread_id: threadId }], [{ ...forkMeta, agent_path: "/child" }],
    [forkMeta, { "x-openai-subagent": "child" }], [forkMeta, { "x-codex-parent-thread-id": parent }],
  ]) assert.ok(!f.upgrade(meta, headers).attempt);
  for (const child of [{ forked_from_id: threadId }, { source: "exec" }, { source: { subagent: {} } },
    { agent_path: "/child" }, { history_base: null }]) assert.ok(!forkFixture({ child }).upgrade().attempt);
  assert.ok(!forkFixture({ cutoff: -1 }).upgrade().attempt);
  for (const field of ["unchecked", "pinned"]) {
    writeSelection({ threadId, auto: true, unchecked: {}, [field]: { image: { id: "IMG-001", at: "time" } } }, f.dir);
    assert.ok(!f.upgrade().attempt);
  }
  f.select(false);
  assert.ok(!f.upgrade().attempt);
});

const tool = n => ({ type: "function_call", name: "tool", arguments: "{}", call_id: "call-" + n });
const result = n => ({ type: "function_call_output", call_id: "call-" + n,
  output: n % 2 ? "private-" + n : [{ type: "input_text", text: "private-" + n }] });

test("a verified main-thread tool chain can end in a text delta after a rebuild", async () => {
  for (const change of ["none","changed receipt","changed call","model","aborted","invalid output"]) {
    const { ws, f, req, ask, answer }=compressedChain();
    await ws.prepare(pack(req));
    for (let n=1; n<=5; n++) {
      const call=tool(n), receipt=result(n);
      const observe = event=>ws.observe(pack(event));
      if (change==="aborted" && n===3) observe({type:"response.cancelled"});
      observe({type:"response.output_item.done",item:change==="invalid output" && n===3 ? {...call,name:"other"} : call});
      observe({type:"response.completed",response:{id:"step-"+n,status:"completed",output:[call]}});
      f.append("response_item",change==="changed call" && n===3 ? {...call,arguments:"changed"} : call);
      f.append("response_item",change==="changed receipt" && n===3 ? {...receipt,output:"changed"} : receipt);
      const body=pack({...req, model:change==="model" && n===3?"other":req.model,
        previous_response_id:"step-"+n, input:[receipt]});
      const sent=await ws.prepare(body);
      assert.ok(sent.stats.delta);
      assert.deepEqual(sent.data,body);
      ws.checkSelection();
    }
    assert.equal(answer(3),change!=="none",change);
    if(change==="none"){
      const next=pack({...ask(4),previous_response_id:"r3"});
      const accepted=await ws.prepare(next);
      assert.ok(accepted.stats.delta);
      assert.deepEqual(accepted.data,next);
      ws.checkSelection();
    }
    ws.close();
  }
});

test("a cold prewarm can wait for its child page without granting a conflicting or cancelled fork", async () => {
  for(const change of ["ok","wrong cut","cancel","foreign"]){
    const f=fixture(), first=JSON.stringify({type:"session_meta",payload:{id:parent,source:"cli"}})+"\n";
    writeFileSync(f.file.replace(threadId,parent),first);
    const header={...forkMeta,turn_id:"",request_kind:"prewarm",history_initialization:"cold_fork",
      forked_from_ordinal_exclusive:1};
    let checks=0;
    const probe=()=>{checks++;return f.upgrade(header,{}, {allowForkPrewarm:true,allowLargeFork:true});};
    assert.equal(probe().wsReason,"fork-pending");
    const waiting=retryForkOpening(probe,()=>change==="cancel");
    if(change!=="cancel") f.append("session_meta",{id:change==="foreign"?parent:threadId,source:"cli",
      forked_from_id:parent,history_base:{thread_id:parent,end_ordinal_exclusive:change==="wrong cut"?2:1,
        end_byte_offset:Buffer.byteLength(first)}});
    const gate=await waiting;
    assert.equal(!!gate.attempt,change==="ok");
    assert.equal(checks,change==="cancel"?1:2);
  }
});

function multiFork({ mismatch = false, alter = false, recall, family="warm_fork" } = {}) {
  const f = fixture();
  const p2 = "33333333-4444-5555-6666-777777777777", c2 = "44444444-5555-6666-7777-888888888888";
  const source = f.file.replace(threadId, parent);
  const page = (path, id) => path.replace(".jsonl", "_" + id + ".jsonl");
  const line = (type, payload) => JSON.stringify({ type, payload }) + "\n";
  const first = { ...user, id: "inherited", content: [...user.content, photo] };
  const header = (id, extra) => line("session_meta", { id, source: "cli", creator_account_id: "same", ...extra });
  const base = (thread_id, data, end_ordinal_exclusive) =>
    ({ thread_id, end_byte_offset: Buffer.byteLength(data), end_ordinal_exclusive });
  const p = header(parent) + line("event_msg", { type: "task_started", turn_id: "original" }) +
    line("response_item", first) + line("event_msg", { type: "task_complete", turn_id: "original" });
  writeFileSync(source,p);
  const second = header(parent,{ history_base:base(parent,p,4) }) +
    line("compacted",{replacement_history:[cut(1)]}) + line("compacted",{replacement_history:[cut(2)]});
  writeFileSync(page(source,p2),second + line("response_item",{ ...user, id:"forbidden" }));
  const child = header(threadId,{ forked_from_id:parent, history_base:base(p2,second,7),
    creator_account_id:mismatch?"other":"same" });
  writeFileSync(f.file,child);
  const file = page(f.file,c2);
  writeFileSync(file,header(threadId,{history_base:base(threadId,child,8),creator_account_id:mismatch?"other":"same"}));
  const append = (type,payload) => appendFileSync(file,line(type,payload));
  writeSelection({threadId,unchecked:{},auto:true,inheritedFrom:parent,autoSince:"2026-01-01T00:00:00Z"},f.dir);
  const info = turn_id => ({ thread_id:threadId,...forkMeta,turn_id,history_initialization:family,
    request_kind:turn_id?"turn":"prewarm",forked_from_ordinal_exclusive:7 });
  if (recall) {
    const old = (turn_id, ...items) => {
      append("event_msg",{type:"task_started",turn_id});
      append("turn_context",{turn_id,disabled_plugin_ids:[]});
      for (const item of items) append("response_item",item);
      if (recall==="revoked" && turn_id==="read") {
        append("turn_context",{turn_id,disabled_plugin_ids:["codex-attachment-manager"]});
        append("turn_context",{turn_id,disabled_plugin_ids:[]});
      }
      append("event_msg",{type:"task_complete",turn_id});
    };
    // Two earlier uploads with the same bytes. The requested ID, heading
    // and result must all agree, even when comparing pixels cannot help.
    old("upload",{...first,id:"second"});
    const name="mcp__codex_attachment_manager__cam_view_image";
    const fetch = call_id => {
      const args=JSON.stringify({ids:["IMG-002"]});
      const id=recall==="id"?"IMG-001":"IMG-002";
      const label={type:"input_text",text:"[Image "+id+" fetched original | image/png]"};
      const image=recall==="mime" ? {...photo,image_url:photo.image_url.replace("image/png","image/jpeg")} :
        recall==="bytes" ? {...photo,image_url:"data:image/png;base64,"+Buffer.concat([
          Buffer.from(photo.image_url.split(",")[1],"base64"),Buffer.from([0])]).toString("base64")} : photo;
      if (recall==="alias") return [
        {type:"custom_tool_call",name:"exec",call_id,input:'const r=await tools.cam_view_image({ids:["IMG-002"]});for(const p of r.content)if(p.type==="image")image(p);'},
        {type:"custom_tool_call_output",call_id,output:[image]}];
      return [{type:"function_call",name:recall==="tool"?"other":name,call_id,arguments:args},
        {type:"function_call_output",call_id,output:[label,image]}];
    };
    old("read",...fetch("a"),...fetch(recall==="duplicate"?"a":"b"));
    append("compacted",{replacement_history:[cut(3)]});
  }
  const bound = f.upgrade(info(""),{}, {allowForkPrewarm:true});
  if (mismatch) { assert.ok(!bound.attempt); return; }
  assert.ok(bound.attempt?.verifiedFork);
  const ws = new WsTurn({...f,...bound.attempt});
  const payload = (turn_id,input,previous_response_id) => ({ type:"response.create", model:"local", input,
    client_metadata:{thread_id:threadId,turn_id,[metaKey]:JSON.stringify(info(turn_id))}, previous_response_id });
  const prompt = turn_id => {
    const q = {...user,id:"prompt-"+turn_id};
    append("event_msg",{type:"task_started",turn_id});
    append("turn_context",{turn_id,disabled_plugin_ids:[]});
    append("response_item",q);
    return q;
  };
  const question = prompt("one");
  const reconnect = turn => {
    const resumed=f.upgrade(info(turn),{}, {allowForkPrewarm:true,allowForkResume:true});
    assert.equal(resumed.attempt?.verifiedFork?.firstTurn,turn);
    return new WsTurn({...f,...resumed.attempt});
  };
  return { ws, append, payload, prompt, reconnect,
    initial: payload("one", [alter ? {...cut(2), other:true} : cut(recall?3:2),question]) };
}

test("a combined cold prewarm keeps exactly one host instruction and validates the full rebuild", async()=>{
  for (const change of ["ok","twice","untagged","wrong family","bad cut","image"]) {
    const {ws,initial}=multiFork({family:"cold_fork"});
    const base={type:"message",role:"developer",id:"first",content:[{type:"input_text",text:"stable"}],
      [metaField]:{content_item_kinds:["model.base_instructions"]}};
    try {
      if (change==="bad cut") initial.input[0]=cut(4);
      if (change==="image") base.content.push(photo);
      if (change==="untagged") delete base[metaField];
      if (change==="wrong family") initial.client_metadata[metaKey]=initial.client_metadata[metaKey].replace("cold_fork","warm_fork");
      initial.input.unshift(base);
      if(change==="twice")initial.input.unshift(base);
      if(change!=="ok"){await assert.rejects(ws.prepare(pack(initial)),undefined,change);continue;}
      const sent=await ws.prepare(pack(initial));
      ws.checkSelection();
      assert.deepEqual(JSON.parse(sent.data).input[0],base);
      assert.equal(sent.stats.wireImages,0);
    }finally{ws.close();}
  }
});

test("a reconnect can replay the original base instruction and exact closed text tool pairs",async()=>{
  const stamp="internal_chat_message_metadata_passthrough";
  for (const change of ["none","no prewarm","wrong id","wrong text","wrong result","wrong call","wrong turn",
    "disabled","late revocation","unclosed","orphan","duplicate","binary","order","extra field"]) {
    const {ws,append,payload,prompt,initial,reconnect}=multiFork();
    const base={type:"message",role:"developer",id:"base",content:[{type:"input_text",text:"instructions"}],
      [stamp]:{content_item_kinds:["model.base_instructions"]}};
    try {
      if (change!=="no prewarm") {
        await ws.prepare(pack({...payload("",[base]),generate:false}));
        ws.observe(pack({type:"response.completed",response:{id:"warm",status:"completed",output:[]}}));
      }
    } finally { ws.close(); }
    const call={...tool(1),id:"fc",status:"completed",[stamp]:{turn_id:"one"}};
    const receipt={...result(1),id:"result",[stamp]:{turn_id:change==="wrong turn"?"two":"one",create_time:12.345}};
    if (change==="orphan") receipt.call_id="other";
    if (change==="binary") receipt.output=[photo];
    if (change==="extra field") receipt.unverified=true;
    const answer={type:"message",role:"assistant",id:"reply",content:[{type:"output_text",text:"done"}]};
    const suffix=[call,receipt,...(change==="duplicate"?[call,receipt]:[]),answer];
    if (change==="disabled") append("turn_context",{turn_id:"one",disabled_plugin_ids:["codex-attachment-manager"]});
    for(const item of suffix) append("response_item",item);
    if(change!=="unclosed") append("event_msg",{type:"task_complete",turn_id:"one"});
    if(change==="late revocation") append("turn_context",{turn_id:"one",disabled_plugin_ids:["codex-attachment-manager"]});
    const next=prompt("two"), resumed=reconnect("two");
    try {
      if (change==="wrong id") base.id="another";
      if (change==="wrong text") base.content[0].text="replacement";
      if (change==="wrong result") receipt.output="modified";
      if (change==="wrong call") call.arguments='{"file":"other"}';
      if (change==="order") [suffix[0],suffix[1]]=[suffix[1],suffix[0]];
      const body=pack(payload("two",[base,...initial.input,...suffix,next]));
      if (change!=="none") { await assert.rejects(resumed.prepare(body),undefined,change); continue; }
      const full=await resumed.prepare(body);
      assert.equal(full.stats.delta,false);
      const input=JSON.parse(full.data).input;
      assert.deepEqual(input[0],base);
      assert.deepEqual(input.filter(item=>item.call_id),[call,receipt]);
      assert.match(full.data.toString(),/IMG-001/);
      resumed.checkSelection();
      append("turn_context",{turn_id:"two",disabled_plugin_ids:["codex-attachment-manager"]});
      assert.throws(()=>resumed.checkSelection(),/changed/);
    } finally {resumed.close();}
  }
});

test("a warm fork can retire only fully compacted, explicit and byte-identical CAM reads", async () => {
  for (const recall of ["exact","id","mime","bytes","alias","tool","duplicate","revoked"]) {
    const {ws,append,payload,prompt,initial}=multiFork({recall});
    try {
      if (recall!=="exact") {
        await assert.rejects(ws.prepare(pack(initial)),/fork media requires HTTP/,recall);
        continue;
      }
      const full=await ws.prepare(pack(initial));
      assert.match(full.data.toString(),/IMG-002/);
      assert.doesNotMatch(full.data.toString(),/IMG-003|data:image|fetched original/);
      ws.checkSelection();
      const response={type:"message",role:"assistant",id:"reply",content:[{type:"output_text",text:"ok"}]};
      assert.equal(ws.observe(pack({type:"response.completed",response:{id:"r1",status:"completed",output:[response]}})),false);
      append("response_item",response);
      append("event_msg",{type:"task_complete",turn_id:"one"});
      const body=pack(payload("two",[prompt("two")],"r1"));
      const delta=await ws.prepare(body);
      assert.equal(delta.stats.delta,true);
      assert.deepEqual(delta.data,body);
      append("turn_context",{turn_id:"two",disabled_plugin_ids:["codex-attachment-manager"]});
      assert.throws(()=>ws.checkSelection(),/changed/);
    } finally { ws.close(); }
  }
});

test("a paged fork after two cuts keeps verified tools and the next text turn on the same connection", async () => {
  multiFork({mismatch:true});
  const forged=multiFork({alter:true});
  await assert.rejects(forged.ws.prepare(pack(forged.initial)),/unverified fork input/);
  forged.ws.close();
  for(const mutation of ["none","model","context","modified answer","late revocation"]) {
    const {ws,append,payload,prompt,initial} = multiFork();
    const complete=(id,output)=>ws.observe(pack({type:"response.completed",response:{id,status:"completed",output}}));
    const full=await ws.prepare(pack(initial));
    assert.match(full.data.toString(),/IMG-001/);
    assert.doesNotMatch(full.data.toString(),/forbidden|data:image/);
    ws.checkSelection();
    const call=tool(1), receipt=result(1);
    assert.equal(complete("r1",[call]),false);
    append("response_item",call);
    if(mutation==="context") append("turn_context",{turn_id:"one",disabled_plugin_ids:[],model:"different"});
    append("response_item",receipt);
    const tail=payload("one",[receipt],"r1");
    if(mutation==="model") tail.model="different";
    const step=await ws.prepare(pack(tail));
    assert.equal(step.stats.delta,true);
    ws.checkSelection();
    const answer={type:"message",role:"assistant",id:"reply",content:[{type:"output_text",text:"ok"}]};
    const close=complete("r2",[answer]);
    if(mutation==="context"||mutation==="model") { assert.equal(close,true); ws.close(); continue; }
    assert.equal(close,false);
    append("response_item",mutation==="modified answer"?{...answer,phase:"final_answer"}:answer);
    append("event_msg",{type:"task_complete",turn_id:"one"});
    const body=pack(payload("two",[prompt("two")],"r2"));
    if(mutation==="modified answer") await assert.rejects(ws.prepare(body),/unverified text turn/);
    else {
      const delta=await ws.prepare(body);
      assert.equal(delta.stats.delta,true);
      assert.deepEqual(delta.data,body);
      if(mutation==="late revocation") {
        append("turn_context",{turn_id:"two",disabled_plugin_ids:["codex-attachment-manager"]});
        assert.throws(()=>ws.checkSelection(),/changed/);
      } else ws.checkSelection();
    }
    ws.close();
  }
});

test("a warm fork waits for the next text turn only after the prior verified end", async () => {
  for (const scenario of ["start","context","text","no end","wrong start","wrong owner","disabled","cut","timeout"]) {
    const {ws,append,payload,initial} = multiFork();
    try {
      await ws.prepare(pack(initial));
      ws.checkSelection();
      const answer = {type:"message",role:"assistant",id:"reply",content:[{type:"output_text",text:"ok"}]};
      assert.equal(ws.observe(pack({type:"response.completed",response:{id:"r1",status:"completed",output:[answer]}})),false);
      append("response_item",answer);
      if (scenario !== "no end") append("event_msg",{type:"task_complete",turn_id:"one"});
      const q = {...user,id:"prompt-two"};
      const body = pack(payload("two",[q],"r1"));
      const rows = [
        ["event_msg",{type:"task_started",turn_id:"two"}],
        ["turn_context",{turn_id:"two",disabled_plugin_ids:[]}],
        ["response_item",q],
      ];
      const seen = ["start","context","text"].indexOf(scenario);
      if (seen >= 0) {
        for (const row of rows.slice(0,seen)) append(...row);
        const pending = ws.prepare(body);
        for (const row of rows.slice(seen)) append(...row);
        const delta = await pending;
        assert.equal(delta.stats.delta,true,scenario);
        assert.deepEqual(delta.data,body);
        ws.checkSelection();
      } else {
        if (scenario === "wrong start") append("event_msg",{type:"task_started",turn_id:"other"});
        if (scenario === "wrong owner") append("event_msg",{...rows[0][1],turn_attribution:{thread_id:parent}});
        if (scenario === "disabled") {
          append(...rows[0]);
          append("turn_context",{turn_id:"two",disabled_plugin_ids:["codex-attachment-manager"]});
        }
        if (scenario === "cut") append("compacted",{replacement_history:[cut(3)]});
        await assert.rejects(ws.prepare(body),scenario === "timeout" ? /rollout pending/ :
          /unverified fork history|unverified text turn/,scenario);
      }
    } finally { ws.close(); }
  }
});

test("fork tool chain matches every full HTTP rewrite without repeating the inherited image", { timeout: 5000 }, async t => {
  let elevated = 0;
  const unexpected = () => { elevated++; };
  const f = forkFixture();
  const b = bridge(t, { ...f, native: true, projectTurn: unexpected, audioHttp: unexpected,
    audioWs: unexpected, handoff: unexpected });
  const decoder = new WsDecoder({ masked: true, deflate: false, maxBytes: 1024 * 1024 });
  const input = [...firstRequest.input], visible = [];
  let fullBytes = 0, wsBytes = 0;
  for (let step = 0; step <= 5; step++) {
    if (step) {
      const call = tool(step);
      b.complete("r" + step, [call]);
      for (const item of [call, result(step)]) {
        f.append("response_item", item);
        input.push(item);
      }
      visible.push(call);
    }
    const raw = Buffer.from(JSON.stringify({ input }));
    fullBytes += raw.length;
    const http = rewriteBody(raw, undefined, threadId, f.sessionsDir, f.dir, turnId, parent);
    assert.equal(http.report.replaced.length, 1);
    const frame = step ? { ...forkRequest, input: [result(step)], previous_response_id: "r" + step } : firstRequest;
    const row = await b.send(frame);
    assert.equal(row.frame, "input", JSON.stringify(row));
    assert.equal(row.delta, !!step);
    assert.equal(row.wireImages, 0);
    wsBytes += row.decodedBytes;
    const wire = decoder.push(b.writes[step])[0].data.toString();
    assert.doesNotMatch(wire, /outside-cutoff|data:image/);
    visible.push(...JSON.parse(wire).input);
    assert.deepEqual(visible, JSON.parse(http.body).input);
  }
  assert.equal(elevated, 0);
  // The proxy separates the occurrence-size map for local panel statistics.
  assert.deepEqual(b.rows[0].imageSizes, { "private-upload#0": photo.image_url.split(",")[1].length });
  assert.doesNotMatch(JSON.stringify(b.rows.map(({ imageSizes, ...log }) => log)), /private-|11111111-2222/);
  assert.ok(wsBytes * 5 < fullBytes);
  t.diagnostic(`6 uncompressed JSON bodies, full HTTP=${fullBytes} B, WS=${wsBytes} B including client metadata`);
});

test("fork refuses incomplete first replays, current media and conflicting identity before writing", { timeout: 5000 }, async t => {
  const withImage = { ...first, id: "new-image" };
  for (const [options, frame] of [
    [{ priorTurn: turnId }, firstRequest],
    [{ permissions: ["codex-attachment-manager"] }, firstRequest],
    [{ task: { thread_id: parent } }, firstRequest],
    [{ task: { turn_attribution: { subagent_kind: "child" } } }, firstRequest],
    [{ task: { turn_attribution: { turn_id: "prior" } } }, firstRequest],
    [{}, { ...firstRequest, input: [{ type: "additional_tools", role: "developer" }, ...firstRequest.input] }],
    [{ current: withImage }, { ...firstRequest, input: [first, withImage] }],
    [{}, forkRequest], [{}, request],
    [{}, { ...firstRequest, client_metadata: { ...forkRequest.client_metadata, parent_thread_id: parent } }],
    [{}, { ...firstRequest, client_metadata: { ...forkRequest.client_metadata,
      [metaKey]: JSON.stringify({ forked_from_thread_id: threadId }) } }],
  ]) {
    const b = bridge(t, forkFixture(options));
    assert.equal((await b.send(frame)).frame, "fallback");
    assert.equal(b.writes.length, 0);
  }
});

test("a fork cannot extend across a boundary, a changed selection, result, or response", { timeout: 5000 }, async t => {
  for (const change of ["disable", "compact", "off", "turn", "new", "text", "image", "response", "repeat"]) {
    const f = forkFixture(), b = bridge(t, f);
    assert.equal((await b.send(firstRequest)).frame, "input");
    b.complete("r1", [tool(1)]);
    f.append("response_item", tool(1));
    const output = change === "image" ? { ...result(1), output: [photo] } : result(1);
    f.append("response_item", output);
    if (change === "disable") f.append("turn_context", { turn_id: turnId, disabled_plugin_ids: ["codex-attachment-manager"] });
    if (change === "compact") f.append("compacted", { replacement_history: [] });
    if (change === "off") f.select(false);
    if (change === "turn") f.append("event_msg", { type: "task_started", turn_id: "next" });
    const input = change === "text" ? [{ ...output, output: "changed" }] : [output];
    const frame = { ...forkRequest, previous_response_id: change === "response" ? "wrong" : "r1", input };
    if (change === "new") frame.client_metadata = { ...frame.client_metadata, turn_id: "next" };
    assert.equal((await b.send(change === "repeat" ? firstRequest : frame)).frame, "fallback", change);
    assert.equal(b.writes.length, 1, change);
  }
});

test("a malformed completion cannot grant a fork another tool step", { timeout: 3000 }, async t => {
  const f = forkFixture(), b = bridge(t, f);
  assert.equal((await b.send(firstRequest)).frame, "input");
  const fallback = once(b.logs, "row");
  b.complete("r1", [tool(1), tool(1)]);
  assert.deepEqual(await fallback, [{ frame: "observe-fallback", reason: "unsupported response" }]);
  assert.equal(b.writes.length, 1);
  assert.equal(f.upgrade().wsReason, "retry-blocked");
});

const deltaFor = n => ({ ...forkRequest, input: [result(n)], previous_response_id: "r" + n });
const commentary = { type: "message", role: "assistant", phase: "commentary",
  content: [{ type: "output_text", text: "private-comment" }] };
const reasoning = { type: "reasoning", id: "item1", summary: [] };
const encode = value => Buffer.from(JSON.stringify(value));
const done = (item, output_index) => ({ type: "response.output_item.done", item, output_index });

test("the entire ordered fork output, including arguments, must match the rollout before a delta", { timeout: 8000 }, async t => {
  const original = [reasoning, commentary, tool(1)];
  const reordered = { call_id: "call-1", arguments: "{}", name: "tool", type: "function_call" };
  for (const [description, rows] of [
    ["key order", [reasoning, commentary, reordered]],
    ["changed argument", [reasoning, commentary, { ...tool(1), arguments: '{"x":1}' }]],
    ["extra commentary", [...original, commentary]],
    ["additional reasoning", [reasoning, ...original]],
    ["missing item", [commentary, tool(1)]],
    ["reordered", [commentary, reasoning, tool(1)]],
    ["changed summary", [{ ...reasoning, summary: ["other"] }, commentary, tool(1)]],
  ]) {
    const f = forkFixture(), b = bridge(t, f);
    assert.equal((await b.send(firstRequest)).frame, "input");
    original.forEach((item, i) => b.server.push(wsFrame(1, encode(done(item, i)), { masked: false })));
    b.complete("r1", original);
    for (const row of [...rows, result(1)]) f.append("response_item", row);
    const valid = description === "key order";
    assert.equal((await b.send(deltaFor(1))).frame, valid ? "input" : "fallback", description);
    assert.equal(b.writes.length, valid ? 2 : 1, description);
  }
});

test("a fork cannot extend contradictory done events, a reused old response ID or binary output", { timeout: 5000 }, async t => {
  for (const mode of ["done", "reused", "binary"]) {
    const f = forkFixture(), b = bridge(t, f);
    assert.equal((await b.send(firstRequest)).frame, "input");
    if (mode === "reused") for (const n of [1, 2]) {
      b.complete("r" + n, [tool(n)]);
      for (const row of [tool(n), result(n)]) f.append("response_item", row);
      assert.equal((await b.send(deltaFor(n))).frame, "input");
    }
    const fallback = once(b.logs, "row");
    if (mode === "done") b.server.push(wsFrame(1, encode(done({ ...tool(1), arguments: '{"x":2}' }, 0)), { masked: false }));
    if (mode === "binary") b.server.push(wsFrame(2, Buffer.from("payload"), { masked: false }));
    else b.complete("r1", [tool(mode === "reused" ? 3 : 1)]);
    assert.deepEqual(await fallback, [{ frame: "observe-fallback", reason: "unsupported response" }]);
    assert.equal(b.writes.length, mode === "reused" ? 3 : 1);
    assert.equal(f.upgrade().wsReason, "retry-blocked");
  }
});

test("a fork rechecks the rollout both while waiting for a result and immediately before forwarding", { timeout: 5000 }, async t => {
  for (const duringWait of [true, false]) {
    const f = forkFixture();
    const turn = new WsTurn({ ...f, ...f.upgrade().attempt });
    t.after(() => turn.close());
    await turn.prepare(encode(firstRequest));
    turn.checkSelection();
    turn.observe(encode({ type: "response.completed", response: { id: "r1", status: "completed", output: [tool(1)] } }));
    f.append("response_item", tool(1));
    if (duringWait) {
      const step = turn.prepare(encode(deltaFor(1)));
      f.append("response_item", commentary);
      f.append("response_item", result(1));
      await assert.rejects(step, /unverified fork results/);
    } else {
      f.append("response_item", result(1));
      await turn.prepare(encode(deltaFor(1)));
      f.append("response_item", commentary);
      assert.throws(() => turn.checkSelection(), /selection changed/);
    }
  }
});
