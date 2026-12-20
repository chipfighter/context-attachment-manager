// #33. A partial timeline is useful to a person browsing the panel, but its remaining
// IMG numbers cannot be used to resolve references from an earlier model request.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { loadThreadIndex, loadVerifiedThreadIndex, verifiedImages } from "../../plugin/src/adapters/codex/thread-index.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { line, turn, upload, red, blue, THREAD } from "./testfixtures.ts";

const PARENT = "01a0d301-0000-7000-8000-0000000000aa";
const PAGE = "01a0d301-0000-7000-8000-0000000000ab";
const meta = (id: string, extra = {}) => line("session_meta", { id, ...extra });
const a = upload("msg_a", "ta", [["a.png", red]]);
const b = upload("msg_b", "tb", [["b.png", blue]]);
const first = meta(PARENT) + turn("ta") + a;
const base = (thread_id = PARENT, end_byte_offset = Buffer.byteLength(first)) => ({ history_base: { thread_id, end_byte_offset } });
const fork = (extra = base()) => meta(THREAD, { forked_from_id: PARENT, ...extra }) + turn("tb") + b;

function fixture(t: TestContext) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-verified-"));
  const prev = process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR = tmp.path;
  t.after(() => {
    if (prev === undefined) delete process.env.CAM_DATA_DIR;
    else process.env.CAM_DATA_DIR = prev;
    tmp.remove();
  });
  const sessions = join(tmp.path, "sessions");
  mkdirSync(sessions);
  const file = (id: string) => join(sessions, "rollout-2026-12-14T00-00-00-" + id + ".jsonl");
  const parent = file(PARENT), child = file(THREAD);
  writeFileSync(parent, first);
  writeFileSync(child, fork());
  const dir = join(tmp.path, "selection");
  for (const threadId of [THREAD, PARENT]) writeSelection({ threadId, auto: true, unchecked: {} }, dir);
  const request = (ids: string[], extra = {}) => callTool("cam_view_image", { ids, ...extra }, {
    threadId: THREAD, "x-codex-turn-metadata": { thread_id: THREAD, turn_id: "tb" },
  }, sessions);
  const load = () => loadVerifiedThreadIndex(sessions, THREAD);
  return { parent, child, sessions, file, request, load, dir };
}

const spawn = {
  session_id: PARENT, parent_thread_id: PARENT, thread_source: "subagent",
  source: { subagent: { thread_spawn: { parent_thread_id: PARENT, depth: 1 } } },
};
function fetchChild(sessions: string, ids: string[], overrides = {}, args = {}) {
  return callTool("cam_view_image", { ids, ...args }, {
    threadId: THREAD, "x-codex-turn-metadata": {
      thread_id: THREAD, turn_id: "tb", session_id: PARENT,
      subagent_kind: "thread_spawn", parent_thread_id: PARENT, ...overrides,
    },
  }, sessions);
}

test("a spawned thread shares a session id but can fetch only its own history", t => {
  const { sessions, child, parent, dir } = fixture(t);
  const inherited = meta(PARENT) + turn("ta") + upload("msg_a", "ta", [
    ["1.png", red], ["2.png", blue], ["3.png", blue], ["4.png", red],
  ]);
  writeFileSync(parent, inherited + turn("later") + upload("msg_later", "later", [["5.png", blue]]));
  writeFileSync(child, meta(THREAD, { ...spawn, forked_from_id: PARENT, ...base(PARENT, Buffer.byteLength(inherited)) }) + turn("tb"));
  const ids = ["IMG-001", "IMG-002", "IMG-003", "IMG-004"];
  const reply = fetchChild(sessions, ids);
  assert.deepEqual(reply.content.filter((p: any) => p.type === "image").map((p: any) => p.data),
    [red, blue, blue, red].map(bytes => bytes.toString("base64")));
  assert.equal(fetchChild(sessions, ["IMG-005"]).isError, true);
  assert.equal(fetchChild(sessions, ids, {}, { threadId: PARENT }).isError, true);
  for (const conflict of [{ session_id: PAGE }, { parent_thread_id: PAGE }, { thread_id: PARENT }, { subagent_kind: "review" }]) {
    assert.equal(fetchChild(sessions, ids, conflict).isError, true);
  }
  writeSelection({ threadId: THREAD, auto: false, unchecked: {} }, dir);
  assert.equal(fetchChild(sessions, ids).isError, true);
});

test("a history-free nested agent keeps local numbering even when the session belongs to its grandparent", t => {
  const { sessions, child } = fixture(t);
  writeFileSync(child, meta(THREAD, { ...spawn, parent_thread_id: PAGE,
    source: { subagent: { thread_spawn: { parent_thread_id: PAGE, depth: 2 } } } }) + turn("tb") + b);
  const reply = fetchChild(sessions, ["IMG-001"], { parent_thread_id: PAGE });
  assert.equal(reply.content[1]?.data, blue.toString("base64"));
});

