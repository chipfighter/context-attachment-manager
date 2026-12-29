import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs, { appendFileSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { codexProject } from "../../plugin/src/adapters/codex/media-scope.ts";
import { codexReview } from "../../plugin/src/adapters/codex/review-source.ts";
import { nativeReadBudget } from "../../plugin/src/core/handoff/native.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { ProjectStore } from "../../plugin/src/core/project/store.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { Reviews } from "../../plugin/src/review.ts";
import { images, workspace, type Client } from "./visual-fixtures.ts";

const lines = (c: Client) => readFileSync(c.file, "utf8").trimEnd().split("\n");
const encode = (rows: string[]) => rows.join("\n") + "\n";
const notice = JSON.stringify({ type: "inter_agent_communication_metadata", payload: { trigger_turn: false } });

function split(c: Client, parts: string[][]) {
  const original = JSON.parse(parts[0][0]);
  let parent = c.session, end = 0, ordinal = 0;
  return parts.map((rows, i) => {
    const id = i ? randomUUID() : c.session;
    const file = i ? c.file.replace(".jsonl", "_" + id + ".jsonl") : c.file;
    const history_base = { thread_id: parent, end_byte_offset: end, end_ordinal_exclusive: ordinal };
    const header = JSON.stringify({ ...original, ordinal, payload: { ...original.payload, history_base } });
    const page = i ? [header, ...rows] : rows;
    const data = encode(page);
    // A parent's private tail must never enter the timeline or the byte budget.
    writeFileSync(file, data + (i === parts.length - 1 ? "" : '{"type":"event_msg"'));
    parent = id;
    end = Buffer.byteLength(data);
    ordinal += page.length;
    return { file, data, size: end, header };
  });
}

function fixture(t: TestContext) {
  const w = workspace(t), c = w.client("codex");
  const read = (budget?: ReturnType<typeof nativeReadBudget>) => codexReview(w.homes.codex, c.session, w.root, budget);
  c.ask("第一版", [images[0]]);
  c.add({ type: "image_generation_call", result: images[1], status: "completed" });
  c.finish();
  c.ask("第二版", [images[2]]);
  const prior = read()!; // Warm a longer, unsegmented snapshot before applying the cuts.
  const all = lines(c);
  const pages = split(c, [[...all.slice(0, 5), notice], all.slice(5, -2), all.slice(-2)]);
  return { w, c, read, pages, prior };
}

test("review keeps witnesses, original PNG offsets and numbering across three effective prefixes", t => {
  const { w, c, read, pages, prior } = fixture(t);
  assert.equal(prior.turns[0].pictures[0].data!(), null);
  const bytes = pages.reduce((n, p) => n + p.size, 0);
  const budget = nativeReadBudget(bytes);
  const view = read(budget)!;
  assert.deepEqual(budget, { remaining: 0, files: 3, exceeded: false });
  assert.deepEqual(view.turns.map(r => [r.prompt, r.complete]), [["第一版", true], ["第二版", false]]);
  const [a, b] = view.turns;
  const pictures = [...a.pictures, ...a.outputs!, ...b.pictures];
  assert.deepEqual(pictures.map(p => p.id), ["IMG-001", "IMG-002", "IMG-003"]);
  assert.deepEqual(pictures.map(p => p.data!()), images);
  for (const small of [nativeReadBudget(bytes - 1), { ...nativeReadBudget(bytes), files: 31 }]) {
    assert.equal(read(small), null);
    assert.ok(small.exceeded);
  }
  writeSelection({ threadId: c.session, unchecked: {}, auto: false }, selectionDirOf(w.root));
  assert.equal(read(), null);
  assert.deepEqual(pictures.map(p => p.data!()), [null, null, null]);
});

test("review rechecks other pages on every PNG read, including cached equal-length edits and truncation", t => {
  const { read, pages: [base, middle, head] } = fixture(t);
  const stale = read()!;
  const prior = fs.lstatSync(middle.file, { bigint: true });
  writeFileSync(middle.file, readFileSync(middle.file, "utf8").replace("第一版", "第三版"));
  // Even an old view on a filesystem with tied timestamps must hash
  // the other pages again before returning a byte from the current one.
  const lstat = fs.lstatSync;
  const hook = t.mock.method(fs, "lstatSync", (path: fs.PathLike, options: any) =>
    path === middle.file && options?.bigint ? prior : lstat(path, options));
  syncBuiltinESMExports();
  try {
    assert.equal(stale.turns[1].pictures[0].data!(), null);
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(read(), null, "a changed user witness cannot confirm the previous upload");
  writeFileSync(base.file, base.data.replace("第一版", "第三版"));
  const next = read()!;
  assert.equal(next.turns[0].prompt, "第三版");
  assert.notEqual(next.stamp, stale.stamp);
  assert.equal(next.turns[0].pictures[0].data!(), images[0]);
  truncateSync(head.file, head.size - 1);
  assert.equal(next.turns[0].pictures[0].data!(), null);
  assert.equal(read(), null);
  writeFileSync(head.file, head.data);
  const restored = read()!;
  truncateSync(base.file, base.size - 1);
  assert.equal(restored.turns[1].pictures[0].data!(), null);
  assert.equal(read(), null);
});

test("review consumes only verified page headers and counts filtered records in cumulative ordinals", t => {
  const { read, pages: [, middle, head] } = fixture(t);
  assert.ok(read());
  const { history_base } = JSON.parse(head.header).payload;
  for (const override of [{ history_base: { ...history_base, end_ordinal_exclusive: history_base.end_ordinal_exclusive - 1 } },
      { creator_account_id: randomUUID() }, { agent_path: "/root/child" }]) {
    const meta = JSON.parse(head.header);
    Object.assign(meta.payload, override);
    meta.ordinal = meta.payload.history_base.end_ordinal_exclusive;
    writeFileSync(head.file, head.data.replace(head.header, JSON.stringify(meta)));
    assert.equal(read(), null);
  }
  writeFileSync(head.file, head.data);
  appendFileSync(head.file, notice.replace("false", '"false"') + "\n");
  assert.equal(read(), null);
  writeFileSync(head.file, head.data);
  assert.ok(read());
  const duplicate = JSON.parse(middle.header);
  delete duplicate.ordinal;
  appendFileSync(head.file, JSON.stringify(duplicate) + "\n");
  assert.equal(read(), null);
});

test("a byte-only cut cannot reuse a cached continuation after its absolute row numbers shift", t => {
  const w = workspace(t), c = w.client("codex");
  c.ask("第一版", images);
  const all = lines(c), parent = [...all.slice(0, -1), notice, notice];
  const witness = JSON.stringify({ ...JSON.parse(all.at(-1)!), ordinal: parent.length + 1 });
  const [base, head] = split(c, [parent, [witness]]);
  const meta = JSON.parse(head.header);
  delete meta.ordinal;
  delete meta.payload.history_base.end_ordinal_exclusive;
  writeFileSync(head.file, encode([JSON.stringify(meta), witness]));
  const read = () => codexReview(w.homes.codex, c.session, w.root);
  assert.ok(read());
  const merged = notice.padEnd(2 * notice.length + 1);
  writeFileSync(base.file, encode([...all.slice(0, -1), merged]));
  assert.equal(fs.statSync(base.file).size, base.size);
  assert.equal(read(), null);
});

test("a segmented Codex selection is recalled locally and only its authorized PNG is shared", async t => {
  const w = workspace(t), author = w.client("codex");
  for (const [key, value] of Object.entries({ CAM_DATA_DIR: w.root, CODEX_HOME: w.homes.codex })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const reviews = new Reviews(w.root, w.homes, Date.now, () => true);
  const ask = (c: Client) => reviews.prepare(c.peer, c.turn, c.json, false, 64 * 1024);
  using admin = new ProjectStore(w.root, w.project, true);
  author.ask("登录页选第二张，标题缩小，按钮改蓝。", images);
  const owner = codexProject(w.homes.codex, author.session);
  assert.throws(() => admin.list({ ...owner, session: author.session, turn: author.turn }), { code: "access" });
  admin.manage({ op: "access", key: admin.state().peers[0].key, access: {
    list: ["image"], read: ["image"], publish: ["image"], decide: true, review: true, expires: Date.now() + 120_000,
  } });
  const original = lines(author);
  const [base, head] = split(author, [original.slice(0, -1), original.slice(-1)]);
  assert.equal(await ask(author), null);
  const choice = admin.state().reviews?.[0];
  assert.ok(choice);
  assert.equal(choice.version, 2);
  assert.deepEqual(admin.state().versions.map(v => v.id), [choice.id]);
  const shared = join(w.project, "choice.png");
  await admin.exportFile(choice.id, shared);
  assert.equal(readFileSync(shared, "base64"), images[1]);
  appendFileSync(head.file, JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: author.turn } }) + "\n");
  const reader = w.client("codex");
  reader.ask("登录页上次定了哪版？");
  const offer = await ask(reader);
  assert.ok(offer && offer.valid?.());
  assert.equal(offer.shared, false);
  assert.equal(JSON.parse(offer.brief.split("\n").at(-1)!).selected, 2);
  truncateSync(base.file, base.size - 1);
  assert.equal(offer.valid!(), false);
});
