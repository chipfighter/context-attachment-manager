// One synthetic UI inspection turn. Measure request bodies and masked frames
// in memory, with no client, server, model, credentials or usage estimates.
import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { BodyTooLarge, readManagedBody } from "../../plugin/src/core/engine/request-body.ts";
import { decodeBody, encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { capacityFixture } from "./codex-capacity-fixture.ts";
import { line } from "./testfixtures.ts";

type Json = Record<string, any>;
type Context = ReturnType<typeof capacityFixture>["ctx"];
const bytes = (value: Json) => Buffer.from(JSON.stringify(value));
const frameOptions = { masked: true, deflate: true, maxBytes: 32 * 1024 ** 2 };
const frame = (data: Buffer) => wsFrame(1, data, frameOptions);
const unframe = (data: Buffer) => new WsDecoder(frameOptions).push(data)[0].data;
const size = (raw: Buffer, wire: Buffer) => ({ decoded: raw.length, encoded: wire.length });
const logRows = 360;

export function appendLayout(input: Json[], file: string, screen: number, rows = logRows) {
  const call_id = "layout" + screen;
  const call = { type: "function_call", name: "inspect_layout", call_id, arguments: JSON.stringify({ screen }) };
  const output = Array.from({ length: rows }, (_, i) => JSON.stringify({
    screen, selector: `#列表 > li:nth-child(${i + 1})`, top: 36 * i - 48 * screen, width: 672, visible: i % 9 === 0,
  })).join("\n");
  const result = { type: "function_call_output", call_id, output };
  input.push(call, result);
  appendFileSync(file, line("response_item", call) + line("response_item", result));
}

// Only previously delivered screenshot parts may become placeholders. Compare
// the complete ordered calls, textual results and retained PNG data URLs.
export function checkTools(source: Json[], sent: Json[], cam: boolean) {
  const expected = source;
  const actual = cam ? sent.filter(item => item.type !== "message" || item.role !== "developer") : sent;
  assert.equal(actual.length, expected.length);
  let originals = 0;
  for (const [i, item] of expected.entries()) {
    const received = actual[i];
    if (!Array.isArray(item.output) || item.output.every((part: Json) => part.type === "input_text" || part.type === "output_text")) {
      assert.deepEqual(received, item);
      continue;
    }
    const { output, ...rest } = received;
    assert.deepEqual(rest, { type: item.type, call_id: item.call_id });
    assert(Array.isArray(output) && output.length);
    const images = output.filter(part => part.type !== "input_text");
    if (!cam) assert.deepEqual(output, item.output);
    else if (images.length || i === expected.length - 1) assert.deepEqual(images, item.output);
    else assert(output.every(part => typeof part.text === "string" && part.text.length));
    originals += images.length;
  }
  return originals;
}

type Size = ReturnType<typeof size>;
type Row = { step: number; call: string; kind: "http" | "full" | "delta" | "drop" | "rollover";
  encoded: number; decoded: number; originals: number; ingress?: Size; refusedDelta?: Size };

function record(rows: Row[], source: Json[], raw: Buffer, wire: Buffer, kind: Row["kind"], ingress?: Size, refusedDelta?: Size) {
  const sent = JSON.parse(raw.toString());
  assert.equal(sent.previous_response_id, kind === "delta" ? "r" + rows.length : undefined);
  const originals = checkTools(source, sent.input, !!ingress);
  rows.push({ step: rows.length + 1, call: source.at(-1)!.call_id, kind, ...size(raw, wire), originals, ingress, refusedDelta });
  return sent.input as Json[];
}

export function wsPair(ctx: Context & { fullLimit?: number }, dropAt?: number | ((call: string) => boolean)) {
  let socket = new WsTurn(ctx);
  const native: Row[] = [], cam: Row[] = [];
  async function send(input: Json[]) {
    const prior = native.length;
    const drop = typeof dropAt === "function" ? prior > 0 && dropAt(input.at(-1)!.call_id) : prior + 1 === dropAt;
    if (drop) socket = new WsTurn(ctx);
    let kind: Row["kind"] = drop ? "drop" : prior ? "delta" : "full";
    const request = (source: Json[]) => frame(bytes({ type: "response.create", model: "synthetic",
      client_metadata: { thread_id: ctx.threadId, turn_id: ctx.turnId },
      previous_response_id: source === input ? undefined : "r" + prior, input: source }));
    let source = kind === "delta" ? input.slice(-1) : input;
    let wire = request(source), raw = unframe(wire);
    record(native, source, raw, wire, kind);
    let prepared, refusedDelta;
    try {
      prepared = await socket.prepare(raw);
    } catch (error) {
      if (!(kind === "delta" && error instanceof Error && error.message === "screenshot batch due" &&
        "batch" in error && typeof error.batch === "string")) throw error;
      refusedDelta = size(raw, wire);
      kind = "rollover";
      source = input;
      wire = request(source);
      raw = unframe(wire);
      socket = new WsTurn({ ...ctx, expectedBatch: error.batch });
      prepared = await socket.prepare(raw);
    }
    const out = frame(prepared.data);
    socket.checkSelection();
    return record(cam, source, unframe(out), out, kind, size(raw, wire), refusedDelta);
  }
  function complete(nextCall?: Json) {
    socket.observe(bytes({ type: "response.completed", response: { id: "r" + cam.length, status: "completed",
      output: nextCall ? [nextCall] : [] } }));
  }
  return { native, cam, send, complete };
}

function summary(rows: Row[], limit: number, full: boolean) {
  // Apply hypothetical ceilings to the unlimited trace. Never count the
  // rejected request or later steps as delivered under that ceiling.
  const stop = rows.find(row => row.encoded > limit);
  const accepted = stop ? rows.slice(0, stop.step - 1) : rows;
  return { steps: rows.length, screenshots: rows.filter(r => r.call.startsWith("s")).length,
    totalEncoded: rows.reduce((n, r) => n + r.encoded, 0), peakEncoded: Math.max(...rows.map(r => r.encoded)),
    reconnects: rows.filter(r => r.kind === "drop" || r.kind === "rollover"),
    simulated: { accepted: accepted.length, screenshots: accepted.filter(r => r.call.startsWith("s")).length,
      firstRejected: stop ?? null }, rows: full ? rows : undefined };
}

export async function wireLong({ screens = 50, side = 64, dropAt = 56, ingress = 1024 ** 2,
  upstream = 256 * 1024, full = false } = {}) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-wire-long-"));
  const { ctx, input, append } = capacityFixture(temp.path, side);
  const [file] = globSync("**/*.jsonl", { cwd: ctx.sessionsDir });
  const http = { native: [] as Row[], cam: [] as Row[] };
  const ws = wsPair(ctx), forced = wsPair(ctx, dropAt);
  const proxy: { firstIngressRejection: (Size & { step: number; call: string }) | null } = { firstIngressRejection: null };
  async function step() {
    if (http.native.length) for (const pair of [ws, forced]) pair.complete(input.at(-2));
    const raw = bytes({ model: "synthetic", input });
    const wire = encodeBody(raw, "zstd");
    record(http.native, input, decodeBody(wire, "zstd")!, wire, "http");
    // Probe a second HTTP path until the real ingress reader refuses it.
    if (!proxy.firstIngressRejection) {
      try {
        await readManagedBody(Readable.from([wire]) as IncomingMessage, "zstd", ingress, () => {});
      } catch (error) {
        if (!(error instanceof BodyTooLarge)) throw error;
        proxy.firstIngressRejection = { step: http.native.length, call: input.at(-1)!.call_id, ...size(raw, wire) };
      }
    }
    const { body, report } = rewriteBody(wire, "zstd", ctx.threadId, ctx.sessionsDir, ctx.dir, ctx.turnId);
    assert(report.auto && !report.skipped && !report.historyUnavailable);
    record(http.cam, input, decodeBody(body, "zstd")!, body, "http", size(raw, wire));
    await ws.send(input);
    await forced.send(input);
  }
  for (let n = 1; n <= screens; n++) {
    append();
    await step();
    if (n % 5 === 0) {
      appendLayout(input, join(ctx.sessionsDir, file), n);
      await step();
    }
  }
  ws.complete();
  forced.complete();
  const pair = ({ native, cam }: typeof http) => ({
    native: summary(native, upstream, full), cam: summary(cam, upstream, full),
  });
  const logs = input.filter(item => typeof item.output === "string");
  return { scene: { screens, side, logEvery: 5, logRows, dropAt, logs: logs.length,
      logBytes: logs.reduce((n, item) => n + Buffer.byteLength(item.output), 0) },
    simulatedLimits: { upstreamEncoded: upstream, httpProxyDecoded: ingress },
    http: { ...pair(http), ...proxy }, ws: pair(ws), forcedWs: pair(forced) };
}

if (import.meta.main) {
  process.env.CAM_LANG = "zh";
  process.env.CAM_MAX_BODY_MIB = "256";
  const { buildOf } = await import("../../plugin/src/engine.ts");
  console.log(JSON.stringify({ node: process.version, build: buildOf(),
    measurement: "Unlimited zstd HTTP bodies and masked deflate WS frames in bytes. Synthetic limits, no network or model.",
    ...await wireLong({ full: process.argv.includes("--full") }) }, null, 2));
}
