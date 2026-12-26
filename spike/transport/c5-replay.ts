// node spike/transport/c5-replay.ts
// Synthetic Code Mode only. The in-memory provider receives masked PMD
// frames or zstd bodies. No CLI, network, model or cache simulation.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { decodeBody, encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { WsDecoder, wsFrameAsync } from "../../plugin/src/core/engine/ws-frames.ts";
import { audioFixture } from "../src/media-relay-fixture.ts";
import { anchor, firstGroup } from "./astra-cycle.ts";
import { makeBank } from "./astra-takes.ts";

type Json = Record<string, any>;
type Bank = { data: Buffer }[];
const seed = 93721;
const targets = (n: number) => n % 4 ? [n] : [anchor[n / 4 - 1], n];
const bytes = (value: Json) => Buffer.from(JSON.stringify(value));
const wav = "data:audio/wav;base64,";

// Count only whole audio parts in the identical leading items. This is
// deliberately not a prediction of tokenizer boundaries or cache hits.
export function sharedPrefix(previous: Json[], input: Json[]) {
  let items = 0, clips = 0;
  for (const row of previous) {
    if (JSON.stringify(row) !== JSON.stringify(input[items])) break;
    items++;
    if (Array.isArray(row.output)) clips += row.output.filter((p: Json) => p.type === "input_audio").length;
  }
  return { intact: items === previous.length, clips };
}

// Recheck every result including inherited entries, with the exact call
// that produced it. HTTP may replace an old single with a prior-delivery note.
export function verifyContext(input: Json[], calls: string[], takes: Bank, ws: boolean, restart = false) {
  const actions = input.filter(row => row.type === "custom_tool_call" || row.type === "custom_tool_call_output");
  assert.equal(actions.length, 2 * calls.length);
  const first = restart && calls.length >= 11 ? firstGroup(11, "wide") : ws ? 1 : firstGroup(calls.length, "wide");
  let clips = 0;
  for (const [i, id] of calls.entries()) {
    const n = i + 1;
    const call = actions[2 * i], row = actions[2 * i + 1];
    assert(call.type === "custom_tool_call" && row.type === "custom_tool_call_output" &&
      call.call_id === id && row.call_id === id, "Wrong call at result " + n);
    const output: Json[] = row.output;
    const sounds = output.filter(part => part.type === "input_audio");
    if (n < first && n % 4) {
      assert.equal(sounds.length, 0);
      assert.match(output.at(-1)!.text, /^Audio attached here in an earlier completed request\. Omitted only from this replay\./);
      continue;
    }
    const order = targets(n);
    assert.equal(sounds.length, order.length);
    for (const [j, revision] of order.entries()) {
      const url = sounds[j].audio_url;
      assert(url.startsWith(wav) && Buffer.from(url.slice(wav.length), "base64").equals(takes[revision - 1].data),
        "Wrong WAV at result " + n + ", part " + (j + 1));
    }
    clips += sounds.length;
  }
  return clips;
}