test("a user fork cannot claim a shared session by supplying spawn metadata in the tool call", t => {
  const { sessions, child } = fixture(t);
  writeFileSync(child, meta(THREAD, { session_id: PARENT, forked_from_id: PARENT, ...base() }) + turn("tb") + b);
  assert.equal(fetchChild(sessions, ["IMG-001"]).isError, true);
});

test("MCP never renumbers later images after a missing, short, or malformed inherited page", t => {
  const { parent, sessions, request, load } = fixture(t);
  assert.equal(request(["IMG-001"]).content[1].data, red.toString("base64"));
  for (const fault of ["missing", "short", "malformed", "invalid envelope"]) {
    if (fault === "missing") renameSync(parent, parent + ".gone");
    if (fault === "short") writeFileSync(parent, meta(PARENT));
    if (fault === "malformed") writeFileSync(parent, first.replace('"msg_a"', '"msg_a!'));
    if (fault === "invalid envelope") writeFileSync(parent, first.replace('"payload":{"type":"message"', '"payload":{"typo":"message"'));
    loadThreadIndex(sessions, THREAD); // Even if a previous, permissive panel read warmed the cache.
    assert.throws(load, fault);
    const reply = request(["IMG-001", "IMG-002"]);
    assert.equal(reply.isError, true, fault);
    assert.deepEqual(reply.content.map((c: any) => c.type), ["text", "text"]);
    assert.match(reply.content[0].text, /IMG-001/);
    assert.match(reply.content[1].text, /IMG-002/);
  }
});

test("fork byte cutoffs must end at complete records, including on Zstd pages", t => {
  const { parent, child, load, request } = fixture(t);
  renameSync(parent, parent + ".plain");
  writeFileSync(parent + ".zst", zstdCompressSync(Buffer.from(first + "bad JSON after the fork\n")));
  assert.deepEqual(load().images.map(i => i.id), ["IMG-001", "IMG-002"]);
  assert.equal(request(["IMG-001"]).content[1].data, red.toString("base64"));
  for (const end of [0, -4, 0.25, Buffer.byteLength(first) - 1, Buffer.byteLength(first) + 200]) {
    writeFileSync(child, fork(base(PARENT, end)));
    assert.throws(load, String(end));
  }
  writeFileSync(child, fork(base(PARENT, Buffer.byteLength(first) + 3)));
  assert.throws(load);
});

test("an unfinished tail in the active rollout is retried when it becomes complete", t => {
  const { child, load } = fixture(t);
  const more = upload("msg_c", "tb", [["c.png", red]]);
  appendFileSync(child, more.slice(0, -5));
  assert.equal(load().images.length, 2);
  appendFileSync(child, more.slice(-5));
  assert.equal(load().images.length, 3);
  appendFileSync(child, "{malformed}\n");
  assert.throws(load);
});

test("invalid UTF-8 and conflicting versions of one occurrence cannot shift bare ids", t => {
  const { child, load } = fixture(t);
  appendFileSync(child, b);
  assert.equal(load().images.length, 2, "a byte-identical retry is harmless");
  appendFileSync(child, upload("msg_b", "tb", [["b.png", red]]));
  assert.throws(load);
  const invalid = Buffer.from(fork());
  invalid[invalid.indexOf("msg_b")] = 0xff;
  writeFileSync(child, invalid);
  assert.throws(load);
});

test("cross-thread loops, mismatched owners and contradictory fork metadata reject bare references", t => {
  const { parent, child, load, file } = fixture(t);
  const cycle = meta(PARENT, base(THREAD, Buffer.byteLength(fork()))).trimEnd();
  writeFileSync(parent, cycle.padEnd(Buffer.byteLength(first) - 1) + "\n");
  assert.throws(load, /cycle/);
  writeFileSync(parent, first.replace(PARENT, PAGE));
  assert.throws(load);
  writeFileSync(parent, first);
  writeFileSync(file(PAGE), first.replace(PARENT, PAGE));
  writeFileSync(child, fork(base(PAGE)));
  assert.throws(load);
});

test("verified reads use the indexed occurrence and actual local bytes, including small images", t => {
  const { child, load } = fixture(t);
  const index = load();
  const [, image] = index.images;
  assert.equal(verifiedImages(index).data(image), blue.toString("base64"));
  assert.equal(verifiedImages(index).data({ ...image, item: 0 }), null);
  assert.equal(verifiedImages(index).data(load().images[1]), null);
  writeFileSync(child, fork().slice(0, -1));
  assert.equal(verifiedImages(index).available(image), false, "an unfinished final record cannot be reread on restart");
  writeFileSync(child, fork().replace('"msg_b"', '"msg_c"'));
  assert.equal(verifiedImages(index).data(image), null);
  writeFileSync(child, fork().replace(blue.toString("base64"), red.toString("base64")));
  assert.equal(verifiedImages(index).data(image), null);
  renameSync(child, child + ".gone");
  assert.equal(verifiedImages(index).data(image), null);
});

