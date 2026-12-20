// node spike/transport/issue33-ws-replay.ts [--plain] [--rows] [--rebase [--drop-late]] [--guard | --uniform | --groups | --production]
// #33 synthetic managed WS replay. Same 427 requests and PNGs as the HTTP
// fixture. The byte counts include masked frames with permessage-deflate by
// default. Each sender uses fresh compression state on each message.
// No network, account, TLS, handshake, server latency or warmup in the totals.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { negotiation, WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { WsDecoder, wsFrame, wsFrameAsync } from "../../plugin/src/core/engine/ws-frames.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { autoFeatureNote } from "../../plugin/src/core/words.ts";
import { groups, wholeGroups } from "./issue33-groups.ts";
import { generatedPreview } from "./issue33-generated-preview.ts";
import { decodePng } from "../../plugin/src/core/png.ts";
import { itemsAt, packs, schedule as sourceSchedule, uniform as uniformSchedule } from "./issue33-fixture.ts";
import { THREAD } from "../src/testfixtures.ts";

type Json = Record<string, any>;
const flags = process.argv.slice(2);
assert(flags.every(f => ["--rows", "--production", "--plain", "--rebase", "--drop-late", "--guard", "--uniform", "--packs", "--groups"].includes(f)), "Use --plain, --rows, --rebase, --guard, --uniform, --packs, --groups or --drop-late");
const production = flags.includes("--production");
if (production) assert(flags.every(f=>["--production","--plain","--rows","--drop-late"].includes(f)));
const packed = flags.includes("--packs");
const grouped = production || packed || flags.includes("--groups");
const uniform = grouped || flags.includes("--uniform");
const schedule = packed ? packs() : uniform ? uniformSchedule() : sourceSchedule;
const guardToolImages = uniform || flags.includes("--guard");
const rebaseFirstImage = flags.includes("--rebase");
const dropLate = flags.includes("--drop-late");
assert(!dropLate || rebaseFirstImage || grouped, "--drop-late requires --rebase or --groups");
const dropAt = 400; // one-based request number, after all eight generated originals
const buf = (item: Json) => Buffer.from(JSON.stringify(item));
const round = (value: number) => Number(value.toFixed(3));
const sum = (values: number[]) => values.reduce((n, x) => n + x, 0);
function distribution(values: number[]) {
  const ordered = values.toSorted((a,b) => a - b);
  const at = (p: number) => round(ordered[Math.ceil(values.length * p) - 1]);
  return { total: round(sum(values)), p50: at(.50), p95: at(.95), max: at(1) };
}

using temp = mkdtempDisposableSync(join(tmpdir(), "cam-ws-replay-"));
Object.assign(process.env, { CAM_DATA_DIR: temp.path, CODEX_HOME: temp.path, CODEX_SQLITE_HOME: temp.path, CAM_LANG: "zh" });
const ctx = { threadId: THREAD, sessionsDir: join(temp.path, "sessions"), dir: join(temp.path, "selection"),
  ...(!production ? { transportTrial: true, rebaseFirstImage, guardToolImages,
    preview: packed ? wholeGroups : grouped ? groups : uniform ? generatedPreview : undefined } : {}) };
