// A synthetic App supplies read_file results. Only this fixture opens the files.
// The adapter receives the same deterministic, opaque paths on every OS.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { rewriteAntigravityStream, rewritePlatformRequest } from "../../plugin/src/adapters/protocols/any.ts";
import { antigravityRequestReader } from "../../plugin/src/adapters/protocols/gemini/request-reader.ts";
import { CORE_FETCH_REF_MARKER } from "../../plugin/src/core/request-index.ts";
import { callPlatformTool } from "../../plugin/src/mcp-core.ts";
import { makeVideoBank, videoEdges } from "./c6-scene.ts";

type Json = Record<string, any>;
type Cut = { mp4: Buffer; mp3: Buffer; png: Buffer };
const mime = { png: "image/png", mp3: "audio/mpeg", mp4: "video/mp4" };
const names = ["png", "mp3", "mp4"] as const;
const read = { name: "read_file" };
const fetch = { name: "cam_view_image", description: CORE_FETCH_REF_MARKER };
const user = (text: string) => ({ role: "user", parts: [{ text }] });
const reply = { role: "model", parts: [{ text: "Reviewed." }] };
const prompt = user("Review each new cut, the art and its soundtrack.");
const next = user("Compare the first and the final cut.");
const route = "/v1internal:streamGenerateContent";

function host(root: string) {
  const pair = (base: string, kind: keyof Cut, missing = false) => {
    const file = base + "." + kind;
    const Path = "C:/fixture/" + file;
    const call = { functionCall: { ...read, args: { Path } }, thoughtSignature: "fixture" };
    const output = missing ? "File not found" : "Showing binary file of type " + mime[kind];
    const parts = missing ? [] : [{
      inlineData: { mimeType: mime[kind], data: readFileSync(join(root, file)).toString("base64") },
      ...(kind === "mp4" && { videoMetadata: { contentLayers: ["FRAMES", "AUDIO"] }, mediaProcessing: "STATIC" }),
    }];
    return [{ role: "model", parts: [call] }, { role: "user", parts: [{ functionResponse: { ...read, response: { output }, parts } }] }];
  };
  const send = (contents: Json[], index = root, streamed = false) => {
    const before = Buffer.from(JSON.stringify({ request: { contents, tools: [{ functionDeclarations: [read, fetch] }] } }));
    const out = rewritePlatformRequest("antigravity", route, before, undefined, "synthetic", index, "en");
    if (streamed) {
      const reader = antigravityRequestReader();
      for (let i = 0; i < before.length; i += 8191) reader.write(before.subarray(i, i + 8191));
      const result = rewriteAntigravityStream(reader, reader.finish(), "synthetic", index, "en", 64 * 1024 * 1024);
      assert.ok(result.raw.equals(out.body), "streamed and buffered App requests diverged");
    }
    return { before, after: out.body, sent: JSON.parse(out.body.toString()).request.contents as Json[],
      folded: out.report.omittedMedia ?? 0, pictures: out.report.replaced?.length ?? 0 };
  };
  return { pair, send };
}

function sizes(before: Buffer, after: Buffer) {
  return { before: before.length, after: after.length, gzipBefore: gzipSync(before).length, gzipAfter: gzipSync(after).length };
}

function trajectory(cuts: Cut[], overwrite: boolean) {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-a1-edits-"));
  const { pair, send } = host(dir.path);
  const base = (i: number) => overwrite ? "current" : "edit-" + (i + 1).toString().padStart(2, "0");
  const history: Json[] = [prompt];
  const sameTurn = { requests: 0, before: 0, after: 0, gzip: 0, mediaCopies: 0 };
  for (const [i, cut] of cuts.entries()) {
    for (const kind of names) {
      writeFileSync(join(dir.path, base(i) + "." + kind), cut[kind]);
      history.push(...pair(base(i), kind));
    }
    const { before, after } = send(history, dir.path, i === cuts.length - 1);
    assert.ok(before.equals(after), "changed an in-progress turn");
    sameTurn.requests++;
    sameTurn.before += before.length;
    sameTurn.after += after.length;
    sameTurn.gzip += gzipSync(after).length;
    sameTurn.mediaCopies += (i + 1) * names.length;
  }
  history.push(reply, next);
  const retired = send(history, dir.path, true);
  assert.ok(retired.after.equals(send(history).after), "retry changed");
  assert.equal(retired.pictures, cuts.length);
  assert.equal(retired.folded, overwrite ? 0 : 2 * cuts.length);
  const refs: string[] = [];
  for (const [i, cut] of cuts.entries()) {
    for (const [j, kind] of names.entries()) {
      const pos = 2 + 6 * i + 2 * j;
      const result = retired.sent[pos].parts[0].functionResponse;
      if (kind === "png") {
        const ref = result.response.output.match(/IMG-\d{3,}-[0-9A-F]{24}/)?.[0];
        assert.ok(ref);
        refs.push(ref);
        const back = callPlatformTool("antigravity", fetch.name, { ids: [ref] }, dir.path);
        const original = back.content.find((p: Json) => p.type === "image");
        assert.ok(original && cut.png.equals(Buffer.from(original.data, "base64")));
        assert.deepEqual(result.parts, []);
      } else if (overwrite) {
        assert.deepEqual(retired.sent[pos], history[pos]);
        assert.ok(cut[kind].equals(Buffer.from(result.parts[0].inlineData.data, "base64")));
      } else {
        assert.deepEqual(result.parts, []);
        assert.match(result.response.output, /read_file/);
      }
    }
  }
  // Simulated host re-reads exactly what still exists. Never substitute the
  // latest contents for an unavailable first revision.
  const compare: Json[] = [];
  for (const i of overwrite ? [cuts.length - 1] : [0, cuts.length - 1]) {
    for (const kind of ["mp4", "mp3"] as const) {
      const reread = pair(base(i), kind);
      const data = (reread[1] as Json).parts[0].functionResponse.parts[0].inlineData.data;
      assert.ok(cuts[i][kind].equals(Buffer.from(data, "base64")));
      compare.push(...reread);
    }
  }
  const checked = send([...history, ...compare], dir.path, true);
  assert.deepEqual(checked.sent.slice(history.length), compare);
  assert.deepEqual(checked.sent.slice(0, history.length), retired.sent);
  return { sameTurn, followUp: { ...sizes(retired.before, retired.after), imagesRetrieved: refs.length, avOmitted: retired.folded },
    comparison: { ...sizes(checked.before, checked.after), stableHistory: true, nativeRereads: compare.length / 2,
      firstAVFrom: overwrite ? "request-history" : "fixture-files" } };
}

