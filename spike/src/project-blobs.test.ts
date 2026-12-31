// Local synthetic sources only. No client installation, model or account.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, linkSync, mkdirSync, mkdtempDisposableSync, openSync, readdirSync,
  readFileSync, realpathSync, renameSync, statSync, symlinkSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { blobHashes, blobPath, checkRoot, cleanupStaging, exportBlob, MAX_BLOB_BYTES, openBlob, pinInbox, pinRoot,
  stageFile, stageInbox, stageStream, vaultDir, verifiedBlobHandle } from "../../plugin/src/core/project/blobs.ts";
import { pdfFile } from "./pdf-fixtures.ts";
import { png } from "./testkit.ts";
import { videoEdges } from "../transport/media-video-fixture.ts";

const skip = !["win32", "linux"].includes(process.platform);
const key = "a".repeat(64);
const fixture = () => {
  const temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-project-blobs-"));
  const root = join(temp.path, "state-root"), project = join(temp.path, "项目 $d & b's");
  const dir = vaultDir(root, key, true);
  mkdirSync(project);
  return { root, dir, project, [Symbol.dispose]: () => temp.remove() };
};
async function* chunks(...values: Buffer[]) { yield* values; }

test("explicit staging GC waits for an exited uploader and preserves active and unknown names", async t => {
  using f = fixture();
  const { dir } = f;
  const module = new URL("../../plugin/src/core/project/blobs.ts", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", [
    "import { stageStream } from " + JSON.stringify(module),
    "async function* interrupted() { yield Buffer.from('partial'); process.exit(17); }",
    "await stageStream(process.argv[1], 'upload.log', interrupted());",
  ].join("\n"), dir], { windowsHide: true, timeout: 15000, encoding: "utf8" });
  assert.equal(child.status, 17, child.stderr);
  const [stale] = readdirSync(dir);
  assert(stale.startsWith(".tmp-" + child.pid + "-"));
  assert.equal(readFileSync(join(dir, stale), "utf8"), "partial");
  cleanupStaging(dir);
  assert.deepEqual(readdirSync(dir), [stale]);
  const unknown = [".tmp-" + randomUUID(), ".tmp-0-" + randomUUID(),
    ".tmp-4294967295-" + randomUUID(), stale + ".bak", key, "project.sqlite"];
  for (const name of unknown) writeFileSync(join(dir, name), "unrelated", { mode: 0o600 });
  const folder = ".tmp-" + child.pid + "-" + randomUUID();
  mkdirSync(join(dir, folder), { mode: 0o700 });
  const pending = await stageStream(dir, "pending.log", chunks(Buffer.from("queued")));
  assert.throws(() => cleanupStaging(f.project));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  async function* slowUpload() {
    yield Buffer.from("slow");
    t.mock.timers.tick(24 * 60 * 60_000);
    // A different worker can collect while both uploads are still owned
    // by this live process. Give it the same simulated future time.
    execFileSync(process.execPath, ["--input-type=module", "-e", [
      "import { cleanupStaging } from " + JSON.stringify(module),
      "Date.now = () => Number(process.argv[2]);",
      "cleanupStaging(process.argv[1]);",
    ].join("\n"), dir, String(Date.now())], { windowsHide: true, timeout: 15000 });
    cleanupStaging(dir);
    assert(!readdirSync(dir).includes(stale));
    assert.equal(readdirSync(dir).filter(name => name.startsWith(".tmp-" + process.pid + "-")).length, 2);
    yield Buffer.from(" upload");
  }
  const live = await stageStream(dir, "live.log", slowUpload());
  pending.commit();
  live.commit();
  cleanupStaging(dir);
  assert.deepEqual(readdirSync(dir).sort(), [...unknown, folder, pending.hash, live.hash].sort());
});

