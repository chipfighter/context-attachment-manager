// Synthetic local rollouts. The larger limit must be unreachable from the main thread.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs, { appendFileSync, mkdirSync, mkdtempDisposableSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { isMainThread, Worker, workerData } from "node:worker_threads";

const temporary = isMainThread ? mkdtempDisposableSync(join(tmpdir(),"cam-proof-")) : undefined;
const home = temporary?.path ?? workerData.home;
if (temporary) after(() => temporary.remove());
Object.assign(process.env, { HOME: home, USERPROFILE: home, CAM_DATA_DIR: join(home,"data"),
  CODEX_HOME: join(home,"codex"), CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1" });
const { ForkNeedsWorker, readSocketFork, withHistoryCache, loadVerifiedThreadIndex, verifiedImages,
  sessionMetaOf, knownForkForStats } = await import("../plugin/src/adapters/codex/thread-index.ts");
const { verifyFork, forkInput } = await import("../plugin/src/adapters/codex/ws-fork.ts");
const { ActiveRollout } = await import("../plugin/src/adapters/codex/active-rollout.ts");
const { ForkChannel } = await import("../plugin/src/adapters/codex/fork-channel.ts");
const { writeSelection } = await import("../plugin/src/core/selection.ts");
const { WsTurn } = await import("../plugin/src/adapters/codex/ws.ts");
const { wsUpgrade } = await import("../plugin/src/adapters/codex/ws-input.ts");

const MiB = 1024 ** 2;
const line = (type, payload) => JSON.stringify({ type, payload }) + "\n";
const context = (turn_id, disabled_plugin_ids = []) => line("turn_context", { turn_id, disabled_plugin_ids });
const photo = bytes => ({ type: "message", role: "user", content: [
  { type: "input_image", image_url: "data:image/jpeg;base64," + "A".repeat(bytes) },
] });
const token = line("event_msg", { type: "token_count" });

function fixture() {
  const dir = join(home, randomUUID(), "sessions");
  mkdirSync(dir, { recursive: true });
  const parent = randomUUID(), child = randomUUID(), turn = randomUUID();
  const path = id => join(dir, "rollout-2026-01-02T00-00-00-" + id + ".jsonl");
  const a = path(parent), b = path(child);
  writeFileSync(a, line("session_meta", { id: parent, source: "cli", creator_user_id: "owner" }));
  const header = { thread_id: child, turn_id: turn, forked_from_thread_id: parent };
  const fork = (count, cut = {}, extra = {}) => {
    const history_base = { thread_id: parent, end_ordinal_exclusive: count,
      end_byte_offset: statSync(a).size, ...cut };
    const body = line("session_meta", { id: child, source: "cli", creator_user_id: "owner",
      forked_from_id: parent, history_base, ...extra }) +
      line("event_msg", { type: "task_started", turn_id: turn }) + context(turn);
    writeFileSync(b, body);
    return body;
  };
  const read = () => readSocketFork(dir, child, parent, "worker");
  const verify = () => verifyFork(dir, child, parent, header, "worker");
  return { dir, parent, child, turn, a, b, fork, header, read, verify };
}

if (isMainThread) {
  test("image alphabet and optional padding match the original verifier", async () => {
    const {validImageBase64}=await import("../plugin/src/core/images.ts");
    const check=value=>assert.equal(validImageBase64(value), value.length%4!==1 &&
      (!value.endsWith("=") || value.length%4===0) && /^[A-Za-z0-9+/]+={0,2}$/.test(value));
    for(const suffix of ["","=","==","===","=A","\r\n","🍂","\u0141","\ud800"]) {
      for(let size=0;size<12;size++) check("A".repeat(size)+suffix);
    }
    for(let i=0;i<256;i++) for(const offset of [0,1,7,11])
      check("A".repeat(offset)+String.fromCharCode(i)+"Z".repeat(11-offset));
    check("AZaz09+/".repeat(65536));
    check("A".repeat(65535)+"_");
  });
  test("large prewarm rejects uncompressed history before upgrade and binds each confirmed send", async () => {
    const {dir:sessionsDir,child:threadId,parent,turn,a,b,fork} = fixture();
    const dir=join(sessionsDir,"selection");
    const select=auto=>writeSelection({threadId,unchecked:{},auto,autoSince:new Date(0).toISOString()},dir);
    select(true);
    appendFileSync(a,line("event_msg",{type:"task_started",turn_id:"old"})+context("old")+
      line("response_item",{...photo(256*1024),id:"upload"})+line("event_msg",{type:"task_complete",turn_id:"old"}));
    fork(5);
    const info=turn_id=>({thread_id:threadId,turn_id,forked_from_thread_id:parent,
      history_initialization:"warm_fork",request_kind:turn_id?"turn":"prewarm"});
    const channel=()=>new ForkChannel({threadId,parent,sessionsDir,dir,header:info(""),multiTurn:true});
    const unsupported=channel();
    await assert.rejects(unsupported.open());
    unsupported.close();
    const marker={type:"compaction",id:"c",encrypted_content:"test"};
    appendFileSync(a,line("compacted",{replacement_history:[marker]}));
    fork(6);
    const ask={type:"message",role:"user",id:"prompt",content:[{type:"input_text",text:"next"}]};
    appendFileSync(b,line("response_item",ask));
    const first=channel();
    await first.open();
    const ws=new WsTurn({threadId,sessionsDir,dir,workerFork:first,native:false});
    const body=Buffer.from(JSON.stringify({type:"response.create", model:"offline", input:[marker,ask],
      client_metadata:{thread_id:threadId,turn_id:turn,"x-codex-turn-metadata":JSON.stringify(info(turn))}}));
    try {
      const sent=await ws.prepare(body);
      assert.equal(sent.stats.wireImages,0);
      assert.match(sent.data.toString(),/IMG-001/);
      const checking=ws.checkSelection();
      // Delay processing of the worker's reply until after revocation.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
      appendFileSync(b,context(turn,["codex-attachment-manager@local"]));
      await assert.rejects(checking);
    } finally { ws.close(); }
    fork(6);
    appendFileSync(b,line("response_item",ask));
    const second=channel();
    await second.open();
    const changed=new WsTurn({threadId,sessionsDir,dir,workerFork:second,native:false});
    try {
      await changed.prepare(body);
      select(false);
      await assert.rejects(changed.checkSelection());
    } finally { changed.close(); }
  });

  test("the size gate never expands legacy or explicitly limited upgrades", async t => {
    const {dir:sessionsDir,child:threadId,parent,b,fork}=fixture();
    fork(1);
    truncateSync(b,25*MiB);
    const dir=join(sessionsDir,"selection");
    writeSelection({threadId,unchecked:{},auto:true,autoSince:new Date(0).toISOString()},dir);
    const identity={threadId,forkedFrom:parent};
    const upgrade=(warm,allowLargeFork)=>wsUpgrade({method:"GET",headers:{upgrade:"websocket",
      "sec-websocket-key":"key","sec-websocket-version":"13","x-codex-turn-metadata":JSON.stringify({
        thread_id:threadId,forked_from_thread_id:parent,history_initialization:"warm_fork",
        request_kind:warm?"prewarm":"turn",turn_id:warm?"":"one"})}},identity,
      {official:true,dir,sessionsDir,allowFork:true,allowForkPrewarm:true,allowLargeFork,
        recovering:()=>false,open:()=>({fallback(){}})});
    const old=process.env.CAM_MAX_BODY_MIB;
    t.after(()=>{if(old===undefined)delete process.env.CAM_MAX_BODY_MIB;else process.env.CAM_MAX_BODY_MIB=old;});
    delete process.env.CAM_MAX_BODY_MIB;
    assert.ok(!upgrade(false,true).attempt);
    assert.ok(!upgrade(true,false).attempt);
    const admitted=upgrade(true,true).attempt.workerFork;
    const opening=admitted.open();
    admitted.close();
    await assert.rejects(opening);
    process.env.CAM_MAX_BODY_MIB="256";
    assert.ok(!upgrade(true,true).attempt);
  });

  test("only a worker may scan a large fork, and the stable parent is not reopened on reconnect", async () => {
    const { dir, child, parent, a, b, turn, header, fork } = fixture();
    const item = line("response_item", photo(MiB));
    for (let i = 0; i < 24; i++) appendFileSync(a, item);
    fork(25);
    assert.throws(() => verifyFork(dir, child, parent, header), ForkNeedsWorker);
    assert.throws(() => verifyFork(dir, child, parent, header, "worker"), /worker required/);
    fork(undefined);
    assert.throws(() => readSocketFork(dir, child, parent), e => !(e instanceof ForkNeedsWorker));
    fork(25);
    const worker = new Worker(new URL(import.meta.url), { workerData: { home, dir, child, parent, a, b, turn, header } });
    assert.deepEqual(await once(worker,"exit"), [0]);
  });

  test("a same-stamp cache hit reopens an idle lease only for checks on a standalone active page", () => {
    const { dir, child, parent, a, fork } = fixture();
    appendFileSync(a, line("response_item", photo(4 * MiB)));
    const load = () => loadVerifiedThreadIndex(dir, parent);
    const index = load();
    const active = new ActiveRollout();
    try {
      withHistoryCache(() => {
        load();
        assert.equal(active.forCheck(a), undefined);
        assert.ok(verifiedImages(index).data(index.images[0]));
        assert.equal(active.forCheck(a), undefined);
        assert.ok(verifiedImages(index).available(index.images[0]));
        assert.equal(typeof active.forCheck(a), "number");
      }, active);
    } finally { active.close(); }
    const second = new ActiveRollout();
    try {
      withHistoryCache(() => {
        load();
        assert.equal(sessionMetaOf(dir, parent).id, parent);
        assert.equal(typeof second.forCheck(a), "number");
      }, second);
    } finally { second.close(); }
    fork(2);
    const third = new ActiveRollout();
    try {
      withHistoryCache(() => {
        const inherited = loadVerifiedThreadIndex(dir, child);
        assert.ok(knownForkForStats(child,parent));
        assert.ok(!knownForkForStats(parent,child));
        assert.ok(!knownForkForStats(child,randomUUID()));
        assert.ok(verifiedImages(inherited).available(inherited.images[0]));
        assert.equal(third.forCheck(a), undefined);
      }, third);
    } finally { third.close(); }
  });
} else {
  const { dir, child, parent, a, b, turn, header } = workerData;
  const bind = () => verifyFork(dir, child, parent, header, "worker");
  const open = fs.openSync;
  let opens = 0;
  fs.openSync = (path, ...args) => { if (path === a) opens++; return open(path, ...args); };
  syncBuiltinESMExports();
  try {
    const proof = bind();
    const rows = proof.read();
    assert.ok(proof.history(rows, turn));
    assert.equal(rows.length, 28);
    assert.ok(forkInput([photo(MiB)], [rows[1].payload]));
    assert.ok(!forkInput([photo(1024)], [rows[1].payload]));
    assert.equal(bind().read()[1], rows[1]);
    assert.equal(opens, 1);
    appendFileSync(a, "never parse this tail");
    appendFileSync(b, token);
    assert.ok(proof.history(proof.read(), turn));
    assert.ok(opens <= 2); // One prefix hash, no second scan or tail read.
    const before = opens;
    appendFileSync(b, context(turn, ["codex-attachment-manager@local"]));
    assert.equal(proof.history(proof.read(), turn), false);
    assert.equal(opens, before);
  } finally { fs.openSync = open; syncBuiltinESMExports(); }

  const legacy = fixture(), wrongOrdinal = fixture(), other = fixture();
  legacy.fork(undefined);
  assert.throws(legacy.read, /cut/);
  wrongOrdinal.fork(2);
  assert.throws(wrongOrdinal.read, /boundary/);
  other.fork(1, {}, { creator_user_id: "other" });
  assert.equal(other.verify(), undefined);
  const f = fixture();
  const initial = f.fork(1);
  const proof = f.verify();
  writeFileSync(f.b, initial.replace("task_started", "task_aborted") + token);
  assert.throws(proof.read, /prefix changed/);
  const duplicate = fixture(), dense = fixture(), long = fixture(), heavy = fixture();
  duplicate.fork(1);
  appendFileSync(duplicate.b, '{"type":"event_msg","payload":{"type":"a","type":"b"}}\n');
  assert.throws(duplicate.read, /invalid fork/);
  dense.fork(1);
  appendFileSync(dense.b, line("event_msg", { type: "token_count", dense: Array(65537).fill(1) }));
  assert.throws(dense.read, /complex fork/);
  long.fork(1);
  truncateSync(long.b, 17 * MiB);
  assert.throws(long.read, /long fork/);
  heavy.fork(1);
  const many = line("response_item", { type: "message", text: "x".repeat(3000) }).repeat(512);
  for (let i = 0; i < 11; ++i) appendFileSync(heavy.b, many);
  assert.throws(heavy.read, /large fork index/);
}
