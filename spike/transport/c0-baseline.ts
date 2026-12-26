// Offline C0. Exercise the production Codex renderer and managed WS guard.
// --compare-installed additionally runs the same fixtures with the local 0.20.0 cache.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import type { SelectionChange } from "../../plugin/src/panel/panel-state.ts";
import { line, THREAD, turn, upload } from "../src/testfixtures.ts";

type Json = Record<string, any>;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const text = (text: string) => ({ type: "input_text", text });
const user = (message: string) => ({ type: "message", role: "user", content: [text(message)] });
// Freeze the compressed bytes too, across different Node/zlib versions.
// 16x16 RGB (200,80,10). B differs only in the first pixel's red channel (199).
const a = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGM4EcBFEmIY1TCqYfhqAADrFCIQPThusAAAAABJRU5ErkJggg==", "base64");
const b = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGM4HsB1ghTEQJLqUQ2jGoaUBgDoBSIPkm55lgAAAABJRU5ErkJggg==", "base64");

// Two distinguishable 100 ms mono PCM16 clips. No filesystem audio source.
function tone(period: number) {
  const wav = Buffer.alloc(44 + 3200);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 0; i < 1600; i++) wav.writeInt16LE(i % period < period / 2 ? 6000 : -6000, 44 + i * 2);
  return wav;
}

const url = (mime: string, data: Buffer) => "data:" + mime + ";base64," + data.toString("base64");
const urls = { A: url("image/png", a), B: url("image/png", b),
  low: url("audio/wav", tone(40)), high: url("audio/wav", tone(20)) };
function playback(mixed: boolean) {
  const low = { type: "input_audio", audio_url: urls.low };
  const high = { type: "input_audio", audio_url: urls.high };
  const picture = { type: "input_image", image_url: urls.B };
  return [
    user("Compare the two versions."),
    { type: "custom_tool_call", name: "exec", call_id: "pair",
      input: mixed ? "audio(low); image(b); audio(high)" : "audio(low); audio(high)" },
    { type: "custom_tool_call_output", call_id: "pair",
      output: [text("one"), low, ...(mixed ? [picture] : []), text("two"), high] },
  ];
}

function storage(dir: string) {
  let bytes = 0;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) bytes += statSync(join(entry.parentPath, entry.name)).size;
  }
  return bytes;
}

