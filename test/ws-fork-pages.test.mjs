// Synthetic on-disk rollouts only. No network, CLI or provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "cam-fork-pages-"));
after(() => rmSync(home, { recursive: true, force: true }));
Object.assign(process.env, { HOME: home, USERPROFILE: home, CAM_DATA_DIR: join(home, "data"), CODEX_HOME: join(home, "codex") });
const { verifyFork } = await import("../plugin/src/adapters/codex/ws-fork.ts");
const { readSocketFork, readVerifiedThreadHistory } = await import("../plugin/src/adapters/codex/thread-index.ts");

const parent = randomUUID(), child = randomUUID(), turn = randomUUID();
const line = (type, payload, ordinal) => JSON.stringify({ type, payload, ordinal }) + "\n";
const task = line("event_msg", { type: "task_started", turn_id: turn });
const context = disabled => line("turn_context", { turn_id: turn, disabled_plugin_ids: disabled });
const message = text => line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text }] });
const compacted = line("compacted", { replacement_history: [{ type: "compaction", id: "a" }] });

function fixture() {
  const dir = join(home, randomUUID(), "sessions");
  const day = new Date().toISOString().slice(0, 10);
  const folder = join(dir, ...day.split("-"));
  mkdirSync(folder, { recursive: true });
  function page(owner, base, body = "", extra = {}, ordinal = base?.end_ordinal_exclusive ?? 0) {
    const first = !base || (owner === child && base.owner === parent);
    const id = first ? owner : randomUUID();
    const file = join(folder, `rollout-${day}T00-00-00-${owner}${first ? "" : "_" + id}.jsonl`);
    const text = line("session_meta", {
      id: owner, session_id: owner, creator_user_id: "test", source: owner === parent ? "cli" : "vscode",
      history_base: base?.cut, ...(first && owner === child ? { forked_from_id: parent } : {}), ...extra,
    }, ordinal) + body;
    writeFileSync(file, text);
    const end_ordinal_exclusive = ordinal + text.split("\n").length - 1;
    return { file, text, owner, end_ordinal_exclusive,
      cut: { thread_id: id, end_byte_offset: Buffer.byteLength(text), end_ordinal_exclusive } };
  }
  const bind = (header = {}) => verifyFork(dir, child, parent,
    { thread_id: child, turn_id: turn, forked_from_thread_id: parent, ...header });
  const read = () => readSocketFork(dir, child, parent);
  return { dir, page, bind, read };
}

test("a direct fork may start inside a parent continuation and resume on several child pages", () => {
  const f = fixture();
  const first = f.page(parent, null, message("一"));
  const second = f.page(parent, first, message("二"));
  appendFileSync(second.file, message("excluded") + compacted);
  const root = f.page(child, second, task);
  const more = f.page(child, root, context([]), { forked_from_id: parent, forked_from_ordinal_exclusive: 4 });
  const last = f.page(child, more, message("三"));
  const proof = f.bind({ forked_from_ordinal_exclusive: 4 });
  assert.ok(proof);
  const rows = proof.read();
  assert.equal(proof.compactedThrough, undefined);
  assert.ok(proof.history(rows, turn, rows.length));
  assert.deepEqual(rows.map(r => r.payload.content?.[0].text).filter(Boolean), ["一", "二", "三"]);
  assert.deepEqual(rows, readVerifiedThreadHistory(f.dir, child));
  assert.equal(f.bind({ forked_from_ordinal_exclusive: 3 }), undefined);
  truncateSync(second.file, 26 * 1024 ** 2);
  appendFileSync(last.file, line("event_msg", { type: "token_count" }));
  assert.ok(proof.history(proof.read(), turn));
  appendFileSync(last.file, context(["codex-attachment-manager@local"]));
  assert.equal(proof.history(proof.read(), turn), false);
});

