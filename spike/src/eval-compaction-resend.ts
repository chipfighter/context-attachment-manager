// #40. Run from the repository root with Node 24+. --source selects a checkout
// containing plugin/src/proxy.ts. --no-reader omits the cam_view_image declaration.
// One synthetic turn, uncompressed HTTP bodies, no credentials or remote service.
// roundTripMs sums local POSTs through the end of each response. Fixture creation,
// process startup and upstream body checks are outside this diagnostic timer.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdtempDisposableSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buffer } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { engineHealth } from "../../plugin/src/engine.ts";
import { toolsFor } from "../../plugin/src/mcp-codex.ts";
import { capacityPng } from "./eval-v20-capacity.ts";
import { engineTestPort } from "./proxy-test-ports.ts";
import { line, startThread, THREAD, turn, upload } from "./testfixtures.ts";

type Item = Record<string, any>;
const { values } = parseArgs({ options: { source: { type: "string" }, "no-reader": { type: "boolean" } } });
const proxy = resolve(values.source ?? join(import.meta.dirname, "../.."), "plugin/src/proxy.ts");
const reader = toolsFor("en").find(tool => tool.name === "cam_view_image")!;
const tools = values["no-reader"] ? [] : [{ type: "function", name: "mcp__codex_attachment_manager__" + reader.name,
  description: reader.description, parameters: reader.inputSchema }];
const id = (n: number) => "IMG-" + String(n).padStart(3, "0");
const urls = new Map<string, string>();
function png(n: number, side: number) {
  const bytes = capacityPng(n, side);
  urls.set("data:image/png;base64," + bytes.toString("base64"), id(n));
  return bytes;
}
function action(call_id: string, n?: number) {
  const output = n ? [{ type: "input_image", image_url: "data:image/png;base64," +
    png(n, n === 12 ? 378 : 145).toString("base64") }] : "done " + call_id;
  return [{ type: "function_call", name: n ? "screenshot" : "inspect", call_id, arguments: "{}" },
    { type: "function_call_output", call_id, output }];
}
const records = (items: Item[]) => items.map(item => line("response_item", item)).join("");
function scenario(root: string) {
  const message = (role: string, text: string) => ({ type: "message", role, content: [{ type: "input_text", text }] });
  const first = message("user", "Inspect the interface and continue with the task.");
  const summary = "Local summary of progress. Continue inspecting.";
  const input: Item[] = [{ type: "additional_tools", role: "developer" },
    ...[1, 2, 3, 4].map(n => message("developer", "dev " + n)),
    message("user", "context"), first, message("user", summary)];
  const file = startThread(join(root, "codex", "sessions"), THREAD, { source: "cli" }, 0,
    turn("t") + records([first]) + upload("msg_1", "t", [1, 2, 3].map(n => [n + ".png", png(n, 711)])) +
    records(Array.from({ length: 8 }, (_, i) => action("before" + i, i + 4)).flat()) +
    line("compacted", { message: summary, replacement_history: input }));
  writeSelection({ threadId: THREAD, auto: true, autoSince: "2026-09-24T10:00:00Z", unchecked: {} }, join(root, "selection"));
  return (step: number) => {
    if (step > 1) {
      const extra = action("after" + step, step === 8 ? 12 : undefined);
      appendFileSync(file, records(extra));
      input.push(...extra);
    }
    return JSON.stringify({ model: "synthetic", tools, input });
  };
}

// Inspect only actual Responses input parts. Match every image byte-for-byte,
// including the live screenshot already present in the last 54 client bodies.
function inspect(raw: Buffer, step: number) {
  const { input, tools: forwardedTools } = JSON.parse(raw.toString());
  assert.deepEqual(forwardedTools, tools);
  const parts: Item[] = input.flatMap((item: Item) => item.content ?? item.output ?? []);
  const text = parts.map(p => p.text).join("\n");
  const originals = parts.filter(p => p.type === "input_image").map(p => {
    const found = urls.get(p.image_url);
    assert.ok(found, "unexpected upstream image at step " + step);
    return found;
  });
  for (let n = 1; n <= 11; n++) assert.ok(text.includes(id(n)), "missing " + id(n) + " at step " + step);
  assert.equal(originals.filter(name => name === id(12)).length, Number(step >= 8));
  return originals.filter(name => name !== id(12));
}