async function run(src: string) {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "cam-c0-"));
  Object.assign(process.env, { CODEX_HOME: scratch.path, CAM_DATA_DIR: join(scratch.path, "data"),
    CAM_LANG: "en", CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1" });
  const load = (file: string) => import(pathToFileURL(join(src, file)).href);
  const { buildOf, versionOf }: typeof import("../../plugin/src/engine.ts") = await load("engine.ts");
  const { toolsFor }: typeof import("../../plugin/src/mcp-codex.ts") = await load("mcp-codex.ts");
  const { rewriteBody }: typeof import("../../plugin/src/adapters/codex/engine.ts") = await load("adapters/codex/engine.ts");
  const { applySelection }: typeof import("../../plugin/src/adapters/codex/panel.ts") = await load("adapters/codex/panel.ts");
  const { WsTurn }: typeof import("../../plugin/src/adapters/codex/ws.ts") = await load("adapters/codex/ws.ts");

  function measure(lang: "en" | "zh", tools: Json[]) {
    const visible = tools.filter(tool => !tool._meta?.ui?.visibility || tool._meta.ui.visibility.includes("model"));
    return { lang, names: tools.map(t => t.name), publicNames: visible.map(t => t.name),
      toolsArrayBytes: encode(tools).length, publicArrayBytes: encode(visible).length, sha256: hash(encode(tools)) };
  }
  const languages = ["en", "zh"] as const;
  const declarations = languages.map(lang => measure(lang, toolsFor(lang)));
  // Keep the C0 hash meaningful while reporting the actual expanded listing above.
  const baselineDeclarations = languages.map(lang => measure(lang, toolsFor(lang).filter(t => t.name !== "cam_read_audio")));

  const rows: Json[] = [];
  async function replay(task: string, first: Json[], steps: [string, SelectionChange][], follow = false, disabled = false) {
    const sessionsDir = join(scratch.path, task, "sessions"), dataRoot = join(scratch.path, task, "data");
    const dir = join(dataRoot, "selection");
    mkdirSync(sessionsDir, { recursive: true });
    const file = join(sessionsDir, "rollout-2026-09-24T10-00-00-" + THREAD + ".jsonl");
    const record = (item: Json) => line("response_item", item);
    const reply = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] };
    const next = user("Only edit the caption.");
    const input: Json[] = follow ? [...first, reply, next] : first;
    const turnId = follow ? "second" : "first";
    const context = disabled ? line("turn_context", { turn_id: turnId, disabled_plugin_ids: ["codex-attachment-manager"] }) : "";
    const history = line("session_meta", { id: THREAD, source: "cli" }) + turn("first") +
      first.map(record).join("") + (follow ? record(reply) + turn("second") + context + record(next) : "");
    writeFileSync(file, history);
    const original = encode({ model: "synthetic", input });
    const compressed = zstdCompressSync(original);
    for (const [name, change] of steps) {
      const panel = applySelection(THREAD, change, { sessionsDir, dataRoot });
      const { body, report } = rewriteBody(original, undefined, THREAD, sessionsDir, dir, turnId);
      assert(!report.skipped && !report.historyUnavailable && !report.unknown, name);
      const encoded = rewriteBody(compressed, "zstd", THREAD, sessionsDir, dir, turnId);
      assert(zstdDecompressSync(encoded.body).equals(body), name + " mismatched zstd result");
      const out: Json[] = JSON.parse(body.toString()).input;
      const parts: Json[] = out.flatMap(item => item.content ?? item.output ?? []);
      const order = parts.flatMap(p => {
        if (!["input_audio", "input_image"].includes(p.type)) return [];
        const match = Object.entries(urls).find(([, value]) => value === (p.audio_url ?? p.image_url));
        assert(match, name + " changed media bytes");
        return [match[0]];
      });
      const audio = input.find(i => i.call_id === "pair" && i.output);
      if (audio) {
        const result = out.find(i => i.call_id === "pair" && i.output);
        assert.deepEqual(result?.output.filter((p: Json) => p.type === "input_audio"),
          audio.output.filter((p: Json) => p.type === "input_audio"));
        const ws = new WsTurn({ threadId: THREAD, sessionsDir, dir });
        const frame = encode({ type: "response.create", client_metadata: { thread_id: THREAD, turn_id: turnId }, input });
        await assert.rejects(ws.prepare(frame), /media requires HTTP/);
      }
      assert.equal(readFileSync(file, "utf8"), history);
      rows.push({ name, auto: panel.auto, checked: panel.images.filter(i => i.checked).map(i => i.id),
        replaced: report.replaced.map((r: Json) => r.id), labeled: report.labeled ?? 0, order,
        unchanged: body.equals(original), inputBytes: original.length, outputBytes: body.length,
        zstdInputBytes: compressed.length, zstdOutputBytes: encoded.body.length,
        sha256: hash(body), historyBytes: Buffer.byteLength(history), dataBytes: storage(dataRoot),
        ws: audio ? "media requires HTTP" : null });
    }
  }

  await replay("empty", [], [["empty", { auto: true }]]);
  await replay("text", [user("Only edit the caption.")], [["text", { auto: true }]]);
  const images = JSON.parse(upload("m", "first", [["a.png", a], ["copy.png", a], ["near.png", b]])).payload;
  await replay("upload", [images], [["upload", { auto: true }]]);
  await replay("switch", [images], [
    ["auto", { auto: true }],
    ["manual", { auto: false, mode: "manual", uncheck: ["IMG-002"] }],
    ["pin", { auto: true, mode: "auto", check: ["IMG-003"] }],
    ["unpin", { mode: "auto", uncheck: ["IMG-003"] }],
    ["manual-again", { auto: false }],
  ], true);
  await replay("disabled", [images], [["disabled", { auto: true }]], true, true);
  await replay("wav", playback(false), [["wav", { auto: true }]]);
  await replay("mixed", playback(true), [["mixed", { auto: true }]]);
  await replay("later", playback(true), [["mixed-later", { auto: true }]], true);
  // Each row is one test case replayed twice. No upstream or model participates.
  const summary = {
    cases: rows.length, bufferedRewrites: 2 * rows.length, wsRefusals: rows.filter(r => r.ws).length,
    upstreamRequests: 0, serviceUsage: null, firstTokenMs: null,
    outputBytes: rows.reduce((sum, r) => sum + r.outputBytes, 0),
    peakOutputBytes: Math.max(...rows.map(r => r.outputBytes)),
    zstdOutputBytes: rows.reduce((sum, r) => sum + r.zstdOutputBytes, 0),
    peakZstdOutputBytes: Math.max(...rows.map(r => r.zstdOutputBytes)),
  };
  return { version: versionOf(), build: buildOf(), summary, declarations, baselineDeclarations, rows };
}

const compare = process.argv[2] === "--compare-installed";
assert(process.argv.length === (compare ? 3 : 2), "usage: node spike/transport/c0-baseline.ts [--compare-installed]");
const home = process.env.CODEX_HOME || join(homedir(), ".codex");
const current = await run(fileURLToPath(new URL("../../plugin/src/", import.meta.url)));
let installed = null;
if (compare) {
  const id = "codex-attachment-manager";
  const cache = await run(join(home, "plugins", "cache", id, id, "0.20.0", "src"));
  assert.equal(cache.version, "0.20.0");
  assert.deepEqual(cache.baselineDeclarations, current.baselineDeclarations);
  for (const [i, d] of cache.declarations.entries()) {
    if (d.names.includes("cam_read_audio")) assert.deepEqual(d, current.declarations[i]);
  }
  assert.deepEqual(cache.rows, current.rows);
  installed = { version: cache.version, build: cache.build, matchingRows: cache.rows.length, declarations: cache.declarations };
}
console.log(JSON.stringify({ node: process.version, installed, ...current }, null, 2));
