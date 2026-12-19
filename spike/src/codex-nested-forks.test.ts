// A fork made inside a parent's inherited prefix can name a grandparent's
// page directly. Only the child's cut is visible, even after a cache hit.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { loadVerifiedThreadIndex, readVerifiedThreadHistory, verifiedImages } from "../../plugin/src/adapters/codex/thread-index.ts";
import { blue, line, red, THREAD, turn, upload } from "./testfixtures.ts";

const ROOT = "01a0d301-0000-7000-8000-0000000000a1";
const PAGE = "01a0d301-0000-7000-8000-0000000000a2";
const PARENT = "01a0d301-0000-7000-8000-0000000000a3";
const HEAD = "01a0d301-0000-7000-8000-0000000000a4";
const meta = (id: string, extra = {}) => line("session_meta", { id, ...extra });
const count = (text: string) => text.split("\n").length - 1;
const cut = (thread_id: string, prefix: string, prior = 0) => ({
  thread_id, end_byte_offset: Buffer.byteLength(prefix), end_ordinal_exclusive: prior + count(prefix),
});
type Cut = ReturnType<typeof cut>;

function fixture(t: TestContext, ordinalShift = 0) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-fork-guard-"));
  const prev = process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR = tmp.path;
  t.after(() => {
    if (prev === undefined) delete process.env.CAM_DATA_DIR;
    else process.env.CAM_DATA_DIR = prev;
    tmp.remove();
  });
  const sessions = join(tmp.path, "sessions"), archive = join(tmp.path, "archived_sessions");
  mkdirSync(sessions);
  mkdirSync(archive);
  const file = (id: string) => join(sessions, "rollout-2026-12-14T00-00-00-" + id + ".jsonl");
  const root = file(ROOT), shared = file(ROOT + "_" + PAGE), parent = file(PARENT);
  const child = file(THREAD), head = file(THREAD + "_" + HEAD);
  const first = meta(ROOT) + turn("root");
  const origin = cut(ROOT, first, ordinalShift);
  const common = meta(ROOT, { history_base: origin }) + upload("shared", "root", [["café.png", red]]);
  const longer = common + turn("later") + upload("later", "later", [["later.png", blue]]);
  const childCut = cut(PAGE, common, origin.end_ordinal_exclusive);
  const parentCut = cut(PAGE, longer, origin.end_ordinal_exclusive);
  const header = (base = parentCut, extra = {}) =>
    meta(PARENT, { forked_from_id: ROOT, history_base: base, ...extra });
  const setChild = (base: Cut) => {
    const body = meta(THREAD, { forked_from_id: PARENT, history_base: base }) + turn("child");
    writeFileSync(child, body);
    writeFileSync(head, meta(THREAD, { history_base: cut(THREAD, body, base.end_ordinal_exclusive) }) +
      upload("child", "child", [["child.png", blue]]));
  };
  writeFileSync(root, first + turn("past-root-cut"));
  writeFileSync(shared, longer + turn("past-parent-cut"));
  writeFileSync(parent, header() + turn("private") + upload("private", "private", [["private.png", red]]));
  setChild(childCut);
  const pack = (path: string, data: string) => {
    renameSync(path, path + ".old");
    writeFileSync(join(archive, basename(path) + ".zst"), zstdCompressSync(Buffer.from(data)));
  };
  const history = () => readVerifiedThreadHistory(sessions, THREAD);
  const load = () => loadVerifiedThreadIndex(sessions, THREAD);
  return { sessions, archive, parent, shared, common, longer, parentCut, childCut, header, setChild, pack, history, load };
}

function checkVisible(f: ReturnType<typeof fixture>) {
  const rows = f.history();
  assert.deepEqual(rows.filter(r => r.type === "response_item").map(r => r.payload.id), ["shared", "child"]);
  assert.deepEqual(rows.filter(r => r.type === "event_msg").map(r => r.payload.turn_id), ["root", "child"]);
  assert.deepEqual(rows.filter(r => r.type === "session_meta").map(r => r.payload.id), [ROOT, ROOT, THREAD, THREAD]);
  const index = f.load();
  assert.deepEqual(index.images.map(i => i.id), ["IMG-001", "IMG-002"]);
  const verified = verifiedImages(index);
  assert.deepEqual(index.images.map(i => verified.data(i)), [red.toString("base64"), blue.toString("base64")]);
}

test("nested fork uses byte boundaries and absolute ordinals across all preceding pages", t => {
  const f = fixture(t);
  assert.notEqual(f.common.length, f.childCut.end_byte_offset);
  checkVisible(f);
  assert.ok(readVerifiedThreadHistory(f.sessions, PARENT).some(r => r.payload.id === "private"));
  checkVisible(f);
});

test("archived Zstd parent and grandparent use decompressed offsets and retain image identities", t => {
  const f = fixture(t);
  f.pack(f.parent, f.header() + turn("private"));
  f.pack(f.shared, f.longer + turn("past-parent-cut"));
  checkVisible(f);
});

