// Offline Codex replay. All images, requests and successful tool calls are synthetic.
// No sockets, host credentials, model answers, token estimates or billing.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { codexRequestReader } from "../../plugin/src/adapters/codex/request-reader.ts";
import { WsTurn } from "../../plugin/src/adapters/codex/ws.ts";
import { BodyTooLarge, readManagedBody } from "../../plugin/src/core/engine/request-body.ts";
import { decodeBody, encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { decodePng } from "../../plugin/src/core/png.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";
import { png } from "./testkit.ts";

type Json = Record<string, any>;
type Mode = "auto" | "manual" | "disabled" | "pinned";
const rgb = (n: number) => (Math.imul(n, 0x751e63) + 0x9a134b) & 0xffffff;
const marker = (n: number) => rgb(n).toString(16).padStart(6, "0");
const call = (step: number) => ({ type: "function_call", name: "screenshot", call_id: "s" + step, arguments: "{}" });
const bytes = (json: Json) => Buffer.from(JSON.stringify(json));

// High-entropy pixels, with a separate answer in the upper left corner.
export function capacityPng(n: number, side = 64): Buffer {
  let state = 73021 + n;
  return png(side, side, (x, y) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const color = x < 4 && y < 4 ? rgb(n) : state >>> 8;
    return [color >> 16, (color >> 8) & 255, color & 255];
  });
}

export function capacityFixture(root: string, side = 64, mode: Mode = "auto", turnId = "t") {
  const ctx = { threadId: THREAD, turnId, sessionsDir: join(root, "sessions"), dir: join(root, "selection") };
  const input: Json[] = [{ type: "message", role: "user", content: [
    { type: "input_text", text: "每次按顺序读取本批各图左上角的 RGB 色值。" },
  ] }];
  const file = startThread(ctx.sessionsDir, THREAD, { source: "cli" }, 0, turn(turnId) +
    line("turn_context", { turn_id: turnId, disabled_plugin_ids: mode === "disabled" ? ["codex-attachment-manager@local"] : [] }) +
    line("response_item", input[0]));
  const at = "2026-09-24T10:00:00Z";
  writeSelection({ threadId: THREAD, auto: mode !== "manual", autoSince: at, unchecked: {},
    pinned: mode === "pinned" ? { "function_call_output:s1#0": { id: "IMG-001", at } } : {} }, ctx.dir);
  let images = 0, step = 0;
  function append(count = 1, dimension = side) {
    const action = call(++step);
    const output = Array.from({ length: count }, () => ({
      type: "input_image", image_url: "data:image/png;base64," + capacityPng(++images, dimension).toString("base64"),
    }));
    const result = { type: "function_call_output", call_id: action.call_id, output };
    input.push(action, result);
    appendFileSync(file, line("response_item", action) + line("response_item", result));
  }
  return { ctx, input, append };
}

type Fixture = ReturnType<typeof capacityFixture>;
export type CapacityScene = {
  name: string; groups: number[]; side?: number; mode?: Mode; ws?: boolean; disconnectAt?: number;
  // Independent synthetic per-request ceilings, in bytes.
  encoded: number; decoded?: number; ingress?: number;
};
type Size = { decoded: number; encoded: number };
type Row = {
  step: number; kind: "http" | "full" | "delta" | "reconnect" | "rollover";
  ingress?: Size; upstream?: Size; streamed?: boolean; originals?: number; candidateValid?: boolean;
  failure?: "proxy-decoded" | "upstream-encoded" | "upstream-decoded" | "delivery";
};
const wsOptions = { masked: true, deflate: true };
const frame = (data: Buffer) => wsFrame(1, data, wsOptions);
const size = (raw: Buffer, wire: Buffer): Size => ({ decoded: raw.length, encoded: wire.length });

// Check exact call/output ordering, all surviving originals and the answer for
// the current group. Replaying old images never earns a second answer.
export function inspectDelivery(data: Buffer, source: Json[], step: number, prior: number, mode: Mode | "native") {
  const sent: Json[] = JSON.parse(data.toString()).input;
  const calls = (items: Json[]) => items.filter(i => i.call_id).map(i => [i.type, i.call_id]);
  const groups = (items: Json[]) => items.filter(i => i.type === "function_call_output");
  const expected = groups(source), actual = groups(sent);
  const originals = (item: Json): Json[] => item.output.filter((p: Json) => p.type === "input_image");
  const images = actual.map(originals);
  const valid = JSON.stringify(calls(sent)) === JSON.stringify(calls(source)) && images.every((parts, i) =>
    ((mode === "auto" || (mode === "pinned" && expected[i].call_id !== "s1")) && !parts.length && i < images.length - 1) ||
    (parts.length === expected[i].output.length && parts.every((p, j) => p.image_url === expected[i].output[j].image_url)));
  const answer = images.at(-1)?.map(p => {
    const png = Buffer.from(p.image_url.split(",")[1], "base64");
    return decodePng(png).pixels.subarray(0, 3).toString("hex");
  }) ?? [];
  const correct = actual.at(-1)?.call_id === "s" + step && answer.length === expected.at(-1)!.output.length &&
    answer.every((value, i) => value === marker(prior + i + 1));
  return { ok: valid && correct, originals: images.flat().length, answer };
}

