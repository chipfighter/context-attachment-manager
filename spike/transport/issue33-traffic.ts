// Stage 0, #33. Run: node spike/transport/issue33-traffic.ts [issue33] [uniform] [packs] [medium] [burst]
// Pass --loopback alone to check four baseline snapshots via the real HTTP engine
// on loopback with an isolated synthetic rollout and no credentials or external endpoint.
// Pass --engine alone for three isolated runs of the buffered request rewriter
// and async Zstd encoder. --engine-before measures the alternative note anchor.
// Each request adds one completed tool pair after step 0. The packs scenario
// groups 2, 4 and 2 images. Other scenarios return one image at a time. No retries, pins, re-reads or compactions. The 427 requests assume
// uninterrupted repeats ending at #427. Sizes are the rounded decimal MB in the issue.
// This offline experiment uses CAM's real selection, rewrite and Zstd encoder. Only the
// proposed omission sets are simulated. It retains the current note placement and uses
// minimal tool text. No HTTP, WS, upstream cache, actual content or model latency is measured.
// Updates are 1-based request numbers. Steps count completed pairs. A run with no
// compaction and no other visual activity has the same baseline as waiting for compaction.
// In burst, waiting indefinitely for eight quiet steps also yields the baseline.
import assert from "node:assert/strict";
import { zstdDecompressSync } from "node:zlib";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { buildIndex, type Parsed } from "../../plugin/src/adapters/codex/thread-index.ts";
import { rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import type { Access } from "../../plugin/src/adapters/codex/generated.ts";
import { rewriteItems } from "../../plugin/src/adapters/protocols/openai-responses/rewrite.ts";
import { autoChoice } from "../../plugin/src/core/session.ts";
import { encodeBody, encodeBodyAsync } from "../../plugin/src/core/engine/transport.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { engineTestPort } from "../src/proxy-test-ports.ts";
import { itemsAt, schedule, packs, uniform, type Image } from "./issue33-fixture.ts";

const MiB = 1024 ** 2;
type Item = Record<string, any>;
const only = process.argv.slice(2);
const run = (name: string) => !only.length || only.includes(name);

function policy(window: number, pressure = false) {
  const omitted = new Set<number>();
  let deferred = new Set<number>();
  const updates: number[] = [];
  const threshold = window * 2 * MiB;
  return {
    name: window ? String(window) + (pressure ? "-pressure" : "-once") : "current",
    updates, omitted, images: 0, raw: 0, zstd: 0, peak: 0, base64: 0, encodingMs: 0,
    check(t: number, images: Image[]) {
      if (!window || t < window + 16 || (t - 16) % window) return;
      const eligible = images.filter(g => !omitted.has(g.step) && t - g.step >= 16);
      const score = (a: Image[]) => a.reduce((n, g) => n + g.bytes * (t - g.step), 0);
      if (score(eligible) < threshold) { deferred.clear(); return; }
      const active = images.some(g => t - g.step < 8);
      const high = pressure && score(eligible.filter(g => t - g.step >= 24)) >= 2 * threshold;
      const before = omitted.size;
      for (const g of eligible) {
        if (!active || deferred.has(g.step) || (high && t - g.step >= 24)) omitted.add(g.step);
      }
      deferred = new Set(eligible.filter(g => !omitted.has(g.step)).map(g => g.step));
      if (omitted.size > before) updates.push(t + 1);
    },
  };
}

function replay(name: string, schedule: Image[], ends: number[]) {
  const policies = name === "uniform" || name === "packs" ? [policy(0)] : [policy(0), policy(32), policy(64), policy(32, true), policy(64, true)];
  const input: Item[] = [];
  const history: Parsed[] = [{ offset: 0, timestamp: null, type: "event_msg", payload: { type: "task_started", turn_id: "t1" } }];
  const append = (payload: Item) => {
    input.push(payload);
    history.push({ offset: input.length, timestamp: null, type: "response_item", payload });
  };
  const header = Buffer.from('{"model":"gpt-6.2-sol","stream":true,"input":[');
  const comma = Buffer.from(","), end = Buffer.from("]}");
  // Reuse immutable serialized PNG items. Compress the full JSON anew for every request.
  const cache = new Map<string, Buffer>();
  function serialize(item: Item) {
    if (item.type !== "custom_tool_call_output" || !item.output.some((p: Item) => p.type === "input_image")) return Buffer.from(JSON.stringify(item));
    if (!cache.has(item.call_id)) cache.set(item.call_id, Buffer.from(JSON.stringify(item)));
    return cache.get(item.call_id)!;
  }
  let encodeMs = 0, encodes = 0;
  for (let t = 0; t <= Math.max(...ends); t++) {
    itemsAt(t, schedule).forEach(append);
    const visible = schedule.filter(g => g.step <= t);
    const index = buildIndex("synthetic", history);
    assert.equal(index.images.length, visible.length);
    index.images.forEach((im, i) => assert.ok(im.kind === "generated" && im.replaceable && im.base64Chars === visible[i].bytes && im.pixelSha256));
    const baseline = autoChoice(index, 1, {}, true).leaveOut;
    assert.equal(baseline.size, 0, "expected v0.16.1 selection");
    const measured = new Map<string, { raw: number; zstd: number; ms: number }>();
    for (const p of policies) {
      p.check(t, visible);
      const drop = new Set(baseline);
      for (const [i, g] of visible.entries()) if (p.omitted.has(g.step)) drop.add(index.images[i].key);
      const fingerprint = [...drop].join(",");
      let bytes = measured.get(fingerprint);
      if (!bytes) {
        const { items, report } = rewriteItems(input, r => index.byKey.get(r.key), drop,
          r => index.byKey.get(r.key)?.pixelSha256 ?? null, { lang: "zh", auto: { currentTurn: 1 }, features: true });
        assert.equal(report.replaced.length, drop.size);
        assert.equal(report.sentContentIds.length, visible.length - drop.size);
        const chunks: Buffer[] = [header];
        for (const item of items) { if (chunks.length > 1) chunks.push(comma); chunks.push(serialize(item)); }
        const body = Buffer.concat([...chunks, end]);
        if (t === schedule[0].step) assert.ok(body.equals(Buffer.from(JSON.stringify({ model: "gpt-6.2-sol", stream: true, input: items }))));
        const start = performance.now();
        const size = encodeBody(body, "zstd").length;
        const ms = performance.now() - start;
        encodeMs += ms;
        encodes++;
        bytes = { raw: body.length, zstd: size, ms };
        measured.set(fingerprint, bytes);
      }
      p.raw += bytes.raw;
      p.zstd += bytes.zstd;
      p.encodingMs += bytes.ms;
      p.peak = Math.max(p.peak, bytes.zstd);
      p.images += visible.length - drop.size;
      p.base64 += visible.reduce((s, g) => s + (p.omitted.has(g.step) ? 0 : g.bytes), 0);
    }
    if (ends.includes(t)) {
      const results = policies.map(({ name, updates, images, raw, zstd, peak, base64, encodingMs }) => ({
        name, updates, images, base64, raw, zstd, peak, encodingMs: Math.round(encodingMs),
        savedPct: Number((100 * (1 - zstd / policies[0].zstd)).toFixed(3)),
      }));
      // Identical outputs at one step share a measurement, so timing applies to distinct encodes only.
      console.log(JSON.stringify({ name, node: process.version, zstd: process.versions.zstd,
        steps: t, requests: t + 1, encodes, encodeMs: Math.round(encodeMs), results }));
    }
  }
}

async function loopback(root: string, schedule: Image[]) {
  const id = randomUUID(), sessions = join(root, "sessions");
  mkdirSync(sessions);
  const file = join(sessions, "rollout-2026-12-14T00-00-00-" + id + ".jsonl");
  const line = (type: string, payload: Item) => JSON.stringify({ type, payload }) + "\n";
  writeFileSync(file, line("session_meta", { id }) + line("event_msg", { type: "task_started", turn_id: "t1" }));
  writeSelection({ threadId: id, auto: true, autoSince: "2026-12-14T00:00:00Z", unchecked: {} }, join(root, "selection"));
  const port = await engineTestPort("http");
  let calls = 0, received: Buffer = Buffer.alloc(0);
  const upstream = http.createServer(async (req, res) => {
    calls++;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    received = Buffer.concat(chunks);
    res.end("{}");
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const addr = upstream.address();
  assert(addr && typeof addr === "object");
  const child = spawn(process.execPath, [join(import.meta.dirname, "../src/proxy-http-fixture.ts")], {
    windowsHide: true, env: { ...process.env, CAM_DATA_DIR: root, CODEX_HOME: root, LOCALAPPDATA: root, CAM_LANG: "zh",
      CLAUDE_CONFIG_DIR: root, NO_PROXY: "*", no_proxy: "*", CAM_TEST_PROXY_PORT: String(port),
      CAM_TEST_UPSTREAM_PORT: String(addr.port), CAM_TEST_UPSTREAM_H2: "0", CAM_TEST_ENGINE_ARGS: "" },
  });
  const closed = once(child, "close");
  try {
    for (let n = 0; (await engineHealth(port, 300, undefined, root))?.pid !== child.pid; n++) {
      assert(n < 100 && child.exitCode === null, "engine unavailable");
      await sleep(100);
    }
    const input: Item[] = [];
    const body = (items: Item[]) => Buffer.from(JSON.stringify({ model: "gpt-6.2-sol", stream: true, input: items }));
    for (let t = 0; t <= 426; t++) {
      const items = itemsAt(t, schedule);
      input.push(...items);
      appendFileSync(file, items.map(p => line("response_item", p)).join(""));
      if (![1, 83, 214, 427].includes(t + 1)) continue;
      const before = calls;
      const response = await fetch("http://127.0.0.1:" + port + "/backend-api/codex/responses", {
        method: "POST", headers: { "content-type": "application/json", "content-encoding": "zstd",
          "x-codex-turn-metadata": JSON.stringify({ thread_id: id, turn_id: "t1" }) },
        body: Uint8Array.from(encodeBody(body(input), "zstd")), signal: AbortSignal.timeout(30000),
      });
      assert.equal(response.status, 200, await response.text());
      assert.equal(calls, before + 1);
      const index = buildIndex(id, input.map((payload, offset) => ({ type: "response_item", payload, offset, timestamp: null })));
      const expected = body(rewriteItems(input, r => ({ ...index.byKey.get(r.key)!, turn: 1 }), new Set(), () => null,
        { lang: "zh", auto: { currentTurn: 1 }, features: true }).items);
      assert.ok(zstdDecompressSync(received).equals(expected), "upstream body mismatch");
      const sync = encodeBody(expected, "zstd"), asyncBody = await encodeBodyAsync(expected, "zstd");
      assert.ok(received.equals(index.images.length ? asyncBody : sync));
      console.log(JSON.stringify({ request: t + 1, calls, images: index.images.length, sync: sync.length,
        async: asyncBody.length, upstream: received.length, sameContent: true }));
    }
  } finally {
    child.kill();
    await closed;
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
}

// Compare the serialized body, not a nominal insert position. The input array
// is always the last field, so a plain append preserves all but the final "]}".
function prefixChange(previous: Buffer, raw: Buffer, input: Item[]) {
  if (!previous.length) return null;
  const prefix = previous.subarray(0, -2);
  if (raw.subarray(0, prefix.length).equals(prefix)) return null;
  let byte = 0;
  while (byte < prefix.length && raw[byte] === prefix[byte]) byte++;
  const old = JSON.parse(previous.toString("utf8")).input as Item[];
  const item = old.findIndex((v, i) => JSON.stringify(v) !== JSON.stringify(input[i]));
  return { item, byte, call: input[item]?.call_id ?? null };
}

// The harness supplies capability evidence. No network request, model, or
// production switch is involved. Separate files avoid sharing verification
// results between arms. Reparse every request so digest work is included.
async function engineReplay(root: string, schedule: Image[], anchor: Access["anchor"]) {
  const turnId = "t1";
  const started = performance.now();
  const line = (type: string, payload: Item) => JSON.stringify({ type, payload }) + "\n";
  const arms = ([0, 32, 64] as const).map(interval => {
    const threadId = randomUUID(), dir = join(root, String(interval));
    const sessions = join(dir, "sessions"), selection = join(dir, "selection");
    mkdirSync(sessions, { recursive: true });
    const file = join(sessions, "rollout-2026-12-14T00-00-00-" + threadId + ".jsonl");
    writeFileSync(file, line("session_meta", { id: threadId, source: "cli" }) +
      line("event_msg", { type: "task_started", turn_id: turnId }) +
      line("turn_context", { turn_id: turnId, disabled_plugin_ids: [] }));
    writeSelection({ threadId, auto: true, autoSince: "2026-12-14T00:00:00Z", unchecked: {} }, selection);
    const access: Access | undefined = interval ? {
      threadId, turnId, available: true, checkingCompaction: false, interval, anchor,
    } : undefined;
    return {
      threadId, file, sessions, selection, access, interval, previous: Buffer.alloc(0) as Buffer,
      images: 0, zstd: 0, raw: 0, peak: 0, peakAt: 0, base64: 0,
      parseMs: 0, rewriteMs: 0, serializeMs: 0, encodeMs: 0, ms: [] as number[],
      omitted: new Set<string>(), changes: [] as Item[],
    };
  });
  const input: Item[] = [];
  const envelope = { model: "gpt-6.2-sol", stream: true, tools: [{ type: "function", name: "cam_view_image" }], input };
  let chars = 0;
  for (let t = 0; t <= 426; t++) {
    const items = itemsAt(t, schedule);
    input.push(...items);
    chars += schedule.find(g => g.step === t)?.bytes ?? 0;
    const added = items.map(i => line("response_item", i)).join("");
    const text = JSON.stringify(envelope);
    for (let j = 0; j < arms.length; j++) {
      const a = arms[(j + t) % arms.length];
      appendFileSync(a.file, added);
      const start = performance.now();
      const json = JSON.parse(text);
      const parsed = performance.now();
      const { report } = rewriteCodexInput({ json, text }, a.threadId, a.sessions, a.selection, turnId, null, a.access);
      const rewritten = performance.now();
      const raw = Buffer.from(JSON.stringify(json));
      const serialized = performance.now();
      const size = (await encodeBodyAsync(raw, "zstd")).length;
      const end = performance.now();
      a.parseMs += parsed - start;
      a.rewriteMs += rewritten - parsed;
      a.serializeMs += serialized - rewritten;
      a.encodeMs += end - serialized;
      a.ms.push(end - start);
      assert(report.auto && !report.skipped && !report.unknown && !report.historyUnavailable);
      assert.equal(report.images, schedule.filter(g => g.step <= t).length);
      const removed = report.replaced as { id: string; base64Chars: number }[];
      if (!a.access) assert.equal(removed.length, 0);
      const newly = removed.filter(r => !a.omitted.has(r.id)).map(r => r.id);
      for (const id of newly) a.omitted.add(id);
      assert.equal(removed.length, a.omitted.size, "retired image reappeared");
      const change = prefixChange(a.previous, raw, json.input);
      if (change) {
        assert(newly.length || t === schedule[0].step, "prefix moved between checkpoints");
        a.changes.push({ request: t + 1, ...change, newly });
      }
      if (newly.length) assert(change, "an omission must change the previous prefix");
      a.previous = raw;
      a.images += report.images - removed.length;
      a.base64 += chars - removed.reduce((n, r) => n + r.base64Chars, 0);
      a.raw += raw.length;
      a.zstd += size;
      if (size > a.peak) { a.peak = size; a.peakAt = t + 1; }
    }
    if ((t + 1) % 100 === 0) console.error("Replayed", t + 1, "of 427 requests per arm");
  }
  assert.equal(arms[0].images, 2152);
  const results = arms.map(({ interval, images, zstd, raw, peak, peakAt, base64, changes, parseMs, rewriteMs, serializeMs, encodeMs, ms }) => {
    ms.sort((a,b) => a - b);
    const quantile = (p: number) => Math.round(ms[Math.ceil(ms.length * p) - 1]);
    return { interval, images, base64, raw, zstd, peak, peakAt, changes,
      savedPct: Number((100 * (1 - zstd / arms[0].zstd)).toFixed(3)), parseMs: Math.round(parseMs),
      rewriteMs: Math.round(rewriteMs), serializeMs: Math.round(serializeMs), encodeMs: Math.round(encodeMs),
      totalMs: Math.round(parseMs + rewriteMs + serializeMs + encodeMs), p50Ms: quantile(.50), p95Ms: quantile(.95) };
  });
  console.log(JSON.stringify({ name: "issue33-engine", node: process.version, zstd: process.versions.zstd,
    requests: 427, anchor, elapsedMs: Math.round(performance.now() - started), maxRssKiB: process.resourceUsage().maxRSS, results }));
}

if (!only.every(arg => ["issue33", "packs", "uniform", "medium", "burst", "--loopback", "--engine", "--engine-before"].includes(arg))) {
  throw Error("Use issue33, packs, uniform, medium, burst, --loopback, --engine or --engine-before.");
}
if (only.includes("--engine") || only.includes("--engine-before")) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-engine-replay-"));
  try {
    Object.assign(process.env, { CAM_LANG: "zh", CODEX_HOME: temp.path, CAM_DATA_DIR: temp.path, CODEX_SQLITE_HOME: temp.path });
    await engineReplay(temp.path, schedule, only.includes("--engine-before") ? "before" : "after");
  } finally { temp.remove(); }
}
if (only.includes("--loopback")) {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cam-traffic-"));
  try { await loopback(temp.path, schedule); } finally { temp.remove(); }
}
if (only.includes("packs")) replay("packs", packs(), [426]);
if (only.includes("uniform")) replay("uniform", uniform(), [426]);
if (run("issue33")) replay("issue33", schedule, [426]);
if (run("medium")) for (const step of [26, 27]) replay("first-" + step, [{ step, bytes: 3 * MiB }], [50, 60, 70, 75, 80]);
if (run("burst")) replay("burst", Array.from({ length: 30 }, (_, i) => ({ step: 6 * (i + 1), bytes: 3 * MiB })), [180]);
