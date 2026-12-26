// Opt-in live baseline. Uses the signed-in Codex CLI, synthetic tool results, and an isolated
// CAM engine. No image-generation service. The native arm never enables automatic selection.
// See git show v0.19.0:eval/issue33/prefix_CN.md for --prefix with --audit and --groups.
// See git show v0.19.0:eval/issue33/pack_CN.md for --pack, --replicate and --batch-resume.
// node spike/transport/issue33-live.ts --live native|auto|managed [--recall] [--restart] [--meter] [--visual] [--drop] [--rebase] [--http] [--audit] [--matrix | --geometry | --formats | --chart | --edges | --row | --texture | --reverse] [--canvas | --guard]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { engineHealth } from "../../plugin/src/engine.ts";
import { codexHome } from "../../plugin/src/adapters/codex/codexconfig.ts";
import { imageData, loadThreadIndex, loadVerifiedThreadIndex, verifiedImages } from "../../plugin/src/adapters/codex/thread-index.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { AppServer } from "../src/appserver.ts";
import { archiveThreads, png, runTurn, text } from "../src/testkit.ts";
import { audit } from "./issue33-wire-audit.ts";
import { blank, boundary, details, groupEnd, formats, geometry, matrix } from "./issue33-matrix.ts";
import { edgeFixture, scoreVision, visionFixture } from "./issue33-vision-fixture.ts";
import { series } from "./issue33-series.ts";
import { longTask, mixedTask } from "./issue33-long.ts";
import { pack } from "./issue33-pack.ts";
import { meter } from "./issue33-ws-tap.ts";

type Json = Record<string, any>;
const [flag, arm, ...args] = process.argv.slice(2);
const sequences = { "--end": groupEnd, "--boundary": boundary, "--details": details, "--blank": blank, "--matrix": matrix, "--geometry": geometry, "--formats": formats };
const scenario = (Object.keys(sequences) as Array<keyof typeof sequences>).find(a => args.includes(a));
const production=args.includes("--production");
const long=args.includes("--long");
const mixed=args.includes("--mixed");
const packed = args.includes("--pack");
const resumeBatch = args.includes("--batch-resume");
const replication = args.includes("--replicate");
const multi = args.includes("--series") || packed || long || mixed;
const late = args.includes("--late");
const split = args.includes("--split");
const probe = args.includes("--prefix");
const groups = args.includes("--groups") || resumeBatch;
const separate = groups || args.includes("--separate");
const variants = ["--row", "--texture", "--chart", "--reverse", "--edges"];
const variant = args.find(a => variants.includes(a));
if (flag === "--cards") {
  const left = Number(arm);
  assert(Number.isInteger(left) && left >= 0 && left < 256);
  let used = false, stage = 0;
  const batch = mixed ? mixedTask(left) : long ? longTask(left) : packed ? pack(left) : multi ? series(left,late) : null;
  const sequence = scenario ? sequences[scenario]() : batch?.steps;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const { method, params, id } = JSON.parse(line);
    if (id == null) continue;
    let result: Json;
    if (method === "initialize") {
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: "card_fixture", version: "1.0.0" } };
    } else if (method === "tools/list") {
      result = { tools: [{ name: "imagegen_fixture",
        description: split ? "Return one of two cards. Call twice in separate steps and display each." : sequence ? "Call repeatedly. Display all image parts and the status text after each call. Stop when DONE." : "Return the two synthetic cards. Call once and display both image parts.",
        inputSchema: { type: "object", properties: {} } }] };
    } else if (method === "tools/call" && params?.name === "imagegen_fixture" && !used) {
      if (sequence) {
        const parts = sequence[stage++][1].map(p => ({ type: "image", mimeType: "image/png", data: p.imageUrl.split(",")[1] }));
        used = stage === sequence.length;
        result = { content: [{ type: "text", text: used ? "DONE" + (batch ? " " + batch.question : "") : long ? "NEXT render pass "+stage+" of "+sequence.length : "NEXT" }, ...parts] };
      } else {
        const content = [card(false, Number(args[0] ?? (left ^ 255))), card(true, left)];
        result = { content: split ? [content[stage++]] : variant === "--reverse" ? content.reverse() : content };
        used = !split || stage===2;
      }
    } else {
      result = { content: [{ type: "text", text: "No other cards available." }], isError: true };
    }
    // A pipe on macOS or Linux may still have PNG bytes queued when stdin closes.
    // Finish each response before the fixture can exit on EOF.
    await new Promise<void>((done, fail) => {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n",
        error => error ? fail(error) : done());
    });
  }
  process.exit(0);
}
assert(flag === "--live" && ["native", "auto", "managed"].includes(arm) && args.every(x => ["--production", "--long", "--mixed", "--recall", "--restart", "--meter", "--visual", "--drop", "--rebase", "--http", "--audit", "--guard", "--series", "--pack", "--batch-resume", "--replicate", "--late", "--repeat", "--split", "--prefix", "--separate", "--groups", "--count", ...Object.keys(sequences), "--canvas", ...variants].includes(x)));
assert(args.filter(a => variants.includes(a)).length <= 1);
assert(!variant || (args.includes("--visual") && !args.includes("--recall")));
assert(!args.includes("--audit") || !args.includes("--meter"));
const canvas = args.includes("--canvas");
assert(!args.includes("--guard") || (args.includes("--rebase") && !canvas));
assert(!split || (probe && !multi && !scenario && !variant && !args.includes("--count")));
assert(!args.includes("--repeat") || (probe && multi && !late));
assert(!late || (probe && multi));
assert(!production || (probe && !separate && !canvas && !scenario && !args.includes("--rebase")));
assert(!mixed || !long);
assert(!(long || mixed) || (production && !packed && !args.includes("--series") && !late && !replication));
assert(!groups || !args.includes("--separate"));
assert(!resumeBatch || (args.includes("--drop") && args.includes("--restart") && args.includes("--recall") &&
  !multi && !split && !variant && !args.includes("--count") && !args.includes("--rebase")));