test("a continuation must consume every byte and ordinal of the previous page", () => {
  for (const owner of [parent, child]) for (const bad of ["short", "ordinal", "missing", "header", "owner"]) {
    const f = fixture();
    const first = f.page(parent);
    const prev = owner === parent ? first : f.page(child, first);
    if (bad === "short") appendFileSync(prev.file, compacted + context(["codex-attachment-manager"]));
    if (bad === "ordinal") prev.cut.end_ordinal_exclusive++;
    if (bad === "missing") delete prev.cut.end_ordinal_exclusive;
    const next = f.page(owner, prev, "", bad === "owner" ? { id: randomUUID() } : {},
      bad === "header" ? 0 : undefined);
    if (owner === parent) f.page(child, next);
    assert.throws(f.read, bad);
  }
});

test("reject conflicts in ownership, identity, duplicate page metadata and ambiguous heads", () => {
  for (const change of [{ creator_user_id: "other" }, { agent_name: "/child" }, { session_id: parent },
    { source: "cli" }, { parent_thread_id: parent }, { forked_from_ordinal_exclusive: 9 }]) {
    const f = fixture();
    f.page(child, f.page(child, f.page(parent)), task + context([]), change);
    assert.equal(f.bind(), undefined);
  }
  for (const bad of ["head", "foreign", "extra", "duplicate", "cycle", "archive", "skipped"]) {
    const f = fixture();
    const p = f.page(parent);
    const start = f.page(child, p);
    const last = f.page(child, start, task + context([]));
    if (bad === "head") f.page(child, start);
    if (bad === "foreign") f.page(child, last, "", { history_base: p.cut });
    if (bad === "extra") appendFileSync(last.file, start.text);
    if (bad === "duplicate") writeFileSync(last.file, last.text.replace('{"id":', '{"id":"other","id":'));
    if (bad === "cycle") writeFileSync(last.file, last.text.replace(`"thread_id":"${child}"`, `"thread_id":"${last.cut.thread_id}"`));
    if (bad === "archive") writeFileSync(last.file + ".zst", "not an archive");
    if (bad === "skipped") f.page(parent, p, compacted);
    assert.throws(f.read, bad);
  }
});

test("a new continuation or an edited prefix requires fresh evidence", () => {
  const f = fixture();
  const root = f.page(child, f.page(parent), task + context([]));
  const proof = f.bind();
  const last = f.page(child, root, message("a") + message("x".repeat(512)));
  assert.equal(proof.history(proof.read(), turn), false);
  const next = f.bind();
  assert.ok(next.history(next.read(), turn));
  writeFileSync(last.file, last.text.replace('"text":"a"', '"text":"b"') + message("new"));
  assert.equal(next.history(next.read(), turn), false);
});

test("only completed historical compactions are eligible, and the socket binds their exact positions", () => {
  const f = fixture();
  const root = f.page(child, f.page(parent, null, compacted), compacted);
  const last = f.page(child, root, task + context([]) + message("ok"));
  const proof = f.bind();
  assert.equal(proof.compactedThrough, 4);
  assert.ok(proof.history(proof.read(), turn));
  const changed = proof.read();
  changed[1] = { ...changed[1] };
  assert.equal(proof.history(changed, turn), false);
  appendFileSync(last.file, compacted);
  assert.equal(proof.history(proof.read(), turn), false);
  assert.equal(f.bind(), undefined);
  const malformed = fixture();
  malformed.page(child, malformed.page(parent, null, line("compacted", {})), task + context([]));
  assert.equal(malformed.bind(), undefined);
});

test("page count, record count and bytes are bounded across the complete chain", () => {
  const f = fixture();
  let tail = f.page(child, f.page(parent));
  for (let i = 2; i < 16; i++) tail = f.page(child, tail);
  assert.equal(f.read().length, 16);
  f.page(child, tail);
  assert.throws(f.read, /fork page/);
  const g = fixture();
  const event = line("event_msg", { type: "token_count" });
  const head = g.page(child, g.page(parent, null, event.repeat(8191)), event.repeat(8191));
  assert.equal(g.read().length, 16_384);
  appendFileSync(head.file, event);
  assert.throws(g.read, /too many fork records/);
  const h = fixture();
  const old = h.page(parent);
  old.cut.end_byte_offset = 24 * 1024 ** 2;
  truncateSync(old.file, old.cut.end_byte_offset);
  h.page(child, old);
  assert.throws(h.read, /large fork/);
});
