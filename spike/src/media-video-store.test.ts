// Synthetic projects only. Set CAM_TEST_VIDEO=1 for the FFmpeg/FFprobe cases.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, realpathSync,
  renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { pinProject, readProjectMp4, readProjectWav } from "../../plugin/src/core/media/source.ts";
import { MediaStore } from "../../plugin/src/core/media/store.ts";
import type { MediaProject } from "../../plugin/src/core/media/types.ts";
import { VideoStore, videoAvailable, type VideoScope } from "../../plugin/src/core/media/video-store.ts";
import { videoEdges } from "../transport/media-video-fixture.ts";

const skip = !["win32", "linux"].includes(process.platform);
const binary = { skip: skip || process.env.CAM_TEST_VIDEO !== "1" };
let clips: ReturnType<typeof videoEdges>;
const file = "mix/片头.mp4";
const pathOf = (root: string) => join(root, "state", "media", "v1", "video.sqlite");
function fixture(t: TestContext) {
  const dir = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-video-"));
  t.after(() => dir.remove());
  const root = join(dir.path, "data");
  const p: MediaProject = { host: "codex", actor: "one", project: join(dir.path, "project") };
  mkdirSync(join(p.project, "mix"), { recursive: true });
  const scope = { ...p, thread: "thread", turn: "turn", window: "history", cutoff: 5 };
  return { p, root, scope, path: join(p.project, file) };
}

test("a read-only panel cannot create a vault or open a WAV store as video", t => {
  const { root } = fixture(t);
  assert.equal(videoAvailable(root), false);
  assert.throws(() => new VideoStore(root, { readOnly: true }));
  assert.equal(existsSync(root), false);
  new MediaStore(root).close();
  assert.equal(videoAvailable(root), false);
  copyFileSync(join(root,"state","media","v1","audio.sqlite"), pathOf(root));
  assert.throws(() => new VideoStore(root, { readOnly: true }), /Unsupported/);
  assert.throws(() => new VideoStore(root), /Unsupported/);
});

test("video grants and clear are independent of WAV, and neither reader accepts the other suffix", { skip }, t => {
  const { root, p, scope, path } = fixture(t);
  using audio = new MediaStore(root);
  const wav = audio.grant(p);
  using store = new VideoStore(root);
  assert.equal(store.access(p), null);
  assert.equal(store.hasActiveGrants(), false);
  assert.deepEqual(store.list(scope), []);
  assert.throws(() => store.capture({ ...scope, epoch: wav }, file));
  const pin = pinProject(p.project);
  const epoch = store.grant(p, pin);
  assert.notEqual(epoch, wav);
  assert.equal(store.grant(p), epoch);
  assert.equal(videoAvailable(root), true);
  using panel = new VideoStore(root, { readOnly: true });
  assert.equal(panel.hasActiveGrants(), true);
  assert.deepEqual(panel.status(p), { active: true, bytes: 0, versions: 0 });
  assert.throws(() => panel.revoke("all"));
  assert.throws(() => panel.clear(p));
  assert.throws(() => panel.grant(p));
  assert.throws(() => panel.capture({ ...scope, epoch }, file));
  writeFileSync(path, Buffer.alloc(100));
  assert.throws(() => readProjectWav(pin, file), /Project WAV/);
  for (const invalid of ["clip.wav", "../clip.mp4", "/clip.mp4", "clip.mp4:alt.mp4", "NUL.mp4", file])
    assert.throws(() => readProjectMp4(pin, invalid), /Project MP4/);
  renameSync(p.project, p.project + "-old");
  mkdirSync(p.project);
  assert.equal(store.access(p), null);
  assert.equal(panel.hasActiveGrants(), false);
  assert.throws(() => store.grant(p, pin), /changed/);
  renameSync(p.project, p.project + "-new");
  renameSync(p.project + "-old", p.project);
  store.clear("all");
  assert.equal(panel.access(p), null);
  assert.equal(panel.hasActiveGrants(), false);
  assert.equal(audio.access(p), wav);
});