assert(!replication || (packed && !args.includes("--separate")));
assert(!packed || (probe && !late && !args.includes("--repeat") && !args.includes("--series") &&
  !args.includes("--rebase") && (arm==="auto" || separate || production)));
assert(!separate || (probe && arm==="managed" && !scenario && (multi || args.includes("--visual") || args.includes("--recall"))));
assert(!args.includes("--count") || (probe && args.includes("--visual") && !multi && !scenario));
assert(!probe || (arm !== "native" && args.includes("--audit") && !canvas && !args.includes("--guard")));
assert(!multi || (arm !== "native" && args.includes("--audit") && args.every(a => ["--production","--long","--mixed","--audit","--series","--pack","--replicate","--late","--repeat","--rebase","--canvas","--prefix","--separate","--groups"].includes(a))));
assert(!canvas || (args.includes("--rebase") && (multi || args.includes("--visual") || args.includes("--recall")) && (!variant || variant === "--chart" || variant === "--edges")));
const schedule = scenario ? sequences[scenario]() : null;
assert(!schedule || (probe && ["--details","--boundary","--blank","--end"].includes(scenario!) && args.every(a=>["--prefix","--audit","--rebase",scenario].includes(a))) || (arm === "native" && args.includes("--audit") && args.every(a => ["--audit", "--http", scenario].includes(a))));
assert(!args.includes("--http") || arm === "native");
assert(!args.includes("--rebase") || arm === "managed");
assert(!args.includes("--drop") || args.includes("--meter") || probe);
const model = "gpt-6.2-sol";
assert(!process.env.CAM_TEST_EFFORT || process.env.CAM_TEST_EFFORT === "low");
const cli = findCodexCli();
assert(cli);
const plugin = resolve(import.meta.dirname, "../../plugin/src");
const rerun=production && mixed && process.env.CAM_MIXED_REPEAT==="1";
const group = rerun ? "switch-repeat" : production ? "production" : resumeBatch ? "batch-resume" : replication ? "pack-repeat" : packed ? "pack" : probe ? "prefix" : multi ? "series" : args.includes("--guard") ? "guard" : canvas && args.includes("--drop") ? "resume"
  : variant === "--edges" ? "edges" : "live";
