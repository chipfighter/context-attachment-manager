// Issue #33, stage 0. Exercise the Codex rewriter and a fresh MCP stdio server against
// synthetic histories. Report actual results, including mismatches, without assuming
// that a known bug is still present. No model or desktop client is involved.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { png } from "../src/testkit.ts";

type Json = Record<string, any>;
const scratch = mkdtempDisposableSync(join(tmpdir(), "cam-issue33-recovery-"));
const root = scratch.path;
Object.assign(process.env, {
  CAM_HOST: "codex", CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CAM_LANG: "en",
  CODEX_HOME: root, CODEX_SQLITE_HOME: root, CAM_DATA_DIR: join(root, "data"),
});
const { rewriteBody } = await import("../../plugin/src/adapters/codex/engine.ts");
const { readThreadHistory, loadThreadIndex } = await import("../../plugin/src/adapters/codex/thread-index.ts");
const { findImages } = await import("../../plugin/src/adapters/protocols/openai-responses/images.ts");
const { selectionDir, writeSelection } = await import("../../plugin/src/core/selection.ts");
const at = "2026-12-14T00:00:00Z";
const imageId = (i: number) => "IMG-" + String(i).padStart(3, "0");
// Nearly identical synthetic PNGs, with distinct bytes in one corner. Large enough
// to exercise deferred reads of the original from the owning rollout line.
const data = Array.from({ length: 10 }, (_, i) => png(96, 64, (x, y) => [
  x < 8 && y < 8 ? i : (17 * x + 11 * y) % 256, (x * y) % 256, (x ^ y) % 256,
]).toString("base64"));
assert(data.every(d => d.length > 4096) && new Set(data).size === data.length);
const part = (n: number) => ({ type: "input_image", image_url: "data:image/png;base64," + data[n - 1] });
const source = (b64: string) => data.indexOf(b64) + 1; // zero means unexpected bytes
const user = (text: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
const start = (turn_id: string) => ({ type: "event_msg", payload: { type: "task_started", turn_id } });
const items = (input: Json[]) => input.map(payload => ({ type: "response_item", payload }));
const pair = (call_id: string, input: string, output: Json[]) => [
  { type: "custom_tool_call", call_id, name: "exec", input },
  { type: "custom_tool_call_output", call_id, output },
];
const generate = (n: number) => pair("gen" + n, "generatedImage(await tools.image_gen__imagegen({}))", [part(n)]);
const encode = (records: Json[]) => records.map(r => JSON.stringify(r) + "\n").join("");
const file = (home: string, id: string) => join(home, "sessions", "rollout-2026-12-14T00-00-00-" + id + ".jsonl");
function fixture(records: Json[], home = join(root, randomUUID()), base: Json = {}) {
  const id = randomUUID(), sessions = join(home, "sessions");
  mkdirSync(sessions, { recursive: true });
  const original = encode([{ type: "session_meta", payload: { id, timestamp: at, source: "cli", ...base } }, ...records]);
  writeFileSync(file(home, id), original);
  writeSelection({ threadId: id, auto: true, unchecked: {}, autoAt: at, autoSince: at });
  const add = (...more: Json[]) => appendFileSync(file(home, id), encode(more));
  function compact(n: number, prompts: Json[]) {
    const input = [...prompts, { type: "compaction", id: "C" + n, encrypted_content: "opaque" + n }];
    add({ type: "compacted", payload: { message: "", replacement_history: input } });
    return input;
  }
  function send(input: Json[], turn = "t1") {
    const { body, report } = rewriteBody(Buffer.from(JSON.stringify({ input })), undefined, id, sessions, selectionDir, turn);
    assert.equal(report.auto, true);
    const out: Json[] = JSON.parse(body.toString()).input;
    const images = findImages(out).map(ref => {
      const item = out[ref.item];
      return source((item.content ?? item.output)[ref.part!].image_url.split(",")[1]);
    });
    return { body, images, listed: report.compacted?.listed ?? 0 };
  }
  return { home, id, sessions, original, add, compact, send };
}

// A new subprocess on each fetch eliminates the MCP server's in-memory caches.
async function fetchImages(f: ReturnType<typeof fixture>, ids: number[], turn = "t2") {
  const child = spawn(process.execPath, [join(import.meta.dirname, "../../plugin/src/plugin-server.ts")], {
    env: { ...process.env, CODEX_HOME: f.home }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"], timeout: 15000,
  });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function rpc(id: number, method: string, params: Json) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const line = await lines.next();
    assert(!line.done, "MCP server closed before replying to " + method);
    const reply = JSON.parse(line.value);
    assert.equal(reply.id, id);
    assert(!reply.error);
    return reply.result;
  }
  try {
    await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "replay", version: "1" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const list = await rpc(2, "tools/list", {});
    assert(list.tools.some((tool: Json) => tool.name === "cam_view_image"));
    const result = await rpc(3, "tools/call", {
      name: "cam_view_image", arguments: { ids: ids.map(imageId) },
      _meta: { threadId: f.id, "x-codex-turn-metadata": { thread_id: f.id, turn_id: turn } },
    });
    const content: Json[] = result.content;
    const sources = content.filter(p => p.type === "image").map(p => source(p.data));
    const exact = sources.length === ids.length && sources.every((s, i) => s === ids[i]);
    return { sources, exact, error: !!result.isError, content };
  } finally {
    child.stdin.end();
    await closed;
  }
}