test("immutable A/B/A survives restart and missing originals, scoped to actor, epoch, thread, history and cutoff", binary, t => {
  const { root, p, scope, path } = fixture(t);
  const { silent, multi } = clips ??= videoEdges();
  const total = silent.length + multi.length;
  const store = new VideoStore(root, { threadBytes: total });
  const s: VideoScope = { ...scope, epoch: store.grant(p) };
  try {
    writeFileSync(path, silent);
    const first = store.capture({ ...s, cutoff: 1 }, file);
    assert.equal(first.info.tracks.length, 0);
    assert.deepEqual(store.capture({ ...s, cutoff: 2 }, "./mix\\片头.mp4"), first);
    writeFileSync(path, multi);
    assert.throws(() => store.capture({ ...s, cutoff: 1 }, file), /out of order/);
    assert.equal(store.capture({ ...s, cutoff: 3 }, file).info.tracks.length, 2);
    writeFileSync(path, silent);
    const third = store.capture(s, file);
    assert.equal(third.revision, 3);
    assert.notEqual(first.version, third.version);
    assert.deepEqual(store.status(p), { active: true, versions: 3, bytes: total });
  } finally { store.close(); }
  unlinkSync(path);
  using panel = new VideoStore(root, { readOnly: true });
  using resumed = new VideoStore(root);
  assert.deepEqual(panel.list({ ...scope, cutoff: 2 }).map(v => v.revision), [1]);
  assert.deepEqual(panel.list(scope).map(v => v.revision), [3,2,1]);
  assert.deepEqual(panel.read(s, file, 1).data, silent);
  assert.deepEqual(resumed.read({ ...s, turn: "later" }, file, 2).data, multi);
  assert.deepEqual(resumed.read(s, file, 1).data, silent);
  assert.deepEqual(resumed.read(s, file, 3).data, silent);
  assert.throws(() => resumed.capture(s, file));
  for (const change of [{ thread: "next" }, { window: "fork" }, { cutoff: 0 }]) {
    assert.deepEqual(panel.list({ ...s, ...change }), []);
    assert.throws(() => resumed.read({ ...s, ...change }, file, 1));
  }
  for (const change of [{ epoch: "old" }, { actor: "other" }]) {
    assert.throws(() => resumed.list({ ...s, ...change }));
    assert.throws(() => resumed.read({ ...s, ...change }, file, 1));
  }
  resumed.revoke(p);
  assert.deepEqual(panel.list(scope), []);
  assert.throws(() => panel.read(s, file, 1));
  assert.throws(() => resumed.read(s, file, 1));
  const next = resumed.grant(p);
  assert.notEqual(next, s.epoch);
  assert.deepEqual(panel.list(scope), []);
  assert.throws(() => resumed.read({ ...s, epoch: next }, file, 1));
  assert.throws(() => resumed.list(s));
  assert.equal(resumed.status(p).bytes, total);
  resumed.clear(p);
  assert.deepEqual(panel.status(p), { active: false, versions: 0, bytes: 0 });
});

test("failed groups and cancellation roll back all originals, positions and versions", binary, t => {
  const { root, p, scope, path } = fixture(t);
  const { silent, multi } = clips ??= videoEdges();
  writeFileSync(path, silent);
  writeFileSync(join(p.project,"next.mp4"), multi);
  const pair = [file,"next.mp4"];
  const total = silent.length + multi.length;
  using store = new VideoStore(root, { totalBytes: total - 1 });
  const s = { ...scope, epoch: store.grant(p) };
  assert.throws(() => store.captureGroup(s, pair), /quota/);
  assert.throws(() => store.captureGroup(s, [file,"absent.mp4"]), /unavailable/);
  using small = new VideoStore(root, { groupBytes: total - 1 });
  assert.throws(() => small.captureGroup(s, pair), /too large/);
  using normal = new VideoStore(root);
  assert.throws(() => normal.captureGroup(s, pair, () => { throw Error("cancelled"); }), /cancelled/);
  assert.deepEqual(normal.status(p), { active: true, versions: 0, bytes: 0 });
  const group = normal.captureGroup({ ...s, cutoff: 1 }, [...pair,file]);
  assert.deepEqual(group.map(v => v.file), [...pair,file]);
  assert.equal(group[0].version, group[2].version);
  assert.deepEqual(normal.status(p), { active: true, versions: 2, bytes: total });
  assert.throws(() => store.capture({ ...s, thread: "other" }, file), /quota/);
  assert.deepEqual(normal.read(s, file, 1).data, silent);
});

test("damaged snapshot and swapped metadata fail closed without reopening the current file", binary, t => {
  const { root, p, scope, path } = fixture(t);
  const { silent } = clips ??= videoEdges();
  writeFileSync(path, silent);
  using store = new VideoStore(root);
  const s = { ...scope, epoch: store.grant(p) };
  store.capture(s, file);
  using db = new DatabaseSync(pathOf(root));
  db.prepare("UPDATE blobs SET body=?").run(Buffer.alloc(silent.length));
  assert.throws(() => store.read(s, file, 1), /integrity/);
  assert.throws(() => store.capture(s, file), /integrity/);
  db.prepare("UPDATE blobs SET body=?").run(silent);
  db.exec("UPDATE versions SET info='{}'");
  assert.throws(() => store.read(s, file, 1), /index changed/);
  assert.throws(() => store.list(scope), /index changed/);
});
