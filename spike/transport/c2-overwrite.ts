// node spike/transport/c2-overwrite.ts [--installed]
// Offline only. Requires FFmpeg. The second process receives the reference
// bytes for assertions, but the file under the authorized root is gone.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { pluginCacheDir } from "../../plugin/src/cam.ts";
import { buildOf, versionOf } from "../../plugin/src/engine.ts";
import type { MediaStore } from "../../plugin/src/core/media/store.ts";
import type { AudioCall, AudioChoice, MediaProject } from "../../plugin/src/core/media/types.ts";

const installed = process.argv.includes("--installed");
const src = installed ? join(pluginCacheDir(versionOf()!),"src") : join(import.meta.dirname,"../../plugin/src");
const build=buildOf(src);
assert(build && build===buildOf(),"Cache and workspace builds must match");
const { MediaStore: Store }: typeof import("../../plugin/src/core/media/store.ts") =
  await import(pathToFileURL(join(src,"core/media/store.ts")).href);
const file = "混音/对白.wav", rate = 16000, frames = 2 * rate, overwrites = 64;
type Take = { revision: number; version: string; channels: number; raw: Buffer };
type Run = { project: MediaProject; data: string; epoch: string; cutoff: number; takes: Take[] };
let phase = "setup", revision = 0;

function next(run: Run, turn: number, thread = "main"): AudioCall {
  const cutoff = ++run.cutoff;
  return { ...run.project, epoch: run.epoch, thread, window: "initial", turn: String(turn), cutoff,
    item: "item-" + cutoff, call: "call-" + cutoff, route: "offline", model: "fixture", engine: String(process.pid) };
}

function render(path: string, n: number): Take {
  const channels = 1 + n % 2, pitch = 180 + 11 * n, beat = 2 + n % 7, gain = (2 + n % 5) / 10;
  const tone = (hz: number) => `${gain}*sin(2*PI*${hz}*t)*(0.6+0.4*cos(2*PI*${beat}*t))`;
  const wave = channels === 1 ? tone(pitch) : tone(pitch) + "|" + tone(pitch + 71);
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i",
    `aevalsrc=${wave}:s=${rate}:d=2`, "-c:a", "pcm_s16le", "-fflags", "+bitexact", path],
    { windowsHide: true, stdio: "ignore", timeout: 10000 });
  const raw = readFileSync(path);
  // Bitexact output omits LIST/INFO, leaving a fixed PCM16 header.
  assert.equal(raw.length, 44 + frames * channels * 2);
  assert.equal(raw.toString("ascii", 36, 40), "data");
  assert.equal(raw.readUInt16LE(22), channels);
  assert.equal(raw.readUInt32LE(24), rate);
  return { revision: n, version: "", channels, raw };
}

// Build the reference directly from the FFmpeg export, independent of CAM's
// parser and range conversion. Compare every byte, including interleaving.
function expected(take: Take, first: number, last: number) {
  if (first === 0 && last === frames) return take.raw;
  const stride = take.channels * 2;
  const wav = Buffer.concat([take.raw.subarray(0, 44), take.raw.subarray(44 + first * stride, 44 + last * stride)]);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}

type Target = { take: Take; choice: AudioChoice; first?: number; last?: number };
function verify(store: MediaStore, call: AudioCall, picks: Target[]) {
  const group = store.prepare(call, picks.map(p => p.choice));
  const restored = store.restore(call, group.receipt);
  assert.equal(group.views.length, picks.length);
  assert.equal(restored.length, picks.length);
  picks.forEach(({ take, first = 0, last = frames }, part) => {
    const { view, data } = restored[part];
    assert.deepEqual(view, group.views[part]);
    assert.equal(view.part, part);
    assert.equal(view.revision, take.revision);
    assert(view.version);
    if (take.version) assert.equal(view.version, take.version);
    assert.equal(view.recovery, "snapshot");
    assert.equal(view.exact, first === 0 && last === frames);
    assert.deepEqual([view.rate, view.channels, view.frames, view.first, view.last],
      [rate, take.channels, frames, first, last]);
    assert(data.equals(expected(take, first, last)));
  });
  return group;
}