test("private storage, same-hash concurrent staging, GC visibility and verified reads", async () => {
  using f = fixture();
  const { root, dir } = f;
  assert.equal(vaultDir(root, key, false), dir);
  assert.throws(() => vaultDir(root, "../bad", true));
  assert.throws(() => blobPath(dir, "../bad"));
  if (process.getuid) assert.equal(statSync(dir).mode & 0o077, 0);
  const a = Buffer.alloc(65535, 65), b = Buffer.from("收尾\n");
  const data = Buffer.concat([a, b]);
  const [one, two] = await Promise.all([
    stageStream(dir, "one.LOG", chunks(a, b.subarray(0, 1), b.subarray(1))),
    stageStream(dir, "two.txt", chunks(data)),
  ]);
  assert.equal(one.bytes, data.length);
  assert.equal(one.hash, createHash("sha256").update(data).digest("hex"));
  assert.deepEqual(blobHashes(dir), []);
  one.commit(); two.commit(); two.commit();
  one.discard(); two.discard();
  assert.deepEqual(readdirSync(dir), [one.hash]);
  const three = await stageStream(dir, "three.log", chunks(data));
  three.commit();
  assert.deepEqual(blobHashes(dir), [one.hash]);
  const path = await openBlob(dir, one.hash, one.bytes);
  if (process.getuid) assert.equal(statSync(path).mode & 0o077, 0);
  await using handle = await verifiedBlobHandle(dir, one.hash, one.bytes);
  assert.deepEqual(await handle.readFile(), data);
  assert.equal(path, blobPath(dir, one.hash));
  await assert.rejects(openBlob(dir, one.hash, one.bytes + 1));
});

test("overlapping checks share one pass, never descriptors, other projects or subsequent checks", {
  timeout: 15000,
}, async t => {
  using f = fixture();
  const other = vaultDir(f.root, "b".repeat(64), true);
  const data = Buffer.alloc(2 * 1024 ** 2 + 1, 65);
  const one = await stageStream(f.dir, "one.txt", chunks(data));
  one.commit();
  (await stageStream(other, "two.txt", chunks(data))).commit();
  await using probe = await open(blobPath(f.dir, one.hash));
  const proto = Object.getPrototypeOf(probe), read = proto.read;
  const busy = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let first = true, total = 0;
  t.mock.method(proto, "read", async function(this: FileHandle, ...args: unknown[]) {
    if (first) {
      first = false;
      busy.resolve();
      await release.promise;
    }
    const result = await Reflect.apply(read, this, args) as { bytesRead: number };
    total += result.bytesRead;
    return result;
  });
  const verify = (dir: string) => verifiedBlobHandle(dir, one.hash, one.bytes);
  const initial = verify(f.dir);
  await busy.promise;
  const simultaneous = verify(f.dir);
  try {
    await using separate = await verify(other);
    assert.equal(total, data.length);
  } finally { release.resolve(); }
  await using a = await initial;
  await using b = await simultaneous;
  assert.notEqual(a.fd, b.fd);
  assert.equal(total, 2 * data.length);
  await using next = await verify(f.dir);
  assert.equal(total, 3 * data.length);
});

test("interrupted or invalid stages leave no temporary files, even across chunk boundaries", async () => {
  using f = fixture();
  async function* broken() { yield Buffer.from("ok"); throw Error("cancelled"); }
  await assert.rejects(stageStream(f.dir, "test.log", broken()), /cancelled/);
  const image = png(2, 2, () => [0, 1, 2]);
  for (const [name, data] of [
    ["x.pdf", image], ["x.jpg", image], ["x.webp", image], ["x.png", image.subarray(0, 33)],
    ["x.gif", Buffer.from("GIF89a")], ["x.pdf", Buffer.from("%PDF-1.7\n%%EOF")],
    ["x.wav", Buffer.alloc(44)], ["x.mp4", Buffer.alloc(16)], ["x.mp3", Buffer.from("ID3")],
    ["x.log", Buffer.alloc(8)], ["x.log", Buffer.from([0xc3])], ["x.txt", Buffer.from([0xfe, 0xff])],
    ["file.svg", image], ["x.txt", Buffer.alloc(0)], ["../x.png", image],
  ] as const) await assert.rejects(stageStream(f.dir, name, chunks(data)));
  const temp = await stageStream(f.dir, "x.txt", chunks(Buffer.from("staged")));
  temp.discard(); temp.discard();
  assert.throws(temp.commit);
  assert.deepEqual(readdirSync(f.dir), []);
});