function boundaries(cut: Cut, silent: Buffer) {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-a1-move-"));
  const { pair, send } = host(dir.path);
  writeFileSync(join(dir.path, "old.mp4"), silent);
  writeFileSync(join(dir.path, "original.mp3"), cut.mp3);
  const clip = pair("old", "mp4"), audio = pair("original", "mp3");
  const history = [prompt, ...clip, ...audio, reply, next];
  const ordinary = send(history);
  assert.equal(ordinary.folded, 2);
  renameSync(join(dir.path, "old.mp4"), join(dir.path, "moved.mp4"));
  // A new index can still use history. There is no watcher and no ability to
  // infer a rename before the host reports failure at the original path.
  using fresh = mkdtempDisposableSync(join(tmpdir(), "cam-a1-fresh-"));
  assert.ok(send(history, fresh.path, true).after.equals(ordinary.after));
  const missed = pair("old", "mp4", true);
  const moved = pair("moved", "mp4");
  const back = send([...history, ...missed, ...moved], fresh.path, true);
  assert.equal(back.folded, 1);
  assert.deepEqual(back.sent.slice(1, 3), clip);
  assert.deepEqual(back.sent.slice(-4), [...missed, ...moved]);
  const lost = send([next, ...missed], fresh.path);
  assert.ok(lost.after.equals(lost.before));
  const direct = { role: "user", parts: [...prompt.parts, ...[clip, audio].map(p => (p[1] as Json).parts[0].functionResponse.parts[0])] };
  const upload = send([direct, reply, next]);
  assert.ok(upload.after.equals(upload.before));
  return { directAVUnchanged: true, silentIsWhole: true, renameDetectedBeforeReread: false,
    failedReadRestoresFromHistory: true, missingHistoryRestored: false };
}

export function exercise(cuts: Cut[], silent: Buffer) {
  assert.ok(cuts.length >= 2);
  return { overwrite: trajectory(cuts, true), separate: trajectory(cuts, false), limits: boundaries(cuts[0], silent),
    modelRequests: 0, cacheHitRate: null };
}

export function scenes() {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cam-a1-media-"));
  const cuts = makeVideoBank().map(({ data: mp4, flash, knock }) => {
    writeFileSync(join(dir.path, "cut.mp4"), mp4);
    // A two-second storyboard with separate flash and knock cue marks.
    const cues = [flash, knock].map((s, i) =>
      `drawbox=x=${Math.round(s * 160)}:y=${154 + i * 12}:w=4:h=10:color=${i ? "yellow" : "white"}:t=fill`).join(",");
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", "cut.mp4", "-map", "0:v", "-frames:v", "1",
      "-vf", cues, "-update", "1", "frame.png", "-map", "0:a", "-c:a", "libmp3lame", "mix.mp3"],
      { cwd: dir.path, windowsHide: true, timeout: 15000 });
    return { mp4, mp3: readFileSync(join(dir.path, "mix.mp3")), png: readFileSync(join(dir.path, "frame.png")) };
  });
  const unique = (kind: keyof Cut) => new Set(cuts.map(c => c[kind].toString("base64"))).size;
  assert.deepEqual(names.map(unique), [24, 4, 24]);
  return { unique: Object.fromEntries(names.map(k => [k, unique(k)])), ...exercise(cuts, videoEdges().silent) };
}

if (import.meta.main) console.log(JSON.stringify(scenes(), null, 2));