const root = resolve(import.meta.dirname, "../../local/issue33-" + group);
mkdirSync(root, { recursive: true });
const dir = mkdtempSync(join(root, arm + "-"));
const data = join(dir, "data"), work = join(dir, "work");
mkdirSync(work);
mkdirSync(join(data, "selection"), { recursive: true });
if (arm === "native") writeFileSync(join(data, "selection/auto-default.json"), JSON.stringify({ since: "2999-01-01T00:00:00Z" }));
const port = randomInt(20000, 38000);
const left = process.env.CAM_CARD_SEED ? Number(process.env.CAM_CARD_SEED) : randomInt(256);
const right = process.env.CAM_CARD_RIGHT ? Number(process.env.CAM_CARD_RIGHT) : randomInt(256);
if (variant === "--edges") assert(process.env.CAM_CARD_SEED && process.env.CAM_CARD_RIGHT && left !== right);
assert([left,right].every(n => Number.isInteger(n) && n >= 0 && n < 256));
const tap = args.includes("--audit") ? await audit(port) : args.includes("--meter") ? await meter(port) : null;
const camEnv = { CODEX_HOME: codexHome(), CAM_DATA_DIR: data, CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", CAM_LANG: "en" };
const overrides = [
  'openai_base_url="http://localhost:' + (tap?.port ?? port) + '/backend-api/codex"', "features.respect_system_proxy=true",
  "notify=[]", 'web_search="disabled"', 'model_reasoning_effort="low"', "features.shell_tool=false",
  "features.multi_agent=false", "features.image_generation=false",
  "mcp_servers.cards.command=" + JSON.stringify(process.execPath),
  "mcp_servers.cards.args=" + JSON.stringify([import.meta.filename,"--cards",String(left),String(right), ...(mixed ? ["--mixed"] : long ? ["--long"] : packed ? ["--pack"] : multi ? (late ? ["--series","--late"] : ["--series"]) : scenario ? [scenario] : split ? ["--split"] : variant ? [variant] : [])]),
  'mcp_servers.cards.default_tools_approval_mode="approve"',
  ...["node_repl", "blender", "codegraph", "drawio"].map(key => "mcp_servers." + key + ".enabled=false"),
  ...["computer-use@openai-bundled", "unified-computer-use@openai-bundled", "chrome@openai-bundled",
    "browser@openai-bundled", "libtv@libtv", "codex-app-tools@openai-bundled", "codex-attachment-manager@codex-attachment-manager"]
    .map(key => "plugins." + key + ".enabled=false"),
  ...(arm === "native" ? [] : [
    "mcp_servers.codex_attachment_manager.command=" + JSON.stringify(process.execPath),
    "mcp_servers.codex_attachment_manager.args=" + JSON.stringify([join(plugin, "plugin-server.ts")]),
    "mcp_servers.codex_attachment_manager.env={ " + Object.entries(camEnv).map(([k, v]) => k + "=" + JSON.stringify(v)).join(", ") + " }",
    'mcp_servers.codex_attachment_manager.default_tools_approval_mode="approve"',
  ]),
];
// Only pixels encode the small, randomized bottom row. Check replies for written clues.
function card(left: boolean, bits: number) {
  if (variant === "--edges") {
    const layout = flag === "--cards" ? Number(arm) : Number(process.env.CAM_CARD_SEED);
    return { type: "image", mimeType: "image/png", data: edgeFixture(bits, layout).png.toString("base64") };
  }
  if (variant === "--chart") {
    return { type: "image", mimeType: "image/png", data: visionFixture(bits).png.toString("base64") };
  }
  let seed = left && variant === "--texture" ? 339118 : 967;
  const bytes = png(640, left && variant === "--row" ? 641 : 640, (x, y) => {
    if (y === 640) return [255, 255, 255];
    if (x > 130 && x < 510 && y > 140 && y < 500 && !(y > 280 && y < 360 && (left ? x < 210 : x > 430))) return [10, 75, 180];
    if (y >= 554 && y < 586 && x >= 60 && x < 60 + 70 * 8 && (x - 60) % 70 < 32)
      return (bits >> Math.floor((x - 60) / 70)) & 1 ? [225, 48, 30] : [20, 155, 30];
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return [215 + (seed & 31), 215 + ((seed >>> 5) & 31), 215 + ((seed >>> 10) & 31)];
  });
  return { type: "image", mimeType: "image/png", data: bytes.toString("base64") };
}
const spec = (name: string, description: string) => ({ type: "function", name, description,
  inputSchema: { type: "object", properties: {}, additionalProperties: false } });
const dynamicTools = [
  spec("read_stage", "Advance one local test step. Call exactly once per model action until DONE.")];
const expected = Array.from({ length: 8 }, (_, i) => (left >> i) & 1 ? "R" : "G").join("");
const rightExpected = Array.from({ length: 8 }, (_, i) => (right >> i) & 1 ? "R" : "G").join("");
const result: Json = { model, arm, args, ...(mixed ? {mixedSeed:left} : long ? {longSeed:left} : {}), steps: [], actions: [], expected, rightExpected, frames: tap?.rows };
const chart = variant === "--chart" ? visionFixture(left) : variant === "--edges" ? edgeFixture(left, left) : null;
const question = args.includes("--count") ? "How many images were displayed by the first tool? Count every image, even an empty one. Answer with a single digit." : chart ? "Answer about the SECOND of the two images displayed. " + chart.question : "On the card with a notch on the LEFT side of the blue rectangle, what are the exact colors of the small squares along the bottom in order from left to right? Verify visually. Answer only with the sequence using R for red and G for green.";
// Score the colors, not whether the model spaces the eight letters apart.
const answer = (reply: string) => reply.trim().split(/\r?\n/).at(-1)?.replace(/\s/g, "");
const save = () => writeFileSync(join(dir, "summary.json"), JSON.stringify(result, null, 2));
const lines = (file: string) => !existsSync(file) ? [] : readFileSync(file, "utf8").split("\n").flatMap(l => {
  try { return [JSON.parse(l)]; } catch { return []; }
});
const logs = () => !existsSync(join(data, "proxy")) ? [] : readdirSync(join(data, "proxy")).filter(n => n.endsWith(".jsonl")).flatMap(n => lines(join(data, "proxy", n)));
let stages = 0;
const start = () => new AppServer(cli, overrides.flatMap(x => ["-c", x]), { ...camEnv, NO_PROXY: undefined, no_proxy: undefined,
  CODEX_THREAD_ID: undefined, CODEX_SESSION_ID: undefined, CODEX_APP_TOOLS_PIPE_PATH: undefined }, join(dir, "app.log"), (method, p) => {
  if (method !== "item/tool/call") return;
  result.actions.push(p.tool);
  if (p.tool === "read_stage" && stages === 1 && args.includes("--drop") && tap && "disconnect" in tap) tap.disconnect();
  if (p.tool === "read_stage") return { success: true, contentItems: [{ type: "inputText", text: ++stages >= 4 ? "DONE" + (args.includes("--visual") ? " " + question : "") : "continue, step " + stages }] };
  return { success: false, errorMessage: "Unavailable" };
});
const batch = mixed ? mixedTask(left) : long ? longTask(left) : packed ? pack(left) : multi ? series(left,late) : null;
const preview = separate ? {
  CAM_SEPARATE: JSON.stringify((batch ? batch.versions.map(v=>v.png.toString("base64")) : [card(false,right).data,card(true,left).data])
    .map(data=>createHash("sha256").update("data:image/png;base64,"+data).digest("hex"))),
} : canvas ? {
  CAM_SERIES_SEED: batch ? String(left) : "",
  CAM_EDGE_TEST: variant === "--edges" ? "1" : "0",
  CAM_CARD_DIGESTS: JSON.stringify([card(false, right), card(true, left)].map(part =>
    createHash("sha256").update(Buffer.from(part.data, "base64")).digest("hex"))),
} : {};
const entry = probe ? join(import.meta.dirname, "issue33-prefix-trial.ts") : canvas ? join(import.meta.dirname, "issue33-canvas-trial.ts") : arm==="managed" ? join(import.meta.dirname, "issue33-trial.ts") : join(plugin, "proxy.ts");
const engine = spawn(process.execPath, [entry, "--port", String(port), "--stay",
  ...(canvas || separate || args.includes("--guard") ? ["--test-ws-guard"] : []),
  ...(arm === "managed" && !production ? ["--test-native-ws", ...(args.includes("--rebase") ? ["--test-ws-rebase"] : [])] : arm === "auto" || args.includes("--http") ? ["--force-http"] : [])], {
  env:{ ...process.env, ...camEnv, ...preview, CAM_PREFIX_CASE:production ? "production" : packed || resumeBatch ? (groups ? "whole" : "pixel") : groups ? "groups" : scenario?.slice(2) ?? "" }, stdio: "ignore", windowsHide: true,
});
let app: AppServer | undefined;
const created: string[] = [];
console.log("Trial", dir.split(/[\\/]/).at(-1));
try {
  for (let n = 0; n < 60 && !(await engineHealth(port, 500, undefined, data)); n++) await sleep(150);
  assert.equal((await engineHealth(port, 1000, undefined, data))?.pid, engine.pid, "test engine unavailable");
  app = start();
  await app.initialize({ experimentalApi: true });
  const thread = await app.request("thread/start", { model, cwd: work, approvalPolicy: "never", sandbox: "read-only", ephemeral: false, dynamicTools,
    baseInstructions: "Synthetic benchmark. Use local tools as needed and follow the requested answer format. No shell, web, file operations or external services."});
  const id = thread.thread.id;
  created.push(id);
  assert.equal(thread.model, model);
  await app.request("thread/name/set", { threadId: id, name: "[CAM test] #33 baseline " + arm });
  const step = async (name: string, prompt?: string) => {
    const server = app!;
    const before = server.notifications.length;
    const at = Date.now();
    let done: Json;
    if (prompt) done = await runTurn(server, id, [text(prompt)], long || mixed ? 900000 : 150000);
    else {
      await server.request("thread/compact/start", { threadId: id });
      const completed = await server.waitFor(n => n.method === "turn/completed" && n.params.threadId === id && server.notifications.indexOf(n) >= before, 120000);
      done = { status: completed.params.turn.status, turnId: completed.params.turn.id };
    }
    const mine = server.notifications.slice(before).filter(n => n.params.turnId === done.turnId);
    const usage = mine.filter(n => n.method === "thread/tokenUsage/updated").map(n => n.params.tokenUsage.last);
    const stats = { name, status: done.status, ms: Date.now() - at, usage, tools: done.tools, reply: done.reply?.slice(-350),
      error: done.error?.message?.slice(0, 180), attempts: done.errors?.length };
    if (packed) result.packSeed = left;
    if (packed || long || mixed) stats.reply = done.reply;
    if (batch && name === "series") result.chart = scoreVision(done.reply ?? "", batch.answers);
    if (chart && name === "sequence") result.chart = scoreVision(done.reply ?? "", chart.answers);
    result.steps.push(stats);
    await sleep(500);
    const idx = loadThreadIndex(join(codexHome(), "sessions"), id);
    result.images = idx.images.map(i => [i.id, i.kind, i.base64Chars, !!i.compacted]);
    result.copies = [...idx.copies.values()].map(c => c.of);
    result.fetched = lines(join(data, "plugin-server.jsonl")).filter(e => e.event === "fetch" && e.threadId === id).map(e => e.found);
    if (name === "blind") {
      const { items } = idx;
      assert(items, "blind comparison requires the indexed history");
      const refs = findImages(items);
      const target = imageData(items, refs[args.includes("--visual") ? 0 : 1]);
      result.returned = refs.slice(2).map(r => ({
        labelledAs: r.fetchedId, targetBytes: !!target && imageData(items, r) === target,
      }));
    }
    console.log(JSON.stringify({ name, status: done.status, ms: stats.ms, actions: result.actions, images: result.images, copies: result.copies, fetched: result.fetched, usage: usage.length, error: stats.error }));
    save();
    assert.equal(done.status, "completed");
  };
  if (batch || schedule) {
    const steps = batch?.steps ?? schedule!;
    result.labels = steps.map(r => r[0]);
    await step(batch ? "series" : scenario!.slice(2), (long ? "Run the complete local render verification, even if it takes "+steps.length+" calls. " : "") + "Execute exactly this snippet once per tool round trip: const r=await tools.mcp__cards__imagegen_fixture({}); for(const p of r.content) if(p.type==='image') image(p); else text(p.text); Then repeat the same snippet in a new round trip if it said NEXT. " +
      (batch ? "Always display each image. When it says DONE, answer the question it gives you." : "Always display every image but ignore the contents. When it says DONE, reply only OK.") +
      " Do not use loops over calls, parallel calls or other tools.");
    assert.equal(result.steps[0].tools.length, steps.length);
    assert.equal(result.images.length, steps.reduce((n, row) => n + row[1].length, 0), "fixture images missing");
    assert.equal(result.steps[0].usage.length, steps.length + 1);
  } else {
    const display = split ? "Execute this snippet twice, one call per separate tool round trip, displaying one card each time: " : "Execute this once to display both cards: ";
    await step("sequence", display + "const r=await tools.mcp__cards__imagegen_fixture({}); for(const part of r.content) if(part.type==='image') image(part); Then call read_stage exactly once per separate tool round trip, waiting for its result each time, until DONE. No loops or parallel calls for read_stage. Do not describe the cards or their details. " +
      (args.includes("--visual") ? "Answer the question given with DONE." : "Reply only READY."));
    if (args.includes("--count")) result.visual = answer(result.steps[0].reply) === "2";
    else if (chart) {
      result.visual = result.chart.format && result.chart.correct === result.chart.total;
    } else if (args.includes("--visual")) result.visual = answer(result.steps[0].reply) === expected;
    assert.deepEqual(result.images.map((row: any[]) => row[1]), ["generated", "generated"]);
    assert.equal(stages, 4, "fixture did not follow the four-step sequence");
    if (args.includes("--restart")) {
      await app.stop();
      app = start();
      await app.initialize({ experimentalApi: true });
      await app.request("thread/resume", { threadId: id, cwd: work, approvalPolicy: "never", sandbox: "read-only" });
    }
    await step("text", "Reply only OK. No tools.");
    if (args.includes("--recall")) {
      await step("compact1");
      await step("between", "Reply only CONTINUE. No tools.");
      await step("compact2");
      await step("blind", args.includes("--visual") ? question.replace("LEFT","RIGHT") : question);
      result.correct = answer(result.steps.at(-1).reply) === (args.includes("--visual") ? rightExpected : expected);
      if (canvas || probe) {
        // Check the modified card too, even when the blind question only asks about the first.
        const index = loadVerifiedThreadIndex(join(codexHome(), "sessions"), id);
        const originals = verifiedImages(index);
        result.originals = [card(false, right), card(true, left)].map((part, i) => {
          const image = index.images.find(item => item.id === ["IMG-001", "IMG-002"][i]);
          return !!image && originals.data(image) === part.data;
        });
        assert.deepEqual(result.originals, [true, true], "original bytes changed across compaction");
      }
    }
  }
} finally {
  if (app) {
    result.notArchived = (await archiveThreads(app, created)).length;
    await app.stop();
  }
  await sleep(800);
  engine.kill();
  tap?.close();
  if (probe) result.prefix = lines(join(data, "prefix.jsonl"));
  if (canvas) result.canvas = lines(join(data, "canvas.jsonl"));
  result.requests = logs().filter(e => e.transport && /\/responses(\/compact)?$/.test(e.path)).map(e => ({
    transport: e.transport, event: e.event, status: e.status ?? e.upstreamStatus ?? e.declined, path: e.path.split("/").at(-1),
    images: e.images, omitted: e.rewrite?.replaced?.length, auto: e.rewrite?.auto, compacted: e.rewrite?.compacted,
    ms: e.ms, ttfb: e.ttfbMs, encoding: e.contentEncoding, bytes: e.upBytes ?? e.rewrite?.encodedAfter ?? e.requestBytes,
    feature: e.rewrite?.featureAt, reused:e.reused, retries:e.retries, frame: e.frame, reason: e.reason, managed: e.managed, delta: e.delta, wireImages: e.wireImages, canvas: e.canvas,
  }));
  save();
  console.log(JSON.stringify({ notArchived: result.notArchived, correct: result.correct, requests: result.requests }));
  assert.equal(result.notArchived, 0);
  if (result.steps[0]?.status === "completed") {
    const requests: Json[] = result.requests;
    if (resumeBatch) {
      const uploads = requests.filter(r => r.frame === "input").slice(0,6);
      assert.deepEqual(uploads.map(r=>r.delta),[false,true,true,false,true,true]);
      assert.deepEqual(uploads.map(r=>r.wireImages),[0,2,0,2,0,0]);
      assert.deepEqual(result.prefix[1].images,result.prefix[3].images);
      assert.equal(result.prefix[1].images.length,2);
      assert(result.prefix.slice(0,6).every((v:Json)=>!v.markers));
      assert(!requests.some(r=>r.reason==="same-size tool images require HTTP"));
      const target=args.includes("--visual") ? 0 : 1;
      const name="IMG-00"+(target+1);
      assert.deepEqual(result.fetched,[[name]]);
      assert.deepEqual(result.returned,[{labelledAs:name,targetBytes:true}]);
      assert.deepEqual(result.prefix.slice(6).flatMap((v:Json)=>v.images.map((img:Json)=>img.hash)),
        [result.prefix[1].images[target].hash]);
      assert(result.steps.every((s:Json)=>s.status==="completed"));
      assert(result.prefix.every((p:Json)=>!p.markers));
    }
    if (canvas && batch) {
      const uploads = result.requests.filter((r: Json) => r.frame === "input");
      assert.deepEqual(uploads.filter((r: Json) => r.canvas).map((r: Json) => uploads.indexOf(r)),[3,7]);
      assert.equal(uploads.filter((r: Json) => r.delta).length,8);
    } else if (canvas) {
      const uploads = requests.filter(r => r.frame === "input").slice(0,6);
      assert.equal(uploads.filter(r => r.canvas).length, args.includes("--drop") ? 2 : 1);
      assert(uploads.every(r => !r.wireImages || r.canvas && !r.delta && r.wireImages === 2));
      assert(!requests.some(r => r.frame === "fallback" || r.frame === "observe-fallback"));
      if (args.includes("--drop")) {
        assert.deepEqual(uploads.map(r => r.delta),[false,false,true,false,true,true]);
        assert.equal(result.actions.length,4);
      }
    }
    if (args.includes("--guard") && variant === "--edges") {
      assert.equal(requests.filter(r => r.reason === "same-size tool images require HTTP").length,1);
      assert(requests.some(r => r.status === 426));
      assert(!requests.some(r => r.canvas || r.wireImages));
      assert.equal(requests.filter(r => r.status === 200 && r.images === 2 && !r.omitted).length,5);
    }
  }
}