test("corrupt objects cannot be read, deduplicated or exported; existing name stays untouched", async () => {
  using f = fixture();
  const data = Buffer.from("text\n");
  const obj = await stageStream(f.dir, "a.log", chunks(data));
  obj.commit();
  const { hash, bytes } = obj, original = blobPath(f.dir, hash);
  const dest = join(f.project, "备份 $a & b's.log");
  const exports = await Promise.allSettled([exportBlob(f.dir, hash, bytes, dest), exportBlob(f.dir, hash, bytes, dest)]);
  assert.deepEqual(exports.map(out => out.status).sort(), ["fulfilled", "rejected"]);
  assert.deepEqual(readFileSync(dest), data);
  writeFileSync(dest, "existing");
  await assert.rejects(exportBlob(f.dir, hash, bytes, dest));
  assert.equal(readFileSync(dest, "utf8"), "existing");
  assert.deepEqual(readFileSync(original), data);
  const pending = await stageStream(f.dir, "a.log", chunks(data));
  writeFileSync(original, "fake\n");
  assert.throws(pending.commit);
  pending.discard();
  await assert.rejects(stageStream(f.dir, "a.log", chunks(data)));
  await assert.rejects(openBlob(f.dir, hash, bytes));
  await assert.rejects(exportBlob(f.dir, hash, bytes, dest + ".txt"));
  assert.deepEqual(readdirSync(f.project), ["备份 $a & b's.log"]);
  assert.deepEqual(readdirSync(f.dir), [hash]);
});

