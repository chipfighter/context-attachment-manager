// Offline project grant boundary. No model, user project or real media.
import assert from "node:assert/strict";
import { closeSync, linkSync, mkdirSync, mkdtempDisposableSync, openSync, realpathSync,
  renameSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import test, { type TestContext } from "node:test";
import { checkProject, pinProject, readProjectWav } from "../../plugin/src/core/media/source.ts";

const windows = process.platform === "win32";
const skip = !windows && process.platform !== "linux";
const denied = /^Error: Project WAV unavailable or changed$/;
const invalidRoot = /^Error: Project directory unavailable or changed$/;
const wav = (sample: number) => {
  // One mono PCM16 frame at 8 kHz.
  const buf = Buffer.from("524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000", "hex");
  buf.writeInt16LE(sample, 44);
  return buf;
};

function project(t: TestContext) {
  const temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-audio-"));
  t.after(() => temp.remove());
  const dir = temp.path, work = join(dir, "工程 $a & b's"), file = join(work, "take.wav");
  mkdirSync(work);
  const root = JSON.parse(JSON.stringify(pinProject(work)));
  return { root, dir, work, file, read: (name = "take.wav") => readProjectWav(root, name) };
}

test("unverified platforms, drive roots, device paths and network shares are not projects", () => {
  for (const path of [parse(tmpdir()).root, "..", "/../outside", "C:\\test\\..\\outside", "C:here",
    "\\\\server\\share", "//host/share", "\\\\?\\C:\\project", "\\\\.\\C:\\project"]) {
    assert.throws(() => pinProject(path), invalidRoot);
  }
  if (skip) assert.throws(() => pinProject(tmpdir()), invalidRoot);
});

test("a JSON pin covers nested WAV exports, repeated overwrites and atomic replacements", { skip }, t => {
  const { work, root, read } = project(t);
  checkProject(root);
  const name = "音轨/mix $(b)/take.WAV";
  const file = join(work, name);
  mkdirSync(join(work, "音轨/mix $(b)"), { recursive: true });
  writeFileSync(file, wav(1));
  const original = read("./" + name);
  writeFileSync(file, wav(2));
  assert.deepEqual(read(name.replaceAll("/", "\\")), wav(2));
  writeFileSync(file + ".tmp", wav(3));
  renameSync(file + ".tmp", file);
  assert.deepEqual(read(name), wav(3));
  assert.deepEqual(original, wav(1));
});

test("rejects absolute names, empty components, traversal, streams, reserved names and fake WAVs", { skip }, t => {
  const { file, read } = project(t);
  writeFileSync(file, wav(1));
  for (const name of [file, "/take.wav", "..\\take.wav", "a/../take.wav", "a/./take.wav", "a//take.wav",
    "a /take.wav", "a./take.wav", "\\\\server\\share\\take.wav", "C:take.wav", "take.wav:alt.wav",
    "take.wav\0", "CON/aux.wav", "com¹.wav", "nul .wav", "a.mp3", "file:///take.wav"]) {
    assert.throws(() => read(name), denied);
  }
  writeFileSync(file, Buffer.alloc(46));
  assert.throws(() => read(), denied);
  truncateSync(file, 64 * 1024 * 1024 + 1);
  assert.throws(() => read(), denied);
});

test("a Windows case alias cannot acquire a second recording timeline", {skip:!windows}, t=>{
  const {file,read}=project(t);
  writeFileSync(file,wav(2));
  assert.deepEqual(read(),wav(2));
  assert.throws(()=>read("TAKE.WAV"),denied);
});

test("replacing the approved project invalidates checks and reads even if the WAV matches", { skip }, t => {
  const { root, work, dir, file, read } = project(t);
  writeFileSync(file, wav(1));
  renameSync(work, join(dir, "previous"));
  mkdirSync(work);
  writeFileSync(file, wav(1));
  assert.throws(() => checkProject(root), invalidRoot);
  assert.throws(() => read(), denied);
  assert.throws(() => readProjectWav({ ...root, ino: "" }, "take.wav"), denied);
});

function link(t: TestContext, make: () => void) {
  try { make(); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    t.skip("link creation privilege unavailable");
    return false;
  }
}

test("rejects a junction above the root or inside the project", { skip }, t => {
  const { dir, work, read } = project(t);
  const outside = join(dir, "outside"), alias = join(work, "alias");
  mkdirSync(join(outside, "project"), { recursive: true });
  writeFileSync(join(outside, "take.wav"), wav(1));
  if (!link(t, () => symlinkSync(outside, alias, windows ? "junction" : "dir"))) return;
  assert.throws(() => pinProject(join(alias, "project")), invalidRoot);
  assert.throws(() => read("alias/take.wav"), denied);
});

test("rejects hard links in either direction", { skip }, t => {
  const { dir, work, file, read } = project(t);
  writeFileSync(join(dir, "outside.wav"), wav(1));
  if (!link(t, () => linkSync(join(dir, "outside.wav"), file))) return;
  assert.throws(() => read(), denied);
  writeFileSync(join(work, "other.wav"), wav(2));
  linkSync(join(work, "other.wav"), join(dir, "other.wav"));
  assert.throws(() => read("other.wav"), denied);
});

test("rejects file symlinks", { skip }, t => {
  const { work, file, read } = project(t);
  const target = join(work, "other.wav");
  writeFileSync(target, wav(1));
  if (!link(t, () => symlinkSync(target, file, "file"))) return;
  assert.throws(() => read(), denied);
});

test("Windows refuses an open writer even if bytes and timestamps are stable", { skip: !windows }, t => {
  const { file, read } = project(t);
  writeFileSync(file, wav(123));
  const writer = openSync(file, "r+");
  try { assert.throws(() => read(), denied); }
  finally { closeSync(writer); }
  assert.deepEqual(read(), wav(123));
});
