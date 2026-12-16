// Node 24. Run with --offline <sdk.tgz> for the consumer checks, or --online
// <sdk.tgz> for one additional turn on the signed-in ChatGPT subscription.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { capturePages } from "./acceptance-pages.ts";
import { AppServer } from "./appserver.ts";
import { archiveThreads, runTurn, TEST_EFFORT, TEST_MODEL, text } from "./testkit.ts";

type SDK = typeof import("../../sdk/src/index.ts"); // erased, never loaded at runtime
type Json = Record<string, any>;
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const [mode, pack] = process.argv.slice(2);
assert.ok((mode === "--online" || mode === "--offline") && pack?.endsWith(".tgz"),
  "Usage: node spike/src/eval-sdk-host.ts --offline|--online <sdk.tgz>");
assert.equal(TEST_MODEL, "gpt-6.2-sol");
assert.equal(TEST_EFFORT, "low");
const root = resolve(import.meta.dirname, "../../local/sdk-host");
mkdirSync(root, { recursive: true });
const run = mkdtempSync(join(root, "run-"));
const work = join(run, "empty");
mkdirSync(work);
console.log(JSON.stringify({ run: basename(run), mode, sha256: hash(readFileSync(pack)) }));

// Resolve the public package entry as an ordinary ESM consumer. No workspace
// links, source imports, registry access or install scripts.
async function install(): Promise<SDK> {
  const cwd = join(run, "consumer");
  mkdirSync(cwd);
  copyFileSync(pack, join(cwd, "sdk.tgz"));
  writeFileSync(join(cwd, "package.json"), '{"type":"module","private":true}');
  const win = process.platform === "win32";
  const npm = process.env.npm_execpath ?? join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  execFileSync(win ? process.execPath : "npm", [
    ...(win ? [npm] : []), "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
    "--cache", join(run, "npm-cache"), "./sdk.tgz",
  ], { cwd, windowsHide: true });
  const entry = join(cwd, "host.mjs");
  writeFileSync(entry, 'export * from "@context-attachment-manager/sdk";\n' +
    'export const resolved = import.meta.resolve("@context-attachment-manager/sdk");\n');
  const sdk = await import(pathToFileURL(entry).href);
  const installed = join(cwd, "node_modules/@context-attachment-manager/sdk");
  assert.ok(sdk.resolved.startsWith(pathToFileURL(installed).href + "/") && sdk.resolved.endsWith(".js"));
  return sdk;
}

const sdk = await install();
const seed = 73021;
const pages = await capturePages(join(run, "screens"), 12, seed);
const target = 7; // zero based, the second of two near-identical orders
assert.equal(pages.length, 12);
assert.equal(new Set(pages.map(p => p.pin)).size, pages.length);
const twins = pages.slice(6, 8).map(({ order, status, city, sku }) => [order.slice(0, -1), status, city, sku]);
assert.deepEqual(twins[0], twins[1]);
assert.notEqual(pages[6].order, pages[7].order);

// The simulated shop exposes a screenshot and order metadata. The PIN
// column stays with the scorer and never enters the host's descriptions.
const orders = pages.map(({ order, status, path }) => ({
  description: `Order ${order}, Dec 14, 2026, ${status}`, png: readFileSync(path),
}));
const digests = orders.map(o => hash(o.png));
assert.equal(new Set(digests).size, orders.length);
const cam = sdk.createCAM();
const scope = { tenant: "north", project: "fieldline", session: "dispatch" };
const format = "openai-responses";
const intake = cam.session(scope);
const initial = intake.prepare(format, {
  tools: [intake.tool(format)],
  input: [{ type: "message", role: "user", content: [
    { type: "input_text", text: "Here are the order details for dispatch." },
    ...orders.map(o => ({ type: "input_image", image_url: "data:image/png;base64," + o.png.toString("base64") })),
  ] }],
});
assert.deepEqual(initial.stats, { omitted: 0, copies: 0 });
const ids = initial.images.map(i => i.id);
assert.equal(ids.length, orders.length);
assert.equal(new Set(ids).size, ids.length);
ids.forEach((id, i) => intake.describe(id, orders[i].description));

// A new agent takes over the same trusted task. Only the host can select
// its scope, even when the model supplies valid IDs from another session.
const audit = cam.session({ ...scope });
const other = cam.session({ ...scope, tenant: "south" });
assert.equal(other.handoff(), "");
assert.throws(() => other.fetch(ids), /unavailable/);
const brief = audit.handoff();
const question = `What's the dispatch PIN for order ${pages[target].order}? Reply with just the four digits.`;
const { name, description, parameters } = audit.tool(format);
assert.equal(name, "cam_view_image");
const tool = { type: "function", name, description, inputSchema: parameters, deferLoading: false };
const prompt = brief + "\n\n" + question;
assert.deepEqual(JSON.parse(brief.slice(brief.indexOf("\n") + 1)),
  { images: ids.map((id, i) => ({ id, description: orders[i].description })) });
function checkText(value: string) {
  assert.ok(!value.includes("data:image"));
  for (const { pin } of pages) assert.ok(!value.includes(pin), "PIN visible in tool or prompt text");
}
checkText(prompt + JSON.stringify(tool));