test("multiple supported media formats keep their original bytes", async () => {
  using f = fixture();
  const pcm = Buffer.from("524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000", "hex");
  const mp3 = Buffer.alloc(834);
  mp3.writeUInt32BE(0xfffb9064, 0); mp3.writeUInt32BE(0xfffb9064, 417);
  for (const [name, data, mime] of [
    ["x.png", png(8, 8, () => [255, 0, 0]), "image/png"],
    ["x.gif", Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"), "image/gif"],
    ["x.pdf", pdfFile({ packed: true }), "application/pdf"],
    ["x.wav", pcm, "audio/wav"], ["x.mp3", mp3, "audio/mpeg"],
  ] as const) {
    const staged = await stageStream(f.dir, name, chunks(data));
    assert.equal(staged.mime, mime);
    staged.commit();
    assert.deepEqual(readFileSync(await openBlob(f.dir, staged.hash, staged.bytes)), data);
  }
  pcm.writeUInt16LE(8, 34);
  await assert.rejects(stageStream(f.dir, "x.wav", chunks(pcm)));
  await assert.rejects(stageStream(f.dir, "x.mp3", chunks(mp3.subarray(0, -1))));
});

test("identity pins, approved inbox and explicit human file keep same-name revisions isolated", { skip }, async () => {
  using f = fixture();
  const { project, dir } = f, name = "素材 & test's.txt";
  const p = pinRoot(project);
  assert.throws(() => pinInbox(p));
  mkdirSync(join(project, "CAM-Inbox"));
  const inbox = pinInbox(p), file = join(inbox.path, name);
  writeFileSync(file, "old");
  const first = await stageInbox(dir, p, inbox, name);
  first.commit();
  writeFileSync(file, "new");
  const second = await stageFile(dir, file);
  second.commit();
  assert.notEqual(first.hash, second.hash);
  assert.equal(readFileSync(await openBlob(dir, first.hash, first.bytes), "utf8"), "old");
  assert.equal(readFileSync(file, "utf8"), "new");
  const racing = stageInbox(dir, p, inbox, name);
  renameSync(file, file + ".old");
  writeFileSync(file, "new");
  await assert.rejects(racing);
  for (const bad of ["../a.txt", "dir/b.txt", "dir\\b.txt", "NUL.txt", "a:ads.txt", ".\\a.txt", file, "a.txt."]) {
    await assert.rejects(stageInbox(dir, p, inbox, bad));
  }
  if (process.platform === "win32") {
    await assert.rejects(stageInbox(dir, p, inbox, name.toUpperCase()));
    const writer = openSync(file, "r+");
    try { await assert.rejects(stageInbox(dir, p, inbox, name)); }
    finally { closeSync(writer); }
  }
  renameSync(inbox.path, inbox.path + "-old");
  mkdirSync(inbox.path);
  writeFileSync(file, "new");
  await assert.rejects(stageInbox(dir, p, inbox, name));
  renameSync(project, project + "-old");
  mkdirSync(project);
  assert.throws(() => checkRoot(p));
  assert.equal(blobHashes(dir).length, 2);
});

test("reject over-limit files before copying", { skip }, async () => {
  using f = fixture();
  const path = join(f.project, "huge.txt");
  writeFileSync(path, "x");
  truncateSync(path, MAX_BLOB_BYTES + 1);
  await assert.rejects(stageFile(f.dir, path));
  assert.deepEqual(readdirSync(f.dir), []);
});

function link(t: TestContext, make: () => void) {
  try { make(); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    t.skip("link creation privilege unavailable");
    return false;
  }
}

test("a directory link cannot authorize an outside source or redirect a vault", { skip }, async t => {
  using f = fixture();
  const inbox = join(f.project, "CAM-Inbox"), outside = join(f.root, "external.txt");
  writeFileSync(outside, "private");
  if (!link(t, () => symlinkSync(f.root, inbox, process.platform === "win32" ? "junction" : "dir"))) return;
  assert.throws(() => pinInbox(pinRoot(f.project)));
  await assert.rejects(stageFile(f.dir, join(inbox, "external.txt")));
  assert.throws(() => vaultDir(inbox, key, true));
  assert.deepEqual(readdirSync(f.dir), []);
});

test("hard-linked files fail the one-link check even in a pinned inbox", { skip }, async t => {
  using f = fixture();
  const inbox = join(f.project, "CAM-Inbox"), outside = join(f.root, "external.txt");
  mkdirSync(inbox);
  writeFileSync(outside, "private");
  if (!link(t, () => linkSync(outside, join(inbox, "alias.txt")))) return;
  const root = pinRoot(f.project);
  await assert.rejects(stageInbox(f.dir, root, pinInbox(root), "alias.txt"));
  await assert.rejects(stageFile(f.dir, outside));
});

test("the native streaming reader and export can exceed the playback buffer", {
  skip: skip || process.env.CAM_TEST_VIDEO !== "1",
}, async () => {
  using f = fixture();
  const file = join(f.project, "large.log"), dest = join(f.project, "export.log");
  const block = Buffer.alloc(256 * 1024, 65), sha = createHash("sha256"), fd = openSync(file, "wx");
  try {
    for (let i = 0; i < 260; i++) {
      assert.equal(writeSync(fd, block), block.length);
      sha.update(block);
    }
  } finally { closeSync(fd); }
  const snapshot = await stageFile(f.dir, file);
  snapshot.commit();
  assert.equal(snapshot.bytes, 65 * 1024 ** 2);
  assert.equal(snapshot.hash, sha.digest("hex"));
  await exportBlob(f.dir, snapshot.hash, snapshot.bytes, dest);
  assert.equal(statSync(dest).size, snapshot.bytes);
});

test("real encoder output and rejection of an external MP4 reference", { skip: process.env.CAM_TEST_VIDEO !== "1" }, async () => {
  using f = fixture();
  const { silent, multi } = videoEdges();
  for (const video of [silent, multi]) (await stageStream(f.dir, "x.mp4", chunks(video))).discard();
  const malformed = Buffer.from(silent);
  const url = malformed.indexOf("url ");
  assert(url > 0);
  malformed.writeUInt32BE(0, url + 4);
  await assert.rejects(stageStream(f.dir, "x.mp4", chunks(malformed)));
  for (const [codec, ext] of [["mjpeg", "jpg"], ["libwebp", "webp"]]) {
    const data = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=s=32x32",
      "-frames:v", "1", "-c:v", codec, "-f", "image2pipe", "pipe:1"], { windowsHide: true, timeout: 15000 });
    (await stageStream(f.dir, "x." + ext, chunks(data))).discard();
  }
});
