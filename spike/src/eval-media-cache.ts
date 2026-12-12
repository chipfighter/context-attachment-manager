// Controlled prefix experiment. Only --live sends synthetic data using the local Codex ChatGPT subscription.
// Usage: node spike/src/eval-media-cache.ts <fixture-dir> frames|native|video [--live] [--probe|--keep-only]
// The loopback relay changes only tagged fixture messages. No changes to CAM, the installed proxy or user config.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join, resolve } from "node:path";
import { homedir } from "node:os";
import { once } from "node:events";
import { AppServer } from "./appserver.ts";
import { text } from "./testkit.ts";
import { forwardHeaders, routeOf } from "../../plugin/src/proxy.ts";
import { encodeBody, outboundProxy, parseBody } from "../../plugin/src/core/engine/transport.ts";
import { closeConnections, sendUpstream } from "../../plugin/src/core/engine/upstream.ts";

type Json = Record<string, any>;
const [dir, mode, ...flags] = process.argv.slice(2);
assert(dir && ["frames", "native", "video"].includes(mode) && flags.every(x => ["--live", "--probe", "--keep-only"].includes(x)));
if (flags.includes("--live")) {
  assert(mode !== "video" || flags.includes("--probe"), "Use --probe for video_read capability checks");
  assert(/^fixture-[a-zA-Z0-9]+$/.test(basename(resolve(dir)))
    && resolve(dir, "..") === resolve("local/av-cache"), "Use the synthetic folder from eval-media-fixture.ts");
}
const model = mode === "frames" ? "gpt-6.2-sol" : "gpt-6.3-astra";
const url = (name: string) => "data:" + (name.endsWith("png") ? "image/png" : "audio/wav") + ";base64," +
  readFileSync(join(dir, name)).toString("base64");
const frames = Array.from({ length: 16 }, (_, i) => url("f" + String(i + 1).padStart(2, "0") + ".png"));
const wave = url("wave.png"), spectrum = url("spectrum.png");
const audio = url("tone.wav"), segment = url("segment.wav"), detail = url("detail.wav");
const prompts = [
  "Inspect the 16 frames at 4 fps from 3 to 7 s. Which frame first has a globally inverted palette? Reply with its 1-based index only.",
  "Inspect the full 12 s soundtrack. How many isolated sound bursts are present? Answer with one digit only.",
  "Title check. Reply only ALPHA.",
  "Copy check. Reply only BRAVO.",
  "Caption check. Reply only CHARLIE.",
  "Inspect the new pair at 4.75 and 5 seconds. Which frame has more bright yellow in the upper part of the right half? Only FIRST or SECOND.",
  "Header check. Reply only DELTA.",
  "End check. Reply only ECHO.",
];
const expected = ["9", "1", "ALPHA", "BRAVO", "CHARLIE", "SECOND", "DELTA", "ECHO"];
const marker = (i: number) => "[CAM fixture " + (i + 1) + "] " + prompts[i];
const asText = (text: string) => ({ type: "input_text", text });
const image = (image_url: string) => ({ type: "input_image", image_url });
const sound = (audio_url: string) => ({ type: "input_audio", audio_url });
const ranges = new Map([[0, "00:03–00:07"], [1, "soundtrack 00:00–00:12"], [5, "00:04.75–00:05.25"]]);

// One deterministic read sequence per arm. Simulate the same targeted re-read in both arms.
function compose(input: Json[], step: number, fold: boolean) {
  const seen: number[] = [];
  const result = input.flatMap((item): Json[] => {
    if (item.role !== "user" || !Array.isArray(item.content)) return [item];
    const i = prompts.findIndex((_, j) => item.content.some((p: Json) => p.text === marker(j)));
    if (i < 0) return [item];
    seen.push(i);
    if (!ranges.has(i)) return [item];
    const add = (...parts: Json[]) => [{ ...item, content: [...item.content, ...parts] }];
    if (fold && step >= (i === 5 ? 6 : 2)) return add(asText("Earlier clip.mp4 " + ranges.get(i) + ". Re-read if needed."));
    if (i === 1) return mode === "frames" ? add(image(wave), image(spectrum)) : add(sound(audio));
    const clip = i === 0 ? frames : frames.slice(7, 9);
    if (mode === "frames") return add(...clip.map(image));
    const track = i === 0 ? segment : detail;
    if (mode === "native") return add(...clip.map(image), sound(track));
    // Replay a documented client-side video_read result. No file upload or server-side asset.
    const start = i === 0 ? 3 : 4.75;
    const video_id = "fixture", call_id = "call_fixture" + i;
    return [...add({ type: "input_video_reference", video_id, execution: "client" }),
      { type: "video_read_call", id: "vrc_fixture" + i, call_id, execution: "client", status: "completed", video_id,
        start_seconds: start, end_seconds: start + clip.length / 4, modalities: ["frames", "audio"],
        frames: { fps: 4, size: { width: 320, height: 180 } }, compression: 0.05 },
      { type: "video_read_call_output", call_id, execution: "client", status: "completed", output: {
        frames: clip.map((image_url, j) => ({ timestamp_seconds: start + j / 4, image_url })),
        audio: { start_seconds: start, audio_url: track },
      } }];
  });
  assert.deepEqual(seen, prompts.slice(0, step + 1).map((_, i) => i));
  return result;
}