mkdirSync(ctx.sessionsDir);
const file = join(ctx.sessionsDir, "rollout-2026-12-14T00-00-00-" + THREAD + ".jsonl");
const expected = createHash("sha256");
function append(type: string, payload: Json) {
  const bytes = JSON.stringify({ type, payload }) + "\n";
  expected.update(bytes);
  appendFileSync(file, bytes);
}
function verifyHistory() {
  assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), expected.copy().digest("hex"));
}
function start(turn_id: string) {
  append("event_msg", { type: "task_started", turn_id });
  append("turn_context", { turn_id, disabled_plugin_ids: [] });
}
function request(turn_id: string, input: Json[], previous_response_id?: string) {
  return buf({ type: "response.create", model: "gpt-6.2-sol", stream: true,
    tools: [{ type: "function", name: "cam_view_image" }], client_metadata: { thread_id: THREAD, turn_id },
    previous_response_id, input });
}
append("session_meta", { id: THREAD, source: "cli" });
writeSelection({ threadId: THREAD, auto: true, autoSince: "2026-12-14T00:00:00Z", unchecked: {} }, ctx.dir);
start("t1");
let managed = new WsTurn(ctx);
// Use the same directional bounds as the bridge, with the RFC 6455 example handshake.
const extension = flags.includes("--plain") ? "" : "permessage-deflate; client_no_context_takeover; server_no_context_takeover";
const { client: wire, server: down } = negotiation([
  "HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket",
  "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
  ...(extension ? ["Sec-WebSocket-Extensions: " + extension] : []),
].join("\r\n"), "dGhlIHNhbXBsZSBub25jZQ==", extension);
let client = new WsDecoder(wire), server = new WsDecoder(wire);
let responses = new WsDecoder(down);
const sent: string[] = [], ids: string[] = [];
const uploads: string[] = [], outbound: string[] = [], wireLengths: number[] = [];
const dimensions: number[] = [];
const rows: Record<string, number>[] = [];
const history: Json[] = [];
let rebase = false, reconnects = 0;
let rebased: Json | undefined, restored: Json | undefined;
const rss = () => process.resourceUsage().maxRSS;
let next = itemsAt(0, schedule), notes = 0, base64 = 0;
const begin = performance.now();
for (let step = 0; step < 427; step++) {
  const latest = next.at(-1)!;
  append("response_item", latest);
  // The simulated client retains its original prefix only until the last reconnect.
  const replay = dropLate && step + 1 === dropAt;
  const beforeKiB = replay ? rss() : 0;
  if ((rebaseFirstImage && !sent.length) || (dropLate && !restored)) history.push(latest);
  const input: Json[] = rebase || replay ? history : [latest];
  const previous: string | undefined = step && !rebase && !replay ? "resp_" + step : undefined;
  const source = request("t1", input, previous);
  const incoming = wsFrame(1, source, wire);
  const clientKiB = replay ? rss() : 0;
  const t0 = performance.now();
  const [decoded] = await client.pushAsync(incoming);
  const t1 = performance.now();
  const { data, stats } = await managed.prepare(decoded.data);
  const t2 = performance.now();
  assert(data.length <= wire.maxBytes);
  const upstream = await wsFrameAsync(1, data, wire);
  managed.checkSelection();
  const t3 = performance.now();
  const bridgeKiB = replay ? rss() : 0;
  const [received] = server.push(upstream);
  assert(received.data.equals(data));
  const json = JSON.parse(received.data.toString("utf8"));
  assert.equal(json.previous_response_id, previous);
  assert.equal(stats.delta, !!previous);
  assert.equal(stats.waited, 0);
  const refs = findImages(json.input), scheduled = schedule.filter(g => g.step === step);
  uploads.push(...refs.map(r => r.contentId));
  base64 += sum(refs.map(r => r.base64Chars));
  if (replay) {
    assert(!scheduled.length && !previous && !stats.delta);
    assert.equal(sent.length, 8);
    assert.equal(input.length, 2 * step + 1);
    const extra = grouped ? new Set(schedule.map(s=>s.step)).size + Number(rebaseFirstImage) : 1;
    assert.equal(json.input.length, input.length + extra);
    const note = rebaseFirstImage ? 0 : refs[0].item + 1;
    assert.equal(json.input[note].content[0].text, autoFeatureNote("zh"));
    if (grouped) for (const r of refs) {
      const message = json.input[r.item+1];
      assert.equal(message.role, "developer");
      assert.equal(message.content[0].text, r.item===refs[0].item && !rebaseFirstImage ? autoFeatureNote("zh") : "");
    }
    assert.deepEqual(refs.map(r => r.contentId), outbound);
    assert.deepEqual(refs.map(r => r.base64Chars), wireLengths);
    assert(refs.every((r, i) => json.input[r.item].output[r.part!-1].text.includes(ids[i])));
    notes++;
    restored = { request: step + 1, inputItems: input.length, images: refs.length, raw: data.length,
      native: incoming.length, up: upstream.length, prepareMs: round(t2 - t1),
      peakKiB: { before: beforeKiB, throughClient: clientKiB, throughBridge: bridgeKiB, throughServer: rss() } };
    history.length = 0;
  } else if (scheduled.length) {
    const originals = findImages(input);
    assert.equal(refs.length, scheduled.length);
    assert.equal(originals.length, scheduled.length);
    for (const [i,ref] of refs.entries()) {
      const id = "IMG-" + String(ids.length + 1).padStart(3, "0");
      const original = originals[i];
      assert.equal(original.base64Chars, scheduled[i].bytes);
      outbound.push(ref.contentId);
      wireLengths.push(ref.base64Chars);
      dimensions.push(ref.height!);
      if (uniform && !grouped && sent.length % 2) {
        assert.equal(stats.canvas,true);
        const before = decodePng(Buffer.from(latest.output[0].image_url.split(",")[1],"base64"));
        const after = decodePng(Buffer.from(json.input[ref.item].output[ref.part!].image_url.split(",")[1],"base64"));
        assert.equal(after.height,before.height + 1);
        assert(after.pixels.subarray(0,before.pixels.length).equals(before.pixels));
      } else assert.equal(ref.contentId, original.contentId);
      assert(json.input[ref.item].output[ref.part!-1].text.includes(id));
      ids.push(id);
    }
    assert.equal(json.input.length, input.length + (grouped ? 1 + Number(rebase) : Number(!sent.length)));
    if (grouped && (sent.length || rebase)) assert.equal(json.input.at(-1).content[0].text,"");
    if (!sent.length) {
      const note: Json = json.input[rebase ? 0 : 1];
      assert.equal(note.role, "developer");
      assert.equal(note.content[0].text, autoFeatureNote("zh"));
      if (rebase) {
        assert.equal(input.length, 2 * step + 1);
        // In the grouped rebase trial the newly labelled result is followed
        // by an empty separator. Compare only the unmodified earlier items.
        assert.deepEqual(json.input.slice(1, -1 - Number(grouped)), input.slice(0, -1));
        const delta = request("t1", [latest], "resp_" + step);
        const deltaFrame = wsFrame(1, delta, wire);
        rebased = { request: step + 1, inputItems: input.length, rawExtra: source.length - delta.length,
          clientFrameExtra: incoming.length - deltaFrame.length, up: upstream.length, prepareMs: round(t2 - t1),
          upstreamCloseBytes: wsFrame(8, Buffer.from([3, 232]), { masked: true }).length };
        if (!dropLate) history.length = 0;
      }
      notes++;
    }
    sent.push(...originals.map(r=>r.contentId));
  } else {
    assert.equal(refs.length, 0);
    assert(source.equals(data), "text-only delta changed");
    if (dropLate && step + 1 === dropAt + 1) {
      assert(restored && stats.delta && previous === "resp_" + dropAt);
      restored.deltaResumedAt = step + 1;
    }
  }
  // Simulate server events in the same order as the client sees them.
  next = step < 426 ? itemsAt(step + 1, schedule) : [{ type: "message", role: "assistant",
    content: [{ type: "output_text", text: "Done." }] }];
  const item = next[0], id = "resp_" + (step + 1);
  const events = [buf({ type: "response.created", response: { id } }),
    buf({ type: "response.output_item.done", item }),
    buf({ type: "response.completed", response: { id, status: "completed", output: [item] } })]
    .map(event => wsFrame(1, event, down));
  const t4 = performance.now();
  const completed = events.flatMap(e => responses.push(e)).map(m => managed.observe(m.data));
  const t5 = performance.now();
  const switchBeforeImage = rebaseFirstImage && step + 1 === schedule[0].step;
  assert.deepEqual(completed, [false, false, step === 426 || switchBeforeImage]);
  append("response_item", item);
  if ((rebaseFirstImage && !sent.length) || (dropLate && !restored)) history.push(item);
  rebase = completed[2] && step !== 426;
  // Lose the socket after the previous complete response, before sending request 400.
  if (rebase || (dropLate && step + 2 === dropAt)) {
    reconnects++;
    client.finish();
    server.finish();
    responses.finish();
    client = new WsDecoder(wire);
    server = new WsDecoder(wire);
    responses = new WsDecoder(down);
    managed = new WsTurn(ctx);
  }
  rows.push({ request: step + 1, images: refs.length, raw: data.length, native: incoming.length, up: upstream.length,
    decode: t1 - t0, prepare: t2 - t1, encode: t3 - t2, observe: t5 - t4, extra: t3 - t0 + t5 - t4 });
}
client.finish();
server.finish();
responses.finish();
assert.equal(new Set(sent).size, 8);
assert.deepEqual(uploads, dropLate ? [...outbound, ...outbound] : outbound);
assert.equal(reconnects, Number(rebaseFirstImage) + Number(dropLate));
assert.equal(!!rebased, rebaseFirstImage);
assert.equal(!!restored, dropLate);
assert.equal(notes, 1 + Number(dropLate));
assert.equal(base64, sum(wireLengths) * (1 + Number(dropLate)));
verifyHistory();
const elapsedMs = round(performance.now() - begin);
const measure = (key: string) => distribution(rows.map(row => row[key]));
const peak = measure("up").max;
const output = { name: "issue33-ws", production, packed, grouped, guardToolImages, uniform, dimensions, node: process.version, zlib: process.versions.zlib, perMessageDeflate: wire.deflate, requests: rows.length,
  reconnects, rebased, restored, inputLimit: wire.maxBytes, responseLimit: down.maxBytes,
  images: uploads.length, originals: sent.length, base64, notes, rawBytes: measure("raw"), nativeFrameBytes: measure("native"), frameBytes: measure("up"),
  peakAt: rows.find(r => r.up === peak)!.request, decodeMs: measure("decode"), prepareMs: measure("prepare"),
  encodeMs: measure("encode"), observeMs: measure("observe"), extraMs: measure("extra"),
  imageMs: distribution(rows.filter(r => r.images).map(r => r.extra)),
  imageFrames: rows.filter(r => r.images).map(r => ({ request: r.request, native: r.native, up: r.up, extraMs: round(r.extra) })),
  elapsedMs, maxRssKiB: process.resourceUsage().maxRSS };