test("a child may end exactly at its parent's boundary", t => {
  const f = fixture(t);
  writeFileSync(f.parent, f.header(f.childCut) + turn("private"));
  checkVisible(f);
});

test("a malformed row immediately after the inherited range is irrelevant even in a warmed cache", t => {
  const f = fixture(t);
  writeFileSync(f.shared, f.longer + "{broken}\n" + turn("still-hidden"));
  assert.throws(() => readVerifiedThreadHistory(f.sessions, ROOT));
  checkVisible(f);
});

test("only the first row of the direct parent is parsed and the shared page stops at the parent's cut", t => {
  const f = fixture(t);
  const extra = line("event_msg", { type: "test", data: "x".repeat(250_000) });
  appendFileSync(f.parent, extra);
  appendFileSync(f.shared, extra);
  const parse = t.mock.method(JSON, "parse");
  f.history();
  assert.ok(!parse.mock.calls.some(call => String(call.arguments[0]).length > 200_000));
});

for (const side of ["child", "parent"]) {
  for (const field of ["end_byte_offset", "end_ordinal_exclusive"] as const) {
    test("reject a forged " + side + " " + field, t => {
      const f = fixture(t);
      const base = side === "child" ? f.childCut : f.parentCut;
      const forged = { ...base, [field]: base[field] - 1 };
      if (side === "child") f.setChild(forged);
      else writeFileSync(f.parent, f.header(forged));
      assert.throws(f.history);
    });
  }
}

test("reject a child extending beyond the parent even if both cuts are real boundaries", t => {
  const f = fixture(t);
  writeFileSync(f.parent, f.header(f.childCut));
  f.setChild(f.parentCut);
  assert.throws(f.history);
});

test("reject matching but inflated ordinals on the preceding page and both descendants", t => {
  const f = fixture(t, 1);
  assert.throws(f.history);
});

test("reject missing parent evidence", t => {
  const f = fixture(t);
  renameSync(f.parent, f.parent + ".old");
  assert.throws(f.history);
});

for (const page of ["parent", "shared"] as const) {
  test("reject duplicate " + page + " evidence in the archive", t => {
    const f = fixture(t);
    writeFileSync(join(f.archive, basename(f[page])), page === "parent" ? f.header() : f.longer);
    assert.throws(f.history);
  });
}

test("reject missing or inconsistent identity in the parent header", t => {
  const f = fixture(t);
  for (const extra of [{ id: ROOT }, { forked_from_id: HEAD }, { history_base: null },
    { history_base: { ...f.parentCut, thread_id: ROOT } }]) {
    writeFileSync(f.parent, f.header(f.parentCut, extra));
    assert.throws(f.history, JSON.stringify(extra));
  }
});

test("a broken first row cannot be skipped in favor of a later parent header", t => {
  const f = fixture(t);
  writeFileSync(f.parent, "{broken}\n" + f.header());
  assert.throws(f.history);
});

test("invalid UTF-8 in otherwise parseable parent metadata fails verification", t => {
  const f = fixture(t);
  const data = Buffer.from(f.header(f.parentCut, { note: "marker" }));
  data[data.indexOf("marker")] = 0xff;
  writeFileSync(f.parent, data);
  assert.throws(f.history);
});

for (const kind of ["plain", "Zstd"]) {
  test("reject a complete JSON object without a terminating newline in the " + kind + " parent", t => {
    const f = fixture(t);
    const partial = f.header().slice(0, -1);
    if (kind === "plain") writeFileSync(f.parent, partial);
    else f.pack(f.parent, partial);
    assert.throws(f.history);
  });
}

for (const compressed of [false, true]) {
  test("a short inherited cache can be extended without exposing the suffix, zstd=" + compressed, t => {
    const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-fork-cache-"));
    t.after(() => tmp.remove());
    const dir = tmp.path, id = ROOT;
    const file = (folder: string, name: string) => join(folder, "rollout-2026-12-14T00-00-00-" + name + ".jsonl");
    const path = file(dir, THREAD);
    const first = meta(id) + turn("first");
    const whole = first + turn("not-inherited");
    const parent = file(dir, id);
    if (compressed) writeFileSync(parent + ".zst", zstdCompressSync(Buffer.from(whole)));
    else writeFileSync(parent, whole);
    writeFileSync(path, line("session_meta", { id: THREAD, forked_from_id: id,
      history_base: { thread_id: id, end_byte_offset: Buffer.byteLength(first) } }));
    const turns = (thread: string) => readVerifiedThreadHistory(dir, thread).filter(r => r.type === "event_msg").map(r => r.payload.turn_id);
    assert.deepEqual(turns(THREAD), ["first"]);
    assert.deepEqual(turns(id), ["first", "not-inherited"]);
    if (!compressed) {
      appendFileSync(parent, turn("later"));
      assert.deepEqual(turns(id), ["first", "not-inherited", "later"]);
    }
    assert.deepEqual(turns(THREAD), ["first"]);
  });
}


