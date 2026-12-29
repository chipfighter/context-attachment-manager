// Real host formats, disposable profiles. Leave the original file intact
// past the cut to exercise a cached head becoming a shorter frozen prefix.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs, { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import test, { type TestContext } from "node:test";
import { makeReceipt } from "../../plugin/src/core/handoff/receipt.ts";
import { nativeReadBudget, nativeSession, readNativeBatch } from "../../plugin/src/handoff-native.ts";
import { Handoff } from "../../plugin/src/handoff.ts";
import { choose, images, inspect, notes, workspace, type Client } from "./visual-fixtures.ts";

type Row = Record<string, any>;
const lines = (file: string): Row[] => readFileSync(file, "utf8").trimEnd().split("\n").map(s => JSON.parse(s));
const encode = (rows: Row[]) => rows.map(r => JSON.stringify(r) + "\n").join("");

function paginate(client: Client, ...cuts: number[]) {
  const rows = lines(client.file);
  const sizes: number[] = [], paths = [client.file];
  let header = rows[0], parent = client.session, ordinal = 0, start = 1;
  for (const end of [...cuts, rows.length]) {
    const text = encode([header, ...rows.slice(start, end)]);
    const bytes = Buffer.byteLength(text);
    sizes.push(bytes);
    if (start !== 1) writeFileSync(paths.at(-1)!, text);
    if (end === rows.length) break;
    ordinal += 1 + end - start;
    header = { ...rows[0], payload: { ...rows[0].payload,
      history_base: { thread_id: parent, end_byte_offset: bytes, end_ordinal_exclusive: ordinal } } };
    parent = randomUUID();
    paths.push(client.file.replace(/\.jsonl$/, "_" + parent + ".jsonl"));
    start = end;
  }
  return { paths, bytes: sizes.reduce((a, b) => a + b) };
}

function fixture(t: TestContext) {
  const w = workspace(t), client = w.client("codex");
  const read = (budget = nativeReadBudget()) => nativeSession("codex", client.session, w.homes.codex, budget);
  client.ask(choose, images.slice(0, 2));
  client.finish(notes);
  client.ask("另一张", images.slice(2));
  client.finish(notes);
  const rows = lines(client.file);
  rows[0].payload.agent_path = "/root";
  for (const { payload } of rows) if (payload.type === "task_started") {
    payload.turn_attribution = { turn_id: payload.turn_id, root_turn_id: payload.turn_id,
      initiating_agent_path: "/root", turn_trigger: "composer" };
  }
  rows.splice(5, 0, { type: "inter_agent_communication_metadata", payload: { trigger_turn: false } });
  writeFileSync(client.file, encode(rows));
  const prior = read()!;
  assert.ok(prior);
  const { paths, bytes } = paginate(client, 5, rows.length - 2);
  return { paths, bytes, prior, read };
}

test("PNG numbering, plugin state and original file offsets span mid-turn cuts under one budget", t => {
  const { bytes, prior, read } = fixture(t);
  const budget = nativeReadBudget(bytes);
  const view = read(budget)!;
  assert.deepEqual(budget, { files: 3, remaining: 0, exceeded: false });
  assert.notEqual(view.stamp, prior.stamp);
  assert.equal(prior.turns[0].uploads[0].data(), null);
  assert.deepEqual(view.turns.map(r => [r.prompt, r.cam]), [[choose, true], ["另一张", true]]);
  const [a, b, c] = view.turns.flatMap(r => r.uploads);
  assert.deepEqual([a.id, b.id, c.id], ["IMG-001", "IMG-002", "IMG-003"]);
  assert.deepEqual(readNativeBatch([b, a]), [images[1], images[0]]);
  assert.deepEqual(readNativeBatch([c]), [images[2]]);
  assert.equal(readNativeBatch([a, c]), null);
  assert.deepEqual([a.data(), b.data(), c.data()], images);
  const short = nativeReadBudget(bytes - 1);
  assert.equal(read(short), null);
  assert.equal(short.exceeded, true);
  assert.equal(short.files, 0, "reject an oversized chain before consuming a single body");
  const busy = nativeReadBudget();
  busy.files = 31;
  assert.equal(read(busy), null);
  assert.equal(busy.exceeded, true);
});