async function replay(takes: Bank, ws: boolean, restart = false) {
  using temp = mkdtempDisposableSync(join(realpathSync.native(tmpdir()), "cam-c5-"));
  using f = audioFixture(temp.path);
  const turn = f.begin("Listen to every mix.wav and compare earlier versions.");
  const { peer } = turn;
  const connect = () => new WsTurn({
    threadId: peer.session, sessionsDir: join(temp.path, "home", "sessions"),
    dir: join(temp.path, "state", "selection"), audioWs: f.relay.websocket(peer),
  });
  let socket = ws ? connect() : undefined;
  const decoder = new WsDecoder({ masked: true, deflate: true, maxBytes: 4 * 1024 ** 2 });
  const totals = { requests: 0, first: 0, repeats: 0, clips: 0, wavBytes: 0, jsonBytes: 0, wireBytes: 0,
    peakJsonBytes: 0, peakWireBytes: 0, peakContextClips: 0, peakDecodedBytes: 0,
    cumulativeContextClips: 0, sharedPrefixClips: 0, outsidePrefixClips: 0,
    intactPrefixes: 0, changedAt: [] as number[], linked: 0 };
  let previous: Json[] = [], responseId: string | undefined;
  const calls: string[] = [];
  for (let n = 0; n <= takes.length; n++) {
    const archived = readFileSync(f.path);
    const q = f.request();
    // Break after the tenth result. A real HTTP full input must make its
    // own selection. The next WS starts fresh, without any old response ID.
    if (restart && n === 11) socket = undefined;
    if (restart && n === 12) {
      socket = connect();
      responseId = undefined;
    }
    let raw: Buffer, wire: Buffer, complete: (() => boolean) | undefined, audio: Json | undefined;
    if (socket) {
      const request = bytes({ type: "response.create", model: q.model, previous_response_id: responseId,
        client_metadata: { thread_id: peer.session, turn_id: peer.turn }, input: responseId ? q.input.slice(-1) : q.input });
      const { data, stats } = await socket.prepare(request);
      assert.equal(stats.delta, !!responseId);
      audio = stats.rewrite.audio;
      wire = await wsFrameAsync(1, data, { masked: true, deflate: true });
      socket.checkSelection();
      const messages = await decoder.pushAsync(wire);
      assert.equal(messages.length, 1);
      assert(messages[0].compressed && messages[0].opcode === 1 && decoder.atBoundary);
      raw = messages[0].data;
    } else {
      const edit = await turn.edit();
      assert.equal(edit.counts.missing, 0);
      wire = encodeBody(edit.raw, "zstd");
      assert(edit.commit());
      complete = edit.complete;
      raw = decodeBody(wire, "zstd")!;
    }
    assert(archived.equals(readFileSync(f.path)));
    const text = raw.toString();
    const sent = JSON.parse(text);
    assert.equal(sent.model, q.model);
    assert.equal(sent.previous_response_id, socket ? responseId : undefined);
    if (socket && responseId) {
      assert.equal(sent.input.length, 1);
      totals.linked++;
    }
    const input: Json[] = sent.previous_response_id ? previous.concat(sent.input) : sent.input;
    // Exact serialized input prefix including the preceding response output.
    // This measures eligibility only. The provider has no token cache.
    const shared = sharedPrefix(previous, input);
    if (n) {
      if (shared.intact) totals.intactPrefixes++;
      else totals.changedAt.push(n);
    }
    const context = verifyContext(input, calls, takes, ws, restart);
    totals.cumulativeContextClips += context;
    totals.sharedPrefixClips += shared.clips;
    totals.outsidePrefixClips += context - shared.clips;
    const clips = (text.match(/"input_audio"/g) ?? []).length;
    const first = n ? targets(n).length : 0;
    assert.equal(clips, socket && responseId ? first : context);
    const decoded = context * (3.9 * 24000 * 2); // All C4 takes are 3.9 s, charged at 24 kHz PCM16.
    if (socket) {
      assert(audio);
      assert.deepEqual([audio.clips, audio.inherited, audio.resident, audio.decoded],
        [clips, context - clips, context, decoded]);
    }
    totals.requests++;
    totals.clips += clips;
    totals.first += first;
    totals.repeats += clips - first;
    for (const row of sent.input) if (row.type === "custom_tool_call_output") {
      for (const part of row.output) if (part.type === "input_audio")
        totals.wavBytes += Buffer.byteLength(part.audio_url.slice(wav.length), "base64");
    }
    totals.jsonBytes += raw.length;
    totals.wireBytes += wire.length;
    totals.peakJsonBytes = Math.max(totals.peakJsonBytes, raw.length);
    totals.peakWireBytes = Math.max(totals.peakWireBytes, wire.length);
    totals.peakContextClips = Math.max(totals.peakContextClips, context);
    totals.peakDecodedBytes = Math.max(totals.peakDecodedBytes, decoded);

    // Archive the next model call, finish the response, then execute it.
    // Its output belongs to the next request, never to this response.
    const file = "mix.wav";
    const call = n < takes.length ? turn.call(targets(n + 1).map(revision =>
      revision === n + 1 ? { file } : { file, revision })) : undefined;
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
      const close = socket.observe(bytes({ type: "response.completed",
        response: { id: responseId, status: "completed", output: [item] } }));
      assert.equal(close, !call);
    } else if (n) assert(complete?.());
    previous = input.concat(item);
    if (call) {
      f.save(takes[n].data);
      await call.finish();
    }
  }
  decoder.finish();
  turn.end();
  assert.equal(f.status().versions, takes.length);
  assert.doesNotMatch(readFileSync(f.path, "utf8"), /input_audio|data:audio|Audio attached here/);
  return totals;
}

export async function compare() {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-c5-scene-"));
  const takes = makeBank(temp.path, seed);
  assert.equal(takes.length, 24);
  const { CAM_AUDIO_WS, CAM_AUDIO_WINDOW } = process.env;
  try {
    process.env.CAM_AUDIO_WINDOW = "wide";
    process.env.CAM_AUDIO_WS = "1";
    const wsPmd = await replay(takes, true);
    const reconnect = await replay(takes, true, true);
    process.env.CAM_AUDIO_WS = "0";
    const httpZstd = await replay(takes, false);
    return { seed, httpZstd, wsPmd, reconnect, cachedTokens: null };
  } finally {
    for (const [key, value] of Object.entries({ CAM_AUDIO_WS, CAM_AUDIO_WINDOW })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

if (import.meta.main) {
  assert.equal(process.argv.length, 2);
  const result = await compare();
  console.log(JSON.stringify({ node: process.version, zstd: process.versions.zstd,
    zlib: process.versions.zlib, ...result }, null, 2));
}