function dryRun() {
  for (const fold of [false, true]) {
    let previous: Json[] = [];
    for (let step = 0; step < prompts.length; step++) {
      const items = prompts.slice(0, step + 1).map((_, i) => ({ type: "message", role: "user", content: [asText(marker(i))] }));
      const sent = compose(items, step, fold);
      assert.deepEqual(sent, compose(items, step, fold));
      const resets = fold && (step === 2 || step === 6);
      assert.equal(JSON.stringify(sent.slice(0, previous.length)) !== JSON.stringify(previous), resets);
      const json = JSON.stringify(sent);
      assert.equal(json.includes(frames[0]), !fold || step < 2);
      assert.equal(json.includes(frames[7]), !fold || step < 2 || step === 5);
      assert.equal(json.includes(mode === "frames" ? wave : audio), step >= 1 && (!fold || step < 2));
      previous = sent;
    }
  }
  console.log(mode, "offline request and retry checks passed");
}

type Trial = { step: number; fold: boolean; requests: number; bytes: number; wire: number; status: number };
async function run() {
  const parent = resolve("local/av-cache");
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, mode + "-"));
  const work = join(root, "empty");
  mkdirSync(work);
  const endpoint = "/backend-api/codex/responses";
  const host = "chatgpt.com";
  const target = { host, port: 443, secure: true, via: outboundProxy(process.env, undefined, host) };
  let current: Trial | undefined;
  const catalogue = JSON.parse(readFileSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json"), "utf8"));
  assert(catalogue.models.some((m: Json) => m.slug === model), "Model missing in the local Codex catalog");
  const relay = createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
    const trial = current;
    if (req.method === "GET" && req.url?.startsWith("/backend-api/codex/models")) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ models: catalogue.models }));
      return;
    }
    if (!trial || req.method !== "POST" || req.url !== endpoint || routeOf(endpoint, req.headers)?.host !== host) {
      res.writeHead(404).end(); return;
    }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const encoding = req.headers["content-encoding"];
      const body = parseBody(Buffer.concat(chunks), encoding).parsed?.json;
      assert(body && body.model === model && body.reasoning?.effort === "low" && !body.previous_response_id,
        JSON.stringify({ model: body?.model, effort: body?.reasoning?.effort, encoding, previous: !!body?.previous_response_id }));
      body.input = compose(body.input, trial.step, trial.fold);
      if (mode === "video") body.tools = [...(body.tools ?? []), { type: "video_read", execution: "client" }];
      const decoded = Buffer.from(JSON.stringify(body));
      const wire = encodeBody(decoded, encoding);
      assert.equal(++trial.requests, 1, "unexpected extra request");
      trial.bytes = decoded.length;
      trial.wire = wire.length;
      const headers = forwardHeaders(req.headers, host);
      headers["content-length"] = String(wire.length);
      const signal = AbortSignal.timeout(90_000);
      const answer = await sendUpstream(target, { method: "POST", path: endpoint, headers, body: wire }, signal);
      trial.status = answer.status;
      res.writeHead(answer.status, answer.headers);
      res.on("close", () => { if (!res.writableFinished) answer.cancel(); });
      answer.body.on("error", () => res.destroy()).pipe(res);
    } catch (err) {
      console.error(String(err).slice(0, 300));
      if (!res.headersSent) res.writeHead(400);
      res.end("fixture relay failed");
    }
  });
  relay.on("clientError", (error, socket) => { console.log(error.name, (error as NodeJS.ErrnoException).code); socket.destroy(); });
  relay.on("upgrade", (_, socket) => socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"));
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const addr = relay.address();
  assert(addr && typeof addr === "object");
  const config = [
    'openai_base_url="http://localhost:' + addr.port + '/backend-api/codex"', "features.respect_system_proxy=true",
    "notify=[]", 'web_search="disabled"', 'model_reasoning_effort="low"', "features.shell_tool=false", "features.multi_agent=false",
    ...["node_repl", "blender", "codegraph", "drawio"].map(key => "mcp_servers." + key + ".enabled=false"),
    ...["computer-use@openai-bundled", "unified-computer-use@openai-bundled", "chrome@openai-bundled",
      "browser@openai-bundled", "codex-app-tools@openai-bundled", "codex-attachment-manager@codex-attachment-manager"]
      .map(key => "plugins." + key + ".enabled=false"),
  ];
  const app = new AppServer("codex", config.flatMap(c => ["-c", c]), { NO_PROXY: undefined, no_proxy: undefined }, join(root, "app.log"));
  const rows: Json[] = [];
  console.log("Run:", root);
  try {
    await app.initialize({ experimentalApi: true });
    const probe = flags.includes("--probe");
    const order = probe || flags.includes("--keep-only") ? [false] : [false, true, true, false];
    for (const [idx, fold] of order.entries()) {
      const { thread, model: selected } = await app.request("thread/start", {
        model, cwd: work, sandbox: "read-only", approvalPolicy: "never", ephemeral: true, environments: [],
        baseInstructions: "Synthetic test " + randomUUID() + ". Answer each question briefly. Never use tools. Follow the requested answer format.",
      });
      assert.equal(selected, model);
      let previous = { inputTokens: 0, cachedInputTokens: 0 };
      for (let step = 0; step < (probe ? 1 : prompts.length); step++) {
        const trial = current = { step, fold, requests: 0, bytes: 0, wire: 0, status: 0 };
        const before = app.notifications.length;
        const start = Date.now();
        const { turn } = await app.request("turn/start", { threadId: thread.id, input: [text(marker(step))], effort: "low" });
        let firstMs: number | null = null;
        const done = await app.waitFor(n => {
          if (n.method === "item/agentMessage/delta" && n.params.turnId === turn.id) firstMs ??= Date.now() - start;
          return n.method === "turn/completed" && n.params.turn.id === turn.id;
        }, 120_000);
        current = undefined;
        const events = app.notifications.slice(before).filter(n => n.params.turnId === turn.id);
        const usage = events.filter(n => n.method === "thread/tokenUsage/updated").at(-1)?.params.tokenUsage;
        if (done.params.turn.status !== "completed" || !usage || trial.status !== 200) {
          throw new Error(JSON.stringify({ trial, message: done.params.turn.error?.message, usage: !!usage }).slice(0, 520));
        }
        assert.equal(trial.requests, 1);
        const input = usage.total.inputTokens - previous.inputTokens;
        const cached = usage.total.cachedInputTokens - previous.cachedInputTokens;
        assert(input > 0 && cached >= 0 && cached <= input);
        assert.equal(input, usage.last.inputTokens);
        assert.equal(cached, usage.last.cachedInputTokens);
        previous = usage.total;
        const answer = events.filter(n => n.method === "item/completed" && n.params.item.type === "agentMessage")
          .map(n => n.params.item.text).join(" ").trim().toUpperCase().replace(/[.*]/g, "");
        const row = { run: flags.includes("--keep-only") ? 5 : idx + 1, arm: fold ? "batch" : "keep", step: step + 1, input, cached, uncached: input - cached,
          bytes: trial.bytes, wire: trial.wire, firstMs, ms: Date.now() - start, correct: answer === expected[step],
          answer: /^(\d{1,2}|FIRST|SECOND|ALPHA|BRAVO|CHARLIE|DELTA|ECHO)$/.test(answer) ? answer : "other" };
        rows.push(row);
        writeFileSync(join(root, "results.json"), JSON.stringify({ model, effort: "low", mode, rows }, null, 2));
        console.log(row.run, row.arm, row.step, input, cached, input - cached, firstMs, row.correct ? "ok" : "miss " + row.answer);
      }
    }
  } finally {
    relay.close();
    relay.closeAllConnections();
    closeConnections();
    await app.stop();
  }
}

dryRun();
if (flags.includes("--live")) await run();
