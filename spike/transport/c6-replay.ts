// node spike/transport/c6-replay.ts
// node spike/transport/c6-replay.ts --default-http
// Synthetic Code Mode. An in-memory recipient reads real zstd request bodies
// and masked PMD frames. No host CLI, network, tokenizer or model cache.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { decodeBody, encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { WsDecoder, wsFrameAsync } from "../../plugin/src/core/engine/ws-frames.ts";
import { decodeVideo } from "../../plugin/src/core/media/video-decode.ts";
import { videoFixture } from "../src/media-video-fixture.ts";
import { anchor, firstGroup } from "./astra-cycle.ts";
import { sharedPrefix } from "./c5-replay.ts";
import { makeVideoBank, verifySync } from "./c6-scene.ts";

type Json = Record<string, any>;
type Arm = "keep" | "wide" | "ws" | "default";
type Change = { at: number; reason: string; exited: number[]; context: number; jsonBytes: number };
type Reference = { frames: string[]; track: string };
const bytes = (q: Json) => Buffer.from(JSON.stringify(q));
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const targets = (n: number) => n % 4 ? [n] : [anchor[n / 4 - 1], n];
const MiB = 1024 ** 2;
const frameCount = 20;
const png = "data:image/png;base64,", wav = "data:audio/wav;base64,";

// Decode each original before any overwrite. Verify the independent event
// schedule once, then demand the exact ordered bytes on every delivery.
function reference(cut: ReturnType<typeof makeVideoBank>[number]): Reference {
  const page = decodeVideo(cut.data, { mode: "av", limit: frameCount });
  assert(page.audio && !page.next);
  assert.deepEqual(page.frames.map(f => f.time), Array.from({ length: frameCount }, (_, i) => i / 10));
  verifySync(page.frames, page.audio.data, cut);
  return { frames: page.frames.map(f => digest(f.data)), track: digest(page.audio.data) };
}

function check(url: string, prefix: string, hash: string, where: string) {
  assert(typeof url === "string" && url.startsWith(prefix), where);
  const data = Buffer.from(url.slice(prefix.length), "base64");
  assert.equal(digest(data), hash, where);
  return data.length;
}

// Under the normal HTTP soft target, the fixture's actual PNG sizes can
// trigger earlier capacity exits. Compare with the last completed request.
// An exit belongs to one tool result, not to every use of that revision.
export function defaultExits(input: Json[], previous: Json[]) {
  const results = (rows: Json[]) => rows.filter(row => row.type === "custom_tool_call_output");
  const before = results(previous), now = results(input);
  assert.equal(now.length, before.length + 1);
  const exited = new Set<number>(), fresh: number[] = [];
  const omitted = (row: Json) => row.output.every((p: Json) => p.type === "input_text");
  let retainedSingle = false;
  for (const [i, row] of now.entries()) {
    const n = i + 1, prior = before[i];
    if (prior) assert.equal(row.call_id, prior.call_id);
    if (prior && omitted(prior)) {
      assert(omitted(row), "Reintroduced result " + n);
      assert.deepEqual(row.output, prior.output);
    } else if (omitted(row)) {
      assert(prior && n % 4, "Omitted a new result or comparison " + n);
      assert(!retainedSingle, "Skipped a more recent single before an older one");
      fresh.push(n);
    }
    if (omitted(row)) exited.add(n);
    else if (n % 4) retainedSingle = true;
  }
  return { exited, fresh };
}

// Validate all results, even those inherited through previous_response_id.
// Only bytes inside the current request count towards transport totals.
export function verifyContext(input: Json[], calls: string[], refs: Reference[], arm: Arm, exited?: Set<number>) {
  const rows = input.filter(r => r.type === "custom_tool_call" || r.type === "custom_tool_call_output");
  assert.equal(rows.length, calls.length * 2);
  const first = firstGroup(calls.length, arm === "wide" || arm === "default" ? "wide" : "keep");
  const totals = { context: 0, frames: 0, tracks: 0, pngBytes: 0, wavBytes: 0 };
  for (const [i, id] of calls.entries()) {
    const n = i + 1, call = rows[2 * i], result = rows[2 * i + 1];
    assert(call.type === "custom_tool_call" && result.type === "custom_tool_call_output" &&
      call.call_id === id && result.call_id === id, "Wrong call at result " + n);
    const output: Json[] = result.output;
    if ((n < first && n % 4) || exited?.has(n)) {
      assert(output.every(p => p.type === "input_text"), "Media left in omitted result " + n);
      assert.match(output.at(-1)!.text, /Video attached here in an earlier completed request/);
      continue;
    }
    const order = targets(n);
    // Script completion, then a heading and a timestamped pair per frame
    // followed by the sample bounds and WAV for that same edit.
    assert.equal(output.length, 1 + order.length * (1 + 2 * (frameCount + 1)), "Incomplete result " + n);
    let position = 0;
    function label() {
      const p = output[position++];
      assert.equal(p.type, "input_text");
      return p.text as string;
    }
    assert.equal(label(), "Script completed");
    const sent = arm !== "ws" || n === calls.length;
    for (const [j, revision] of order.entries()) {
      const ref = refs[revision - 1];
      const where = "result " + n + ", revision " + revision;
      const heading = label();
      assert(heading.startsWith("Attached video #" + (j + 1) + " revision " + revision + ","), where);
      assert.match(heading, /page \[0,2\)s, requested range ends here\. 20 consecutive frames/);
      for (let k = 0; k < frameCount; k++) {
        assert(label().endsWith(" at " + k / 10 + "s"), where + ", timestamp " + k);
        const p = output[position++];
        assert.equal(p.type, "input_image", where);
        const size = check(p.image_url, png, ref.frames[k], where + ", frame " + k);
        if (sent) { totals.frames++; totals.pngBytes += size; }
      }
      assert.match(label(), /^Audio track 1, \[0,2\)s, samples \[0,48000\) at 24000 Hz/);
      const p = output[position++];
      assert.equal(p.type, "input_audio", where);
      const size = check(p.audio_url, wav, ref.track, where + ", track");
      if (sent) { totals.tracks++; totals.wavBytes += size; }
      totals.context++;
    }
  }
  return totals;
}