test("a warm multi-page archive reuses verified headers and notices a changed parent", t => {
  const f = fixture(t);
  f.pack(f.parent, f.header(f.parentCut, { marker: "parent-header-cache" }));
  f.pack(f.shared, f.longer);
  checkVisible(f);
  const parse = t.mock.method(JSON, "parse");
  checkVisible(f);
  assert.equal(parse.mock.calls.filter(c => String(c.arguments[0]).includes("parent-header-cache")).length, 0);
  const invalid = f.header(f.parentCut, { id: ROOT, note: "changed" });
  writeFileSync(join(f.archive, basename(f.parent) + ".zst"), zstdCompressSync(Buffer.from(invalid)));
  assert.throws(f.history);
});

test("three-level nested forks verify every ancestor cutoff and reject exceeding an intermediate parent", t => {
  const f = fixture(t);
  const MID = "01a0d301-0000-7000-8000-0000000000a5";
  const GRAND = "01a0d301-0000-7000-8000-0000000000a6";
  const extra = f.longer + turn("third") + upload("third", "third", [["third.png", red]]);
  const originEnd = f.childCut.end_ordinal_exclusive - count(f.common);
  const grandCut = cut(PAGE, extra, originEnd);
  writeFileSync(f.shared, extra + turn("past-grand-cut"));
  const file = (id: string) => join(f.sessions, "rollout-2026-12-14T00-00-00-" + id + ".jsonl");
  writeFileSync(file(GRAND), meta(GRAND, { forked_from_id: ROOT, history_base: grandCut }) + turn("grand-private"));
  writeFileSync(file(MID), meta(MID, { forked_from_id: GRAND, history_base: f.parentCut }) + turn("mid-private"));
  const body = meta(THREAD, { forked_from_id: MID, history_base: f.childCut }) + turn("child");
  writeFileSync(file(THREAD), body);
  writeFileSync(file(THREAD + "_" + HEAD), meta(THREAD, { history_base: cut(THREAD, body, f.childCut.end_ordinal_exclusive) }) +
    upload("child", "child", [["child.png", blue]]));
  checkVisible(f);
  // Forged intermediate parent exceeding its own parent must fail.
  writeFileSync(file(GRAND), meta(GRAND, { forked_from_id: ROOT, history_base: f.childCut }) + turn("grand-private"));
  assert.throws(f.history);
});

test("cross-page nested fork into an earlier ancestor segment verifies intermediate segment bounds", t => {
  const f = fixture(t);
  const file = (id: string) => join(f.sessions, "rollout-2026-12-14T00-00-00-" + id + ".jsonl");
  const rootPrefix = meta(ROOT) + turn("root") + upload("root_img", "root", [["root.png", red]]);
  const rootFull = rootPrefix + turn("root_later");
  const rootCut = cut(ROOT, rootFull);
  const childCutOnRoot = cut(ROOT, rootPrefix);
  const pageBody = meta(ROOT, { history_base: rootCut }) + turn("page_turn");
  const parentCutOnPage = cut(PAGE, pageBody, rootCut.end_ordinal_exclusive);
  writeFileSync(file(ROOT), rootFull + turn("past-root"));
  writeFileSync(f.shared, pageBody + turn("past-page"));
  writeFileSync(f.parent, meta(PARENT, { forked_from_id: ROOT, history_base: parentCutOnPage }) + turn("parent-private"));
  const childBody = meta(THREAD, { forked_from_id: PARENT, history_base: childCutOnRoot }) + turn("child");
  writeFileSync(file(THREAD), childBody);
  writeFileSync(file(THREAD + "_" + HEAD), meta(THREAD, { history_base: cut(THREAD, childBody, childCutOnRoot.end_ordinal_exclusive) }) +
    upload("child", "child", [["child.png", blue]]));
  const rows = f.history();
  assert.deepEqual(rows.filter(r => r.type === "response_item").map(r => r.payload.id), ["root_img", "child"]);
  assert.deepEqual(rows.filter(r => r.type === "event_msg").map(r => r.payload.turn_id), ["root", "child"]);
  // Forged parent cutoff on the later page must be rejected.
  writeFileSync(f.parent, meta(PARENT, { forked_from_id: ROOT, history_base: { ...parentCutOnPage, end_byte_offset: parentCutOnPage.end_byte_offset - 1 } }));
  assert.throws(f.history);
});

test("polling an unchanged plain rollout with an incomplete trailing line does not re-read until it grows", t => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-tail-poll-"));
  t.after(() => tmp.remove());
  const path = join(tmp.path, "rollout-2026-12-14T00-00-00-" + THREAD + ".jsonl");
  const complete = meta(THREAD) + turn("t1");
  const partial = turn("t2");
  writeFileSync(path, complete + partial.slice(0, -1));
  assert.equal(readVerifiedThreadHistory(tmp.path, THREAD).length, 2);
  const parse = t.mock.method(JSON, "parse");
  assert.equal(readVerifiedThreadHistory(tmp.path, THREAD).length, 2);
  assert.equal(parse.mock.calls.length, 0);
  parse.mock.restore();
  appendFileSync(path, "\n");
  assert.equal(readVerifiedThreadHistory(tmp.path, THREAD).length, 3);
});