const first = user("create"), second = user("continue");
async function depthSweep() {
  const order = [8, 1, 7, 2, 6, 3, 5, 4];
  const input = [first, ...Array.from({ length: 8 }, (_, i) => generate(i + 1)).flat()];
  const f = fixture([start("t1"), ...items(input), start("t2"), ...items([second])]);
  let request: Json[] = [...input, second];
  const rows = [];
  for (let depth = 0; depth <= 10; depth++) {
    if (depth) request = f.compact(depth, [first, second]);
    if (![0, 1, 2, 3, 10].includes(depth)) continue;
    const out = f.send(request, "t2");
    const returned = await fetchImages(f, order);
    rows.push({ depth, listed: out.listed, sent: out.images.length, fetched: returned.sources.length, exactOrderAndBytes: returned.exact });
  }
  return rows;
}

async function copyAcrossCompaction() {
  const before = [first, ...generate(1), second];
  const f = fixture([start("t1"), ...items(before.slice(0, -1)), start("t2"), ...items([second])]);
  const omitted = f.send(before, "t2");
  const fetched = await fetchImages(f, [1]);
  assert(fetched.exact);
  const result = pair("fetch", "await tools.cam_view_image({ids:['IMG-001']})",
    fetched.content.map(p => p.type === "image" ? { type: "input_image", image_url: "data:" + p.mimeType + ";base64," + p.data }
      : { type: "input_text", text: p.text }));
  f.add(...items(result));
  const supplied = f.send([...before, ...result], "t2");
  const compacted = f.send(f.compact(1, [first, second]), "t2");
  const again = await fetchImages(f, [1]);
  return { beforeFetch: omitted.images, afterFetch: supplied.images, afterCompaction: compacted.images,
    listed: compacted.listed, canFetchAgain: again.exact };
}

// Code mode lets the model forward just image(p), dropping the MCP text that
// carries the original id. Compare both paths using the same returned bytes.
async function copyIdentity() {
  const rows = [];
  for (const imageOnly of [false, true]) {
    const f = fixture([start("t1"), ...items([first, ...generate(1), ...generate(2)]), start("t2"), ...items([second])]);
    const fetched = await fetchImages(f, [2]);
    assert(fetched.exact);
    const parts = fetched.content.filter(p => !imageOnly || p.type === "image");
    const code = 'const r=await tools.mcp__codex_attachment_manager__cam_view_image({ids:["IMG-002"]});' +
      'for(const p of r.content) if(p.type==="image") image(p);' + (imageOnly ? "" : " else text(p.text);");
    const output = parts.map(p => p.type === "image" ? { type: "input_image", image_url: "data:" + p.mimeType + ";base64," + p.data }
      : { type: "input_text", text: p.text });
    f.add(...items(pair("fetch", code, output)));
    const index = loadThreadIndex(f.sessions, f.id);
    assert(index.items, "copy comparison requires the indexed history");
    const refs = findImages(index.items);
    assert.equal(refs.at(-1)?.contentId, refs[1].contentId);
    rows.push({ imageOnly, returned: fetched.sources, indexed: index.images.map(im => im.id),
      copies: [...index.copies.values()].map(copy => copy.of) });
  }
  return rows;
}

function retryAndClassification() {
  const input = [first, ...generate(1)];
  const f = fixture([start("t1"), ...items(input)]);
  const original = f.send(input);
  const view = 'image(await tools.view_image({path:"later.png"}))';
  f.add(...items(pair("view", view, [part(1)])));
  const retry = f.send(input);
  const g = fixture([start("t1"), ...items(input)]);
  const c1 = g.compact(1, [first]);
  const origin = g.send(c1);
  const immediateRetryEqual = origin.body.equals(g.send(c1).body);
  g.add(...items(generate(2)));
  g.compact(2, [first]);
  const replay = g.send(c1);
  const hint = { type: "input_text", text: "Generated images are saved to output as sample.png by default" };
  const mixed = (extra: Json[]) => findImages(pair("mixed", view + "; " + generate(2)[0].input,
    [part(1), part(2), ...extra])).map(r => r.kind);
  return { immediateRetryEqual, sameC1AfterC2: origin.body.equals(replay.body), c1Sent: origin.images,
    c1SentAfterC2: replay.images, firstRequestStableAfterView: original.body.equals(retry.body),
    laterNameInOldRequest: retry.body.includes("later.png"), mixed: mixed([]), mixedWithHint: mixed([hint]) };
}

async function inheritance() {
  const rows = [];
  for (const fault of ["intact", "missing", "truncated", "malformed"]) {
    const p = fixture([start("t1"), ...items([first, ...generate(1)])]);
    const child = fixture([start("t2"), ...items([second, ...generate(2)])], p.home,
      { forked_from_id: p.id, history_base: { thread_id: p.id, end_byte_offset: Buffer.byteLength(p.original) } });
    // The parent's later content must not leak into the fork.
    p.add(...items(generate(3)));
    const before = await fetchImages(child, [1, 2]);
    assert(before.exact);
    const path = file(p.home, p.id);
    if (fault === "missing") renameSync(path, path + ".absent");
    if (fault === "truncated") writeFileSync(path, p.original.split("\n")[0] + "\n");
    if (fault === "malformed") {
      writeFileSync(path, p.original.replace('"custom_tool_call_output"', '"custom_tool_call_output!'));
      utimesSync(path, new Date(at), new Date(at));
    }
    const missing: string[] = [];
    readThreadHistory(child.sessions, child.id, missing);
    const after = await fetchImages(child, [1]);
    rows.push({ fault, missing: missing.length, before: before.sources, requested: 1, returned: after.sources, error: after.error });
  }
  return rows;
}

try {
  console.log(JSON.stringify({ depthSweep: await depthSweep(), copy: await copyAcrossCompaction(), copyIdentity: await copyIdentity(),
    retry: retryAndClassification(), inheritance: await inheritance() }, null, 2));
} finally {
  scratch.remove();
}