// Bridge the SDK's native Responses output to AppServer's dynamic tool
// format. Verify the entire batch, including order and labels, before return.
function invoke(p: Json) {
  const item = { type: "function_call", name: p.tool, call_id: p.callId, arguments: JSON.stringify(p.arguments) };
  const call = sdk.parseCall(format, item);
  assert.ok(call);
  assert.throws(() => other.result(format, item), /unavailable/);
  const [reply] = audit.result(format, item);
  assert.equal(reply.call_id, p.callId);
  assert.equal(reply.output.length, 2 * call.ids.length);
  const batch = call.ids.map((id, i) => {
    const index = ids.indexOf(id);
    assert.ok(index >= 0);
    const label = reply.output[2 * i], image = reply.output[2 * i + 1];
    assert.equal(label.type, "input_text");
    assert.ok(label.text.includes(id));
    checkText(label.text);
    assert.equal(image.type, "input_image");
    const prefix = "data:image/png;base64,";
    assert.ok(image.image_url.startsWith(prefix));
    const sha256 = hash(Buffer.from(image.image_url.slice(prefix.length), "base64"));
    assert.equal(sha256, digests[index]);
    return { page: index + 1, sha256 };
  });
  const contentItems = reply.output.map((part: Json) => part.type === "input_text"
    ? { type: "inputText", text: part.text } : { type: "inputImage", imageUrl: part.image_url });
  return { batch, contentItems };
}
const preflight = invoke({ tool: name, callId: "preflight", arguments: { ids } });
const summary = { seed, verified: preflight.batch.length, tenantDenied: true, handoffBytes: Buffer.byteLength(brief),
  order: pages[target].order, target: target + 1, expected: pages[target].pin };
console.log(JSON.stringify({ preflight: summary }));

async function online() {
  // Override the installed proxy URL and disable configured extensions for
  // this child only. Use the normal Codex login without copying credentials.
  const config = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml");
  const settings = existsSync(config) ? readFileSync(config, "utf8") : "";
  const disabled = new Set(["plugins.codex-attachment-manager@codex-attachment-manager"]);
  for (const [, kind, key] of settings.matchAll(/^\s*\[(plugins|mcp_servers)\.["']?([\w@-]+)["']?\]/gm))
    disabled.add(kind + "." + key);
  const options = [
    'model_provider="openai"', 'openai_base_url="https://chatgpt.com/backend-api/codex"',
    'features.respect_system_proxy=true', 'notify=[]', 'project_doc_max_bytes=0', 'web_search="disabled"',
    ...["apps", "plugins", "shell_tool", "multi_agent", "image_generation", "code_mode", "code_mode_only",
      "hooks", "memories"].map(key => "features." + key + "=false"),
    ...Array.from(disabled, key => key + ".enabled=false"),
  ];
  const sessions: string[] = [];
  const calls: ReturnType<typeof invoke>["batch"][] = [];
  let failure: unknown;
  const app = new AppServer(process.env.CAM_CLI_PATH || (process.platform === "win32" ? "codex.exe" : "codex"),
    options.flatMap(value => ["-c", value]), {
      CAM_DATA_DIR: join(run, "data"), CAM_NO_ENGINE: "1", CAM_AUTO_UPDATE: "0", OPENAI_API_KEY: undefined,
      OPENAI_BASE_URL: undefined, CODEX_THREAD_ID: undefined, CODEX_SESSION_ID: undefined,
      CODEX_APP_TOOLS_PIPE_PATH: undefined, NO_PROXY: undefined, no_proxy: undefined,
    }, join(run, "client.log"), (method, p) => {
      if (method !== "item/tool/call") return;
      try {
        assert.ok(sessions[0] && p.threadId === sessions[0]);
        const { batch, contentItems } = invoke(p);
        calls.push(batch);
        return { success: true, contentItems };
      } catch (err) {
        // Never throw out of AppServer's event handler and skip archiving.
        failure = err;
        return { success: false, contentItems: [{ type: "inputText", text: "Unavailable" }] };
      }
    });
  try {
    await app.initialize({ experimentalApi: true });
    assert.equal((await app.request("account/read", { refreshToken: false })).account?.type, "chatgpt");
    // In Code Mode this dynamic tool's mixed inputText/inputImage items
    // arrive as a single string. Teach the host to forward every data URL.
    const start = await app.request("thread/start", {
      model: TEST_MODEL, cwd: work, approvalPolicy: "never", sandbox: "read-only", ephemeral: false,
      dynamicTools: [tool], baseInstructions: "Use only the supplied order records and image tool. Do not guess. " +
        "In Code Mode the image tool returns a single string r containing labels and inline image URLs. " +
        "Display the images with for (const url of r.match(/data:image\\/png;base64,[A-Za-z0-9+/=]+/g) ?? []) image(url). Never print Base64.",
    });
    const id = start.thread.id;
    sessions.push(id);
    assert.equal(start.model, TEST_MODEL);
    assert.equal(start.modelProvider, "openai");
    await app.request("thread/name/set", { threadId: id, name: "[CAM test] SDK dispatch handoff" });
    const turn = await runTurn(app, id, [text(prompt)], 240_000);
    const usage = app.notifications.filter(n => n.method === "thread/tokenUsage/updated" && n.params.turnId === turn.turnId)
      .map(n => n.params.tokenUsage.last);
    const result = { ...summary, model: start.model, effort: TEST_EFFORT, calls, reply: turn.reply.trim(),
      status: turn.status, durationMs: turn.ms, tools: turn.tools, retries: turn.errors.length, usage };
    writeFileSync(join(run, "thread"), id);
    writeFileSync(join(run, "result.json"), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    if (failure) throw failure;
    assert.equal(turn.status, "completed", turn.error?.message);
    assert.deepEqual(calls, [[preflight.batch[target]]]);
    assert.equal(result.reply, summary.expected);
  } finally {
    const failed = await archiveThreads(app, sessions);
    await app.stop();
    console.log(JSON.stringify({ archived: sessions.length - failed.length }));
    assert.deepEqual(failed, []);
  }
}

try {
  if (mode === "--online") await online();
} finally {
  cam.clear();
}