// Outside the 427 measured requests, rebuild two full post-compaction
// contexts. Fetch every original through CAM and verify its exact bytes.
const { callTool } = await import("../../plugin/src/mcp-codex.ts");
const recovered = [];
for (let n = 1; n <= 2; n++) {
  const marker = { type: "compaction", id: "C" + n, encrypted_content: "opaque-" + n };
  append("compacted", { replacement_history: [marker] });
  const turn = "t" + (n + 1);
  start(turn);
  const user = { type: "message", role: "user", content: [{ type: "input_text", text: "Compare the originals " + n }] };
  append("response_item", user);
  const { stats, data } = await new WsTurn(ctx).prepare(request(turn, [marker, user]));
  assert.equal(stats.rewrite.compacted.listed, 8);
  assert.equal(stats.wireImages, 0);
  assert(ids.every(id => data.includes(id)));
  const result = callTool("cam_view_image", { ids }, { threadId: THREAD }, ctx.sessionsDir);
  assert(!result.isError);
  const hashes = result.content.filter((c: Json) => c.type === "image").map((c: Json) => createHash("sha256").update(c.data).digest("hex"));
  assert.deepEqual(hashes, sent);
  recovered.push(hashes.length);
  verifyHistory();
}
console.log(JSON.stringify({ ...output, historyUnchanged: true, recovered, ...(flags.includes("--rows") ? { rows } : {}) }));