async function post(port: number, path: string, body: string, headers: Record<string, string>) {
  const request = http.request({ hostname: "127.0.0.1", port, path, method: "POST",
    headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), ...headers },
    signal: AbortSignal.timeout(15_000) });
  const response = once(request, "response");
  request.end(body);
  const [res] = await response;
  const text = (await buffer(res)).toString();
  assert.equal(res.statusCode, 200, text);
  return JSON.parse(text);
}

async function replay(root: string) {
  const bodyAt = scenario(root);
  const port = await engineTestPort("perf");
  const received: Buffer[] = [];
  await using upstream = http.createServer(async (req, res) => {
    try {
      received.push(await buffer(req));
      res.writeHead(req.url === "/v1/responses" ? 200 : 404).end("{}");
    } catch { res.destroy(); }
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const upstreamPort = (upstream.address() as AddressInfo).port;
  const child = spawn(process.execPath, [proxy, "--stay", "--port", String(port)], {
    env: { CAM_DATA_DIR: root, CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"),
      GEMINI_HOME: join(root, "gemini"), LOCALAPPDATA: root, HOME: root, USERPROFILE: root, NO_PROXY: "*",
      SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: root, TMP: root, TMPDIR: root },
    stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
  });
  const closed = once(child, "close");
  closed.catch(() => {});
  try {
    const deadline = Date.now() + 10_000;
    let health;
    do {
      health = await engineHealth(port, 300);
      if (health?.pid === child.pid) break;
      await sleep(30);
    } while (child.exitCode === null && Date.now() < deadline);
    assert.ok(health && health.pid === child.pid, "synthetic engine did not start");
    const registration = await post(port, "/__cam/routes",
      JSON.stringify({ platform: "codex", baseUrl: `http://127.0.0.1:${upstreamPort}/v1` }), { "x-cam-panel": "1" });
    const path = new URL(registration.baseUrl).pathname + "/responses";
    const rows = [];
    let roundTripMs = 0;
    for (let step = 1; step <= 61; step++) {
      const body = bodyAt(step);
      const start = performance.now();
      await post(port + 1, path, body, { "x-codex-turn-metadata": JSON.stringify({ thread_id: THREAD, turn_id: "t" }) });
      roundTripMs += performance.now() - start;
      assert.equal(received.length, 1);
      const raw = received.pop()!;
      rows.push({ before: Buffer.byteLength(body), after: raw.length, resent: inspect(raw, step) });
    }
    const logs = join(root, "proxy");
    const reports = readdirSync(logs).sort().flatMap(file => readFileSync(join(logs, file), "utf8").trim().split("\n"))
      .map(row => JSON.parse(row)).filter(row => row.threadId === THREAD).map(row => row.rewrite);
    assert.equal(reports.length, rows.length);
    const counts = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [id(i + 1), 0]));
    let beforeBytes = 0, afterBytes = 0, unknown = 0;
    for (const [i, row] of rows.entries()) {
      const report = reports[i];
      assert.equal(report.decodedBefore, row.before);
      assert.equal(report.decodedAfter, row.after);
      assert.equal(report.compacted?.listed, 11);
      assert.deepEqual(report.compacted.resent, row.resent);
      assert.equal(report.images, Number(i >= 7));
      unknown += report.unknown ?? 0;
      beforeBytes += row.before;
      afterBytes += row.after;
      for (const name of row.resent) counts[name]++;
    }
    return { version: health.version, build: health.build, reader: !!tools.length, requests: rows.length,
      beforeBytes, afterBytes, roundTripMs: Math.round(roundTripMs), unknown, compactedIdsPresentOnEveryRequest: true,
      compactedOriginals: Object.values(counts).reduce((sum, n) => sum + n, 0), counts,
      first: rows[0], second: rows[1], eighth: rows[7], last: rows.at(-1) };
  } finally {
    upstream.closeAllConnections();
    child.kill();
    await closed;
  }
}

using scratch = mkdtempDisposableSync(join(tmpdir(), "cam-compaction-resend-"));
console.log(JSON.stringify(await replay(scratch.path), null, 2));