function capture(root: string) {
  const project: MediaProject = { host: "codex", actor: "a".repeat(64), project: join(root, "雨夜") };
  const path = join(project.project, file), data = join(root, "data");
  mkdirSync(dirname(path), { recursive: true });
  const store = new Store(data);
  try {
    assert.equal(store.access(project), null);
    const run: Run = { project, data, epoch: store.grant(project), cutoff: 0, takes: [] };
    let renderMs = 0, readMs = 0;
    for (let n = 1; n <= overwrites + 1; n++) {
      revision = n;
      phase = "ffmpeg";
      const start = performance.now();
      const take = render(path, n);
      const rendered = performance.now();
      renderMs += rendered - start;
      phase = "capture";
      const turn = 1 + Math.floor((n - 1) / 16);
      const group = verify(store, next(run, turn), [{ take, choice: { file } }]);
      readMs += performance.now() - rendered;
      take.version = group.views[0].version;
      assert(run.takes.every(old => old.version !== take.version && !old.raw.equals(take.raw)));
      run.takes.push(take);
      if (n > 1) {
        phase = "compare";
        const old = run.takes[Math.floor((n * 37 % 67) * (n - 1) / 67)];
        const pair = [{ take: old, choice: { file, revision: old.revision } },
          { take, choice: { version: take.version } }];
        verify(store, next(run, turn), n % 2 ? pair : pair.reverse());
      }
    }
    phase = "missing-revision";
    assert.throws(() => store.prepare(next(run, 5), [{ file, revision: run.takes.length + 1 }]));
    phase = "remove-source";
    unlinkSync(path);
    return { run, renderMs: Math.round(renderMs), readMs: Math.round(readMs) };
  } finally { store.close(); }
}

function replay(run: Run) {
  phase = "reopen";
  const store = new Store(run.data);
  try {
    const { project, epoch, takes } = run;
    assert.equal(store.access(project), epoch);
    const index = store.list(next(run, 6), file);
    assert.deepEqual(index.map(v => v.version), takes.map(t => t.version).reverse());
    phase = "replay";
    const checked = new Set<number>();
    for (let i = 0; i < takes.length; i++) {
      // Visit each revision once, out of order. Exercise rounding on either
      // side of a frame boundary, plus a tail without an explicit end.
      const take = takes[(i * 37) % takes.length];
      revision = take.revision;
      const first = 111 + revision * 73, last = first + 4001, tail = frames - 5000 - revision;
      verify(store, next(run, 7), [{ take, choice: { version: take.version } }]);
      verify(store, next(run, 7), [
        { take, choice: { file, revision, start: tail / rate }, first: tail },
        { take, choice: { version: take.version, start: (first - 0.3) / rate, end: (last + 0.3) / rate }, first, last },
      ]);
      checked.add(take.revision);
    }
    assert.equal(checked.size, takes.length);
    phase = "isolation";
    const foreign = next(run, 8, "other");
    assert.deepEqual(store.list(foreign), []);
    const choice = { version: takes[0].version };
    assert.throws(() => store.prepare(foreign, [choice]));
    assert.throws(() => store.prepare(next(run, 8, "other"), [{ file, revision: 1 }]));
    const call = next(run, 8);
    const group = verify(store, call, [{ take: takes[0], choice }]);
    assert.throws(() => store.restore({ ...call, thread: "other" }, group.receipt));
    phase = "revoke";
    store.revoke(project);
    assert.equal(store.access(project), null);
    assert.throws(() => store.restore(call, group.receipt));
    assert.throws(() => store.prepare(next(run, 8), [choice]));
    return { replayed: checked.size, ranges: 2 * checked.size, isolated: true, revoked: true };
  } finally { store.close(); }
}

async function trial() {
  const start = performance.now();
  using root = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-c2-"));
  const { run, renderMs, readMs } = capture(root.path);
  phase = "restart";
  const restart = performance.now();
  const child = fork(import.meta.filename, installed ? ["--replay","--installed"] : ["--replay"],
    { serialization: "advanced", timeout: 120000 });
  let result: ReturnType<typeof replay> | undefined;
  child.once("message", summary => { result = summary as ReturnType<typeof replay>; });
  child.send(run);
  const [code] = await once(child, "exit");
  assert(code === 0 && result);
  return { installed, build, grants: 1, overwrites, versions: run.takes.length, comparisons: overwrites, ...result,
    renderMs, readMs, restartReplayMs: Math.round(performance.now() - restart), totalMs: Math.round(performance.now() - start) };
}

try {
  if (process.argv[2] === "--replay" && process.send) {
    const [run] = await once(process, "message");
    process.send(replay(run));
  } else console.log(JSON.stringify(await trial()));
} catch {
  // Avoid printing paths, receipts, assertion inputs or FFmpeg arguments.
  console.error(JSON.stringify({ failed: phase, revision }));
  process.exitCode = 1;
}