async function replay(bank: ReturnType<typeof makeVideoBank>, refs: Reference[], arm: Arm) {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-c6-"));
  // The fixed-window controls have room for all 30 clips. The separate
  // default HTTP run exercises the normal 32 MiB replay target.
  using f = arm === "default" ? videoFixture(temp.path) : videoFixture(temp.path, 256 * MiB, 96 * MiB);
  const changes: Change[] = [];
  const turn = f.begin("Review video and audio in each take.mp4. Compare with earlier edits.");
  const { peer } = turn;
  const socket = arm === "ws" ? new WsTurn({
    threadId: peer.session, sessionsDir: join(temp.path, "home", "sessions"),
    dir: join(temp.path, "state", "selection"), audioWs: f.relay.websocket(peer),
  }) : undefined;
  const decoder = new WsDecoder({ masked: true, deflate: true, maxBytes: 32 * MiB });
  const totals = { requests: 0, linked: 0, first: 0, frames: 0, tracks: 0, repeatedFrames: 0, repeatedTracks: 0,
    pngBytes: 0, wavBytes: 0, jsonBytes: 0, wireBytes: 0, peakJsonBytes: 0, peakWireBytes: 0,
    peakContextClips: 0, cumulativeContextClips: 0, sharedPrefixClips: 0, outsidePrefixClips: 0,
    intactPrefixes: 0, changedAt: [] as number[] };
  const calls: string[] = [];
  let previous: Json[] = [], responseId: string | undefined;
  for (let n = 0; n <= bank.length; n++) {
    const archived = readFileSync(f.path), q = f.request();
    let raw: Buffer, wire: Buffer, complete: (() => boolean) | undefined, counts: Json | undefined;
    if (socket) {
      const request = bytes({ type: "response.create", model: q.model, previous_response_id: responseId,
        client_metadata: { thread_id: peer.session, turn_id: peer.turn }, input: responseId ? q.input.slice(-1) : q.input });
      const { data, stats } = await socket.prepare(request);
      assert.equal(stats.delta, !!responseId);
      counts = stats.rewrite.audio;
      wire = await wsFrameAsync(1, data, { masked: true, deflate: true });
      socket.checkSelection();
      const messages = await decoder.pushAsync(wire);
      assert.equal(messages.length, 1);
      assert(messages[0].compressed && messages[0].opcode === 1 && decoder.atBoundary);
      raw = messages[0].data;
    } else {
      const edit = await turn.edit();
      assert.equal(edit.counts.missing, 0);
      counts = edit.counts;
      wire = encodeBody(edit.raw, "zstd");
      assert(edit.commit());
      complete = edit.complete;
      raw = decodeBody(wire, "zstd")!;
    }
    assert(archived.equals(readFileSync(f.path)));
    const sent = JSON.parse(raw.toString());
    assert.equal(sent.model, q.model);
    assert.equal(sent.previous_response_id, socket ? responseId : undefined);
    if (socket && responseId) {
      assert.equal(sent.input.length, 1);
      totals.linked++;
    }
    const input: Json[] = sent.previous_response_id ? previous.concat(sent.input) : sent.input;
    const shared = sharedPrefix(previous, input);
    if (n && shared.intact) totals.intactPrefixes++;
    if (n && !shared.intact) totals.changedAt.push(n);
    const exits = arm === "default" && n ? defaultExits(input, previous) : undefined;
    const received = verifyContext(input, calls, refs, arm, exits?.exited);
    const { context, frames, tracks } = received, first = n ? targets(n).length : 0;
    assert.equal(tracks, socket ? first : context);
    assert.equal(frames, frameCount * tracks);
    assert(counts);
    if (exits) {
      assert.equal(counts.omitted, exits.exited.size);
      assert.equal(counts.groups, n - exits.exited.size);
      assert.equal(!shared.intact, exits.fresh.length > 0);
      if (exits.fresh.length) changes.push({ at: n, reason: counts.reason,
        exited: exits.fresh, context, jsonBytes: raw.length });
    }
    assert.deepEqual([counts.clips, counts.frames, counts.pixels, counts.decoded],
      [tracks, frames, context * frameCount * 320 * 180, context * 96044]);
    if (socket) assert.deepEqual([counts.inherited, counts.resident, counts.residentFrames],
      [context - tracks, context, context * frameCount]);
    totals.requests++;
    totals.first += first;
    totals.frames += frames;
    totals.tracks += tracks;
    totals.repeatedFrames += frames - first * frameCount;
    totals.repeatedTracks += tracks - first;
    totals.pngBytes += received.pngBytes;
    totals.wavBytes += received.wavBytes;
    totals.jsonBytes += raw.length;
    totals.wireBytes += wire.length;
    totals.peakJsonBytes = Math.max(totals.peakJsonBytes, raw.length);
    totals.peakWireBytes = Math.max(totals.peakWireBytes, wire.length);
    totals.peakContextClips = Math.max(totals.peakContextClips, context);
    totals.cumulativeContextClips += context;
    totals.sharedPrefixClips += shared.clips;
    totals.outsidePrefixClips += context - shared.clips;

    // Each response requests the next edit. Its output first appears in
    // the following request. The old take always precedes the new one.
    const call = n < bank.length ? turn.call(targets(n + 1).map(revision => ({
      file: "take.mp4", mode: "av", limit: frameCount, ...(revision === n + 1 ? {} : { revision }),
    }))) : undefined;
    const item = call ? f.request().input.at(-1)! : { type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "Done.", annotations: [] }] };
    if (call) {
      assert(item.type === "custom_tool_call" && item.call_id && !calls.includes(item.call_id));
      calls.push(item.call_id);
    }
    responseId = "resp_" + n;
    if (socket) {
      assert.equal(socket.observe(bytes({ type: "response.output_item.done", response_id: responseId,
        output_index: 0, item })), false);
      assert.equal(socket.observe(bytes({ type: "response.completed",
        response: { id: responseId, status: "completed", output: [item] } })), !call);
    } else if (n) assert(complete?.());
    previous = input.concat(item);
    if (call) {
      f.save(bank[n].data);
      try { await call.finish(); }
      catch (cause) { throw Error(arm + " could not prepare revision " + (n + 1), { cause }); }
    }
  }
  decoder.finish();
  turn.end();
  assert.equal(f.status().versions, bank.length);
  assert.doesNotMatch(readFileSync(f.path, "utf8"), /input_(audio|image)|data:(audio|image|video)|Video attached here/);
  if (import.meta.main) console.error(arm, totals.requests, "requests,", totals.wireBytes, "wire bytes");
  return arm === "default" ? { ...totals, changes } : totals;
}

