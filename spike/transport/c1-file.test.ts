// Synthetic bytes only. The fixture pins a directory before any export
// exists. Content decoding is separately tested in astra-studio.test.ts.
import assert from "node:assert/strict";
import { appendFileSync, linkSync, mkdirSync, mkdtempDisposableSync, realpathSync, renameSync,
  statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { pinRoot, readPinned } from "./c1-file.ts";

const denied = /^Error: C1 source unavailable or changed$/;
const name = "take.wav";
const original = Buffer.alloc(131072, 31);
function makeLink(t: TestContext, create: () => void) {
  try { create(); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    t.skip("link creation privilege unavailable");
    return false;
  }
}

function fixture(t: TestContext) {
  const tmp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-c1-"));
  t.after(() => tmp.remove());
  const work = join(tmp.path, "project"), file = join(work, name);
  mkdirSync(work);
  const pin = JSON.parse(JSON.stringify(pinRoot(work)));
  const read = (path = name, hook?: () => void) => readPinned(work, pin, path, hook);
  return { work, file, pin, read, dir: tmp.path };
}

test("C1 root pin survives JSON and distinguishes ordinary same-name exports", t => {
  const { read, file } = fixture(t);
  assert.throws(() => read(), denied);
  writeFileSync(file, original);
  const one = read("./take.wav");
  const next = Buffer.alloc(original.length, 32);
  writeFileSync(file, next);
  assert.deepEqual(read(file), next);
  assert.deepEqual(one, original);
});

test("C1 rejects unpinned, foreign, nested, device, network, traversal and stream names", t => {
  const { work, dir, file, read } = fixture(t);
  writeFileSync(file, original);
  const outside = join(dir, name);
  writeFileSync(outside, original);
  assert.throws(() => readPinned(work, {}, name), denied);
  assert.throws(() => pinRoot("\\\\server\\share"), /root unavailable/);
  for (const candidate of [outside, "../take.wav", "..\\take.wav", "nested/take.wav", "nested/../take.wav",
    work + "/../project/take.wav", "\\\\server\\share\\take.wav", "//host/take.wav", "\\\\?\\C:\\take.wav",
    "file:///take.wav", "take.wav:stream.wav", "CON.wav", "COM¹.wav", "NUL .wav", "take.mp3", "take.wav\0"]) {
    assert.throws(() => read(candidate), denied);
  }
});

test("C1 replacing the granted directory with another at the same path invalidates the pin", t => {
  const { dir, work, read, file } = fixture(t);
  writeFileSync(file, original);
  renameSync(work, join(dir, "old"));
  mkdirSync(work);
  writeFileSync(file, original);
  assert.throws(() => read(), denied);
});

test("C1 refuses a junction or symbolic directory above the project", t => {
  const { dir } = fixture(t);
  const alias = join(dir, "alias"), parent = join(dir, "parent");
  mkdirSync(join(parent, "project"), { recursive: true });
  if (!makeLink(t, () => symlinkSync(parent, alias, process.platform === "win32" ? "junction" : "dir"))) return;
  assert.throws(() => pinRoot(join(alias, "project")), /root unavailable/);
});

test("C1 refuses a hard link even for the original name", t => {
  const { dir, file, read } = fixture(t);
  writeFileSync(file, original);
  if (!makeLink(t, () => linkSync(file, join(dir, name)))) return;
  assert.throws(() => read(), denied);
});

test("C1 refuses a symbolic file even if its target is local", t => {
  const { dir, file, read } = fixture(t);
  const target = join(dir, name);
  writeFileSync(target, original);
  if (!makeLink(t, () => symlinkSync(target, file, "file"))) return;
  assert.throws(() => read(), denied);
});

test("C1 rejects a foreign volume before touching the requested file", t => {
  const { work, read } = fixture(t);
  if (statSync(work).dev === statSync(import.meta.dirname).dev) return t.skip("test and temp share a volume");
  using other = mkdtempDisposableSync(join(import.meta.dirname, "cam-c1-"));
  const file = join(other.path, name);
  writeFileSync(file, original);
  assert.throws(() => read(file), denied);
});

for (const change of ["overwrite", "rename", "truncate", "append"]) {
  test("C1 rejects " + change + " after reading the first chunk", t => {
    const { work, file, read } = fixture(t);
    writeFileSync(file, original);
    let changed = false;
    assert.throws(() => read(name, () => {
      if (change === "rename") {
        renameSync(file, join(work, "old.wav"));
        writeFileSync(file, original);
      } else if (change === "append") appendFileSync(file, "extra");
      else writeFileSync(file, Buffer.alloc(change === "truncate" ? 1 : original.length, 42));
      changed = true;
    }), denied);
    assert(changed, "fixture never completed the change");
  });
}