async function http(fixture: Fixture, wire: Buffer, limit: number, row: Row) {
  const { threadId, sessionsDir, dir, turnId } = fixture.ctx;
  const incoming = await readManagedBody(Readable.from([wire]) as IncomingMessage, "zstd", limit,
    () => {}, () => codexRequestReader(sessionsDir, threadId, null));
  row.streamed = incoming.streamed;
  assert(incoming.parsed);
  const result = rewriteCodexInput(incoming.parsed, threadId, sessionsDir, dir, turnId, null);
  assert(!result.report.skipped && !result.report.historyUnavailable);
  if (!incoming.streamed && !result.changed) return incoming.original;
  return encodeBody(bytes(incoming.parsed.json), "zstd");
}

export async function replayCapacity(scene: CapacityScene, cam: boolean) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-capacity-"));
  const fixture = capacityFixture(temp.path, scene.side, scene.mode);
  const { input, ctx } = fixture;
  const rows: Row[] = [], answers: string[] = [];
  const ws = scene.ws && cam;
  let socket = ws ? new WsTurn(ctx) : undefined;
  for (const [i, count] of scene.groups.entries()) {
    const step = i + 1;
    fixture.append(count);
    const reconnect = scene.disconnectAt === step;
    if (ws && reconnect) socket = new WsTurn(ctx);
    const delta = scene.ws && i > 0 && !reconnect;
    let source = delta ? input.slice(-1) : input;
    const request = () => bytes({ model: "synthetic", input: source, ...(scene.ws ? {
      type: "response.create", client_metadata: { thread_id: THREAD, turn_id: ctx.turnId },
      previous_response_id: source === input ? undefined : "r" + i,
    } : {}) });
    const row: Row = { step, kind: !scene.ws ? "http" : reconnect ? "reconnect" : delta ? "delta" : "full" };
    let raw: Buffer = request();
    let wire = scene.ws ? frame(raw) : encodeBody(raw, "zstd");
    if (cam) row.ingress = size(raw, wire);
    if (socket) {
      try {
        raw = (await socket.prepare(raw)).data;
      } catch (error) {
        if (!(error instanceof Error && error.message === "screenshot batch due" &&
          "batch" in error && typeof error.batch === "string")) throw error;
        // Only the local proxy received this delta. The replacement frame
        // must pass the production prefix fingerprint check.
        rows.push({ ...row, kind: "rollover" });
        source = input;
        raw = request();
        row.kind = "reconnect";
        row.ingress = size(raw, frame(raw));
        socket = new WsTurn({ ...ctx, expectedBatch: error.batch });
        raw = (await socket.prepare(raw)).data;
      }
      wire = frame(raw);
    } else if (cam) {
      try {
        wire = await http(fixture, wire, scene.ingress ?? 256 * 1024 ** 2, row);
      } catch (error) {
        if (!(error instanceof BodyTooLarge)) throw error;
        row.failure = "proxy-decoded";
        rows.push(row);
        break;
      }
    }
    // Measure the actual serialized message after encoding, including masking
    // and framing for WS. Read the answer from that same message.
    const data = scene.ws ? new WsDecoder({ ...wsOptions, maxBytes: 32 * 1024 ** 2 }).push(wire)[0].data
      : decodeBody(wire, "zstd");
    assert(data);
    row.upstream = size(data, wire);
    const checked = inspectDelivery(data, source, step, answers.length, cam ? scene.mode ?? "auto" : "native");
    row.originals = checked.originals;
    row.candidateValid = checked.ok;
    rows.push(row);
    if (wire.length > scene.encoded) row.failure = "upstream-encoded";
    else if (data.length > (scene.decoded ?? Infinity)) row.failure = "upstream-decoded";
    else if (!checked.ok) row.failure = "delivery";
    if (row.failure) break;
    answers.push(...checked.answer);
    socket?.observe(bytes({ type: "response.completed", response: { id: "r" + step, status: "completed",
      output: step < scene.groups.length ? [call(step + 1)] : [] } }));
  }
  const failure = rows.at(-1)?.failure;
  const complete = !failure && answers.length === scene.groups.reduce((n, count) => n + count, 0);
  return { complete, failure, answers, rows };
}