async function benchmark<T>(run: (bank: ReturnType<typeof makeVideoBank>, refs: Reference[]) => Promise<T>) {
  const bank = makeVideoBank();
  assert.equal(bank.length, 24);
  const refs = bank.map(reference);
  const { CAM_VIDEO_TRIAL, CAM_AUDIO_WS, CAM_AUDIO_WINDOW } = process.env;
  try {
    process.env.CAM_VIDEO_TRIAL = "1";
    return { sourceMp4Bytes: bank.reduce((sum, cut) => sum + cut.data.length, 0),
      ...await run(bank, refs), cachedTokens: null };
  } finally {
    for (const [key, value] of Object.entries({ CAM_VIDEO_TRIAL, CAM_AUDIO_WS, CAM_AUDIO_WINDOW })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export function compare() {
  return benchmark(async (bank, refs) => {
    process.env.CAM_AUDIO_WS = "1";
    process.env.CAM_AUDIO_WINDOW = "wide";
    const wsPmd = await replay(bank, refs, "ws");
    process.env.CAM_AUDIO_WS = "0";
    const httpWide = await replay(bank, refs, "wide");
    process.env.CAM_AUDIO_WINDOW = "keep";
    const httpKeep = await replay(bank, refs, "keep");
    return { httpKeep, httpWide, wsPmd };
  });
}

export function defaultHttp() {
  return benchmark(async (bank, refs) => {
    delete process.env.CAM_AUDIO_WS;
    delete process.env.CAM_AUDIO_WINDOW;
    return { httpDefault: await replay(bank, refs, "default") };
  });
}

if (import.meta.main) {
  const options = process.argv.slice(2);
  if (options.length) assert.deepEqual(options, ["--default-http"]);
  const result = options.length ? await defaultHttp() : await compare();
  console.log(JSON.stringify({ node: process.version, zstd: process.versions.zstd,
    zlib: process.versions.zlib, ...result }, null, 2));
}