test("a cached availability check cannot outlive a changed original, even if the file grew", t => {
  const { child, load } = fixture(t);
  const index = load(), image = index.images[1];
  assert.equal(verifiedImages(index).available(image), true);
  const next = load();
  assert.equal(verifiedImages(next).available(next.images[1]), true);
  appendFileSync(child, turn("tc"));
  assert.equal(verifiedImages(next).available(next.images[1]), true);
  const data = blue.toString("base64");
  const changed = fork().replace(data, (data[0] === "A" ? "B" : "A") + data.slice(1));
  writeFileSync(child, changed + turn("tc") + turn("td"));
  assert.equal(verifiedImages(index).available(image), false);
  assert.equal(verifiedImages(next).data(next.images[1]), null);
  writeFileSync(child + ".zst", zstdCompressSync(Buffer.from(fork())));
  renameSync(child, child + ".moved");
  assert.equal(verifiedImages(index).available(image), true);
  assert.equal(verifiedImages(index).data(image), data);
  writeFileSync(child + ".zst", zstdCompressSync(Buffer.from(changed)));
  assert.equal(verifiedImages(index).available(image), false);
  assert.equal(verifiedImages(index).data(image), null);
});

test("after an append, recheck the complete large row without reparsing it; actual fetch still reads the bytes", t => {
  const { child, load } = fixture(t);
  const big = Buffer.concat([red, Buffer.alloc(750_000, 17)]);
  const original = fork() + upload("msg_large", "tb", [["aa.png", big], ["bb.png", blue]]);
  writeFileSync(child, original);
  const index = load();
  assert.ok(index.images.slice(2).every(verifiedImages(index).available));
  appendFileSync(child, turn("tc"));
  const later = load();
  const parse = t.mock.method(JSON, "parse");
  const largeParses = () => parse.mock.calls.filter(c => String(c.arguments[0]).length > 500_000).length;
  assert.ok(later.images.slice(2).every(verifiedImages(later).available));
  assert.equal(largeParses(), 0);
  assert.equal(verifiedImages(later).data(later.images[2]), big.toString("base64"));
  assert.equal(largeParses(), 1);
  parse.mock.restore();
  const extra = turn("tc") + turn("td");
  writeFileSync(child, original.replace("aa.png", "ax.png") + extra);
  assert.equal(verifiedImages(later).available(later.images[3]), false, "an edit elsewhere in the same row invalidates the proof");
  const changed = Buffer.from(original + extra + turn("te"));
  changed[changed.indexOf(";base64,", Buffer.byteLength(fork())) + 600_000] ^= 1;
  writeFileSync(child, changed);
  assert.equal(verifiedImages(later).available(later.images[2]), false);
  assert.equal(verifiedImages(later).data(later.images[2]), null);
});

test("a fork may use a decompressed prefix of a paginated parent from the archive", t => {
  const { child, sessions, load, file } = fixture(t);
  const part = meta(PARENT, base()) + turn("tc") + upload("msg_c", "tc", [["c.png", red]]);
  const archive = join(sessions, "../archived_sessions");
  mkdirSync(archive);
  const name = basename(file(PARENT + "_" + PAGE));
  writeFileSync(join(archive, name + ".zst"), zstdCompressSync(Buffer.from(part + turn("ignored") + b)));
  writeFileSync(child, fork(base(PAGE, Buffer.byteLength(part))));
  const index = load();
  assert.deepEqual(index.images.map(im => im.name), ["a.png", "c.png", "b.png"]);
  assert.equal(verifiedImages(index).data(index.images[1]), red.toString("base64"));
});

test("two live files claiming one segment are ambiguous until the archive move finishes", t => {
  const { parent, sessions, load } = fixture(t);
  const archive = join(sessions, "../archived_sessions");
  mkdirSync(archive);
  const duplicate = join(archive, basename(parent));
  writeFileSync(duplicate, first.replace("msg_a", "msg_c"));
  assert.throws(load, /ambiguous rollout segment/);
  renameSync(duplicate, duplicate + ".gone");
  const index = load();
  assert.equal(verifiedImages(index).data(index.images[0]), red.toString("base64"));
});

test("unavailable parts remain explicit and model-supplied arguments cannot select another task", t => {
  const { child, request, load } = fixture(t);
  appendFileSync(child, line("response_item", { type: "message", role: "user", content: [
    { type: "input_image", file_id: "hosted" }, { type: "input_image", image_url: "data:image/png;base64,!!!!" },
  ] }));
  const result = request(["IMG-003", "IMG-002", "IMG-004"]);
  assert.deepEqual(result.content.map((c: any) => c.type), ["text", "text", "image", "text"]);
  assert.match(result.content[0].text, /IMG-003/);
  assert.equal(result.content[2].data, blue.toString("base64"));
  assert.match(result.content[3].text, /IMG-004/);
  assert.equal(request(["IMG-001"], { threadId: PARENT }).isError, true);
  const index = load();
  assert.deepEqual(index.images.map(im => verifiedImages(index).available(im)), [true, true, false, false]);
});
