// Only the worker may admit a large chain or buffer a long compacted row.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs, { appendFileSync, mkdirSync, mkdtempDisposableSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { isMainThread, Worker, workerData } from "node:worker_threads";

const temp = isMainThread ? mkdtempDisposableSync(join(tmpdir(), "cam-ws-page-")) : undefined;
const home = temp?.path ?? workerData.home;
if (temp) after(() => temp.remove());
Object.assign(process.env, { HOME: home, USERPROFILE: home, CAM_DATA_DIR: join(home, "data"),
  CODEX_HOME: join(home, "codex"), CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1" });
const { ForkNeedsWorker, readSocketFork, readVerifiedThreadHistory, withHistoryCache, checkForkWitness } =
  await import("../plugin/src/adapters/codex/thread-index.ts");
const { verifyFork } = await import("../plugin/src/adapters/codex/ws-fork.ts");
const { knownImageDigest } = await import("../plugin/src/core/images.ts");

const MiB = 1024 ** 2;
const row = (type, payload) => JSON.stringify({ type, payload }) + "\n";
function fixture() {
  const dir = join(home, randomUUID(), "sessions");
  mkdirSync(dir, { recursive: true });
  const parent = randomUUID(), child = randomUUID(), turn_id = randomUUID();
  const file = id => join(dir, "rollout-2026-01-02T00-00-00-" + id + ".jsonl");
  const a = file(parent), b = file(child);
  writeFileSync(a, row("session_meta", { id: parent, source: "cli" }));
  function fork(end_ordinal_exclusive = 1) {
    const history_base = { thread_id: parent, end_byte_offset: statSync(a).size, end_ordinal_exclusive };
    writeFileSync(b, row("session_meta", { id: child, source: "cli", forked_from_id: parent, history_base }) +
      row("event_msg", { type: "task_started", turn_id }) +
      row("turn_context", { turn_id, disabled_plugin_ids: [] }));
  }
  return { dir, parent, child, turn_id, a, b, fork, file, read: () => readSocketFork(dir, child, parent, "worker") };
}

function rotation(suffix, { parentPage = false, open = false, adjust = {}, reuse = false } = {}) {
  const f = fixture();
  const owner = parentPage ? f.parent : f.child, page = parentPage ? f.a : f.b;
  if (!parentPage) {
    f.fork();
    if (!open) appendFileSync(page, row("event_msg", { type: "task_complete", turn_id: f.turn_id }));
  }
  const ordinal = parentPage ? 1 : open ? 4 : 5;
  const history_base = { thread_id: owner, end_ordinal_exclusive: ordinal, end_byte_offset: statSync(page).size, ...adjust };
  const segment = randomUUID();
  const next = f.file(owner + "_" + segment);
  const timestamp = "2026-01-02T00:00:00Z";
  for (const [type, payload, time = timestamp] of suffix)
    appendFileSync(page, JSON.stringify({ timestamp: time, type, payload }) + "\n");
  writeFileSync(next, JSON.stringify({ timestamp: "2026-01-02T00:01:00Z", type: "session_meta", ordinal,
    payload: { id: owner, source: "cli", history_base } }) + "\n");
  if (parentPage) writeFileSync(f.b, row("session_meta", { id: f.child, source: "cli", forked_from_id: f.parent,
    history_base: { thread_id: segment, end_ordinal_exclusive: 2, end_byte_offset: statSync(next).size } }));
  if (reuse) appendFileSync(next, row("event_msg", { type: "task_started", turn_id: "abandoned" }));
  const observation = { compactedReplay: true };
  return { ...f, page, observation, socket: () => withHistoryCache(f.read, undefined, observation) };
}

function checkRotations() {
  const event = (type, extra) => ["event_msg", { type, ...extra }];
  const start = event("task_started", { turn_id: "abandoned" });
  const context = ["turn_context", { turn_id: "abandoned", disabled_plugin_ids: [] }];
  const stop = event("turn_aborted", { turn_id: "abandoned" });
  const state = { type: "function_call_output", namespace: "agent", name: "mcp_app_sessions", output: "ok", id: "a" };
  const complete = [start, ["world_state", {}], context,
    ["response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "ask" }] }],
    event("item_completed", { item: { type: "UserMessage", content: [{ type: "text", text: "ask", text_elements: [] }] } }),
    ["response_item", state], ["response_item", { type: "configuration_update", reasoning: { effort: "high" } }],
    ["response_item", { type: "reasoning", summary: [], encrypted_content: "opaque" }], event("token_count"), stop];
  const two = [...complete, event("thread_settings_applied"), event("task_started", { turn_id: "two" }),
    ["turn_context", { turn_id: "two", disabled_plugin_ids: [] }], event("turn_aborted", { turn_id: "two" })];
  for (const parentPage of [false, true]) {
    const f = rotation(two, { parentPage });
    assert.throws(() => readSocketFork(f.dir, f.child, f.parent), /boundary/);
    assert.throws(f.read, /boundary/); // HTTP uses the worker too.
    const visible = f.socket();
    assert.equal(visible.length, parentPage ? 3 : 6);
    assert.equal(f.socket().at(-1), visible.at(-1));
    checkForkWitness(f.dir, f.child, f.parent, f.observation.witness);
    const modified = fs.readFileSync(f.page, "utf8").replace('"ask"', '"new"');
    writeFileSync(f.page, modified + row("event_msg", { type: "token_count" }));
    assert.throws(() => checkForkWitness(f.dir, f.child, f.parent, f.observation.witness), /changed/);
    assert.throws(f.socket, /prefix changed/);
  }
  for (const extra of [
    ["compacted", { replacement_history: [] }],
    ["response_item", { type: "function_call", name: "work", call_id: "x" }],
    ["response_item", { type: "message", role: "developer", content: [{ type: "input_text", text: "<tools>changed" }] }],
    ["response_item", { ...state, call_id: "x" }], ["response_item", { ...state, name: "different" }],
    ["response_item", { type: "message", role: "user", content: [{ type: "input_image", image_url: "url" }] }],
    event("item_completed", { item: { type: "UserMessage", content: [{ type: "image", image_url: "url" }] } }),
    event("token_count", { turn_id: "foreign" }), event("task_complete"), start, event("thread_settings_applied"),
    [...event("token_count"), "2026-01-02T00:02:00Z"], event("token_count", { text: "x".repeat(65536) }),
  ]) assert.throws(rotation([start, context, extra, stop]).socket, /boundary/);
  for (const bad of [
    [start, stop], [start, context], [context, stop], [start, context, event("turn_aborted", { turn_id: "other" })],
    [start, ["turn_context", { turn_id: "abandoned", disabled_plugin_ids: ["codex-attachment-manager"] }], stop],
    [start, context, ...Array(30).fill(event("token_count")), stop], [...complete, ...complete],
  ]) assert.throws(rotation(bad).socket, /boundary/);
  assert.throws(rotation(complete, { open: true }).socket, /boundary/);
  assert.throws(rotation(complete, { adjust: { end_byte_offset: 2 } }).socket, /boundary/);
  assert.throws(rotation(complete, { adjust: { end_ordinal_exclusive: 2 } }).socket, /ordinal/);
  assert.throws(rotation(complete, { reuse: true }).socket, /reused/);
}

if (isMainThread) {
  test("scheduling counts all child pages without allocating or scanning their reported GiB", () => {
    const { dir, parent, child, b, fork, file } = fixture();
    fork();
    const next = file(child + "_" + randomUUID());
    writeFileSync(next, "");
    const read = () => readSocketFork(dir, child, parent);
    const original = fs.lstatSync;
    let size = 720 * MiB;
    fs.lstatSync = (path, ...args) => {
      const stat = original(path, ...args);
      if (path === b || path === next) stat.size = size;
      return stat;
    };
    syncBuiltinESMExports();
    try {
      assert.throws(read, ForkNeedsWorker);
      size = 1024 * MiB + 1;
      assert.throws(read, error => !(error instanceof ForkNeedsWorker) && /large fork/.test(error.message));
    } finally { fs.lstatSync = original; syncBuiltinESMExports(); }
  });

  test("worker binds long replacement media to its original page and rejects oversized non-media", async () => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { home }, resourceLimits: { maxOldGenerationSizeMb: 384 },
    });
    assert.deepEqual(await once(worker, "exit"), [0]);
  });
} else {
  checkRotations();
  // An archived parent may continue beyond a fork. The later page is
  // never a source of images, grant changes or tool results for the child.
  for (const change of ["valid","wrong owner","earlier ordinal","earlier offset","jump"]) {
    const f=fixture();
    f.fork();
    const first=statSync(f.a).size;
    appendFileSync(f.a,row("event_msg",{type:"token_count"}));
    const dir=join(f.dir,"..","archived_sessions");
    mkdirSync(dir);
    const later=join(dir,"rollout-2026-01-02T00-01-00-"+f.parent+"_"+randomUUID()+".jsonl");
    const end=statSync(f.a).size;
    fs.renameSync(f.a,join(dir,"rollout-2026-01-02T00-00-00-"+f.parent+".jsonl"));
    const history_base={thread_id:f.parent,end_ordinal_exclusive:change==="earlier ordinal"?1:2,
      end_byte_offset:change==="earlier offset"?first:change==="jump"?end+1:end};
    writeFileSync(later,JSON.stringify({ordinal:history_base.end_ordinal_exclusive,type:"session_meta",
      payload:{id:change==="wrong owner"?f.child:f.parent,source:"cli",history_base}})+"\n"+"unrelated data");
    const evidence={compactedReplay:true};
    const run=()=>withHistoryCache(f.read,undefined,evidence);
    if (change!=="valid") { assert.throws(run,/parent/);continue; }
    assert.equal(run().length,4);
    checkForkWitness(f.dir,f.child,f.parent,evidence.witness);
    appendFileSync(later,"moved");
    assert.throws(()=>checkForkWitness(f.dir,f.child,f.parent,evidence.witness),/changed/);
  }
  const usage = fixture();
  usage.fork();
  const original = [
    { type: "event_msg", payload: { type: "item_completed", item: { text: "original" } } },
    { type: "event_msg", payload: { type: "token_count", info: { count: 10 } } },
    { type: "token_usage_record", payload: { usage: 10 } },
  ];
  const timestamp = "2026-01-02T00:00:00Z";
  for (const item of original) appendFileSync(usage.b, JSON.stringify({ timestamp, ...item }) + "\n");
  const events = usage.read().slice(-3);
  assert.deepEqual(events.map(r => r.payload), [{ type: "item_completed" }, { type: "token_count" }, {}]);
  const regular = readVerifiedThreadHistory(usage.dir, usage.child).slice(-3);
  assert.deepEqual(regular.map(r => r.payload), original.map(r => r.payload));
  for (const [i, event] of events.entries()) {
    assert.equal(event.type, original[i].type);
    assert.equal(event.timestamp, timestamp);
    assert.equal(event.offset, regular[i].offset);
  }
  // A discarded field still participates in the prefix and JSON proof.
  const changed = fs.readFileSync(usage.b, "utf8").replace("original", "modified");
  writeFileSync(usage.b, changed + row("event_msg", { type: "token_count" }));
  assert.throws(usage.read, /prefix changed/);
  const duplicate = fixture();
  duplicate.fork();
  appendFileSync(duplicate.b, '{"type":"token_usage_record","payload":{"usage":1,"usage":2}}\n');
  assert.throws(duplicate.read, /invalid fork/);

  const chunk = Buffer.alloc(MiB, 65);
  const f = fixture();
  const { dir, parent, child, turn_id } = f;
  const prefix = '{"type":"compacted","payload":{"message":"保留","replacement_history":[{"type":"message",' +
    '"role":"user","content":[{"type":"input_image","image_url":"data:image/jpeg;base64,';
  const suffix = '"}]}]}}\n';
  appendFileSync(f.a, prefix);
  const digest = createHash("sha256");
  for (let i = 0; i < 25; i++) { appendFileSync(f.a, chunk); digest.update(chunk); }
  appendFileSync(f.a, suffix);
  f.fork(2);
  appendFileSync(f.a, "excluded tail");
  const evidence = {};
  const header = { thread_id: child, forked_from_thread_id: parent, turn_id };
  const proof = withHistoryCache(() => verifyFork(dir, child, parent, header, "worker"), undefined, evidence);
  checkForkWitness(dir, child, parent, evidence.witness);
  const rows = proof.read();
  assert.equal(rows.length, 5);
  assert.equal(rows[1].payload.message, "保留");
  const image = rows[1].payload.replacement_history[0].content[0];
  assert.equal(typeof Object.getOwnPropertyDescriptor(image, "image_url").get, "function");
  assert.equal(knownImageDigest(image).contentId, digest.digest("hex"));
  assert.equal(image.image_url.length, "data:image/jpeg;base64,".length + 25 * MiB);
  assert.ok(proof.history(rows, turn_id));
  appendFileSync(f.b, row("turn_context", { turn_id, disabled_plugin_ids: ["codex-attachment-manager@local"] }));
  assert.throws(() => checkForkWitness(dir, child, parent, evidence.witness), /changed/);
  assert.equal(proof.history(proof.read(), turn_id), false);

  for (const [start, reason] of [
    [prefix.replace('"type":"compacted"', '"type":"event_msg","nested":{"type":"compacted"}'), /long fork/],
    [prefix.replace('"image_url"', '"text"'), /long fork/],
    [prefix.replace('"image_url"', '"type":"input_image","image_url"'), /invalid fork/],
  ]) {
    const bad = fixture();
    bad.fork();
    appendFileSync(bad.b, start);
    for (let i = 0; i < 17; i++) appendFileSync(bad.b, chunk);
    appendFileSync(bad.b, suffix);
    assert.throws(bad.read, reason);
  }
  const tail = fixture();
  tail.fork();
  appendFileSync(tail.b, prefix);
  truncateSync(tail.b, 49 * MiB);
  assert.throws(tail.read, /long fork/);
}