test("a changed reply invalidates earlier PNGs even if every stat field appears unchanged", t => {
  const { paths, read } = fixture(t);
  const upload = read()!.turns[0].uploads[0];
  const file = paths[2], stat = fs.lstatSync(file, { bigint: true });
  const changed = readFileSync(file, "utf8").replace("蓝色", "黄色");
  assert.equal(BigInt(Buffer.byteLength(changed)), stat.size);
  writeFileSync(file, changed);
  const original = fs.lstatSync;
  const hook = t.mock.method(fs, "lstatSync", (path: fs.PathLike, options: any) =>
    path === file && options?.bigint ? stat : original(path, options));
  syncBuiltinESMExports();
  try {
    assert.equal(upload.data(), null);
    assert.equal(read(), null);
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a changed head or ambiguous branch revokes even synchronous access to an earlier page", t => {
  const { paths, read } = fixture(t);
  const old = read()!.turns[0].uploads[0];
  appendFileSync(paths[2], encode([{ type: "world_state", payload: {} }]));
  assert.equal(readNativeBatch([old]), null);
  const fresh = read()!.turns[0].uploads[0];
  const branch = paths[0].replace(/\.jsonl$/, "_" + randomUUID() + ".jsonl");
  writeFileSync(branch, readFileSync(paths[2]));
  assert.equal(readNativeBatch([fresh]), null);
  assert.equal(fresh.data(), null);
  assert.equal(read(), null);
});

test("only the visible prefix must be complete and explicit ordinals include all preceding headers", t => {
  const { paths, read } = fixture(t);
  appendFileSync(paths[0], '{"incomplete":');
  const rows = lines(paths[2]);
  const start = rows[0].payload.history_base.end_ordinal_exclusive;
  rows.forEach((r, i) => { r.ordinal = start + i; });
  writeFileSync(paths[2], encode(rows));
  assert.ok(read());
  assert.ok(read());
  const next = { type: "world_state", payload: {}, ordinal: start + rows.length + 1 };
  appendFileSync(paths[2], encode([next]));
  assert.equal(read(), null);
  writeFileSync(paths[2], encode(rows).slice(0, -1));
  assert.equal(read(), null);
});

test("only validated page headers may be skipped and later ordinals include them", t => {
  for (const mutate of [
    (rows: Row[]) => rows[0].payload.history_base.end_ordinal_exclusive--,
    (rows: Row[]) => rows[0].payload.history_base.end_byte_offset--,
    (rows: Row[]) => rows[0].payload.history_base.thread_id = randomUUID(),
    (rows: Row[]) => rows[0].payload.creator_account_id = randomUUID(),
    (rows: Row[]) => rows[0].payload.forked_from_id = randomUUID(),
    (rows: Row[]) => rows.push(rows[0]),
    (rows: Row[]) => rows.push({ type: "unknown", payload: {} }),
    (rows: Row[]) => rows.push({ type: "inter_agent_communication_metadata", payload: { trigger_turn: "yes" } }),
    (rows: Row[]) => rows.push({ type: "inter_agent_communication_metadata", thread_id: randomUUID(), payload: { trigger_turn: true } }),
  ]) {
    const { paths, read } = fixture(t);
    const rows = lines(paths[2]);
    mutate(rows);
    writeFileSync(paths[2], encode(rows));
    assert.equal(read(), null, String(mutate));
  }
});

test("an agent or non-composer trigger cannot start a PNG handoff", t => {
  for (const change of [{ initiating_agent_path: "/root/helper" }, { parent_turn_id: randomUUID() },
    { turn_trigger: "composer_predictions" }, { turn_trigger: "edit_user_message" }, { turn_trigger: "resume_interrupted_task" }]) {
    const w = workspace(t), client = w.client("codex");
    client.ask(choose, images);
    const rows = lines(client.file);
    rows[1].payload.turn_attribution = change;
    writeFileSync(client.file, encode(rows));
    paginate(client, 2);
    assert.equal(nativeSession("codex", client.session, w.homes.codex), null);
  }
});

test("a Codex upload paginated before completion can be fetched from Claude with the matching receipt", async t => {
  const w = workspace(t), source = w.client("codex"), target = w.client("claude");
  source.ask(choose, images);
  assert.equal(await new Handoff(w.root, w.homes).prepare(source.peer, source.json), null);
  source.finish(notes);
  paginate(source, 4, 6);
  const engine = new Handoff(w.root, w.homes);
  target.ask(inspect);
  engine.event({ session: target.session, event: "prompt", promptId: target.turn });
  const offer = await engine.prepare(target.peer, target.json);
  assert.ok(offer);
  offer.delivered?.();
  const ids = offer.brief.match(/REF-[0-9a-f]{24}/g)!;
  assert.equal(ids.length, 3);
  const take = [ids[2], ids[0]], id = "call_1";
  const marker = makeReceipt(w.root, "claude", target.session, target.turn, take, id)!;
  assert.equal(offer.take(marker, "wrong"), null);
  assert.deepEqual(offer.take(marker, id, take)?.map(i => i.data), [images[2], images[0]]);
});

test("a Codex receipt on a continuation page must match the tool call of the original task", async t => {
  const w = workspace(t), source = w.client("claude"), target = w.client("codex");
  const engine = new Handoff(w.root, w.homes);
  source.ask(choose, images);
  engine.event({ session: source.session, event: "prompt", promptId: source.turn });
  assert.equal(await engine.prepare(source.peer, source.json), null);
  source.finish(notes);
  target.ask(inspect);
  const offer = await engine.prepare(target.peer, target.json);
  assert.ok(offer);
  offer.delivered?.();
  const ids = offer.brief.match(/REF-[0-9a-f]{24}/g)!;
  const marker = makeReceipt(w.root, "codex", target.session, target.turn, ids, "ctc_1")!;
  target.add({ type: "custom_tool_call", name: "exec", call_id: "call_1", id: "ctc_1", input: "cam_view_image" });
  paginate(target, 5, 6);
  const active = await engine.prepare(target.peer, target.json);
  assert.ok(active);
  assert.equal(active.take(marker, "wrong", ids), null);
  assert.deepEqual(active.take(marker, "call_1", ids)?.map(i => i.data), images);
});
