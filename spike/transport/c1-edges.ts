// Offline only. One real Code Mode turn uses the cached marketplace tools
// across state changes. Only the synthetic take.wav exists in the project.
import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { decodeBody } from "../../plugin/src/core/engine/transport.ts";
import { archiveThreads, runTurn, text } from "../src/testkit.ts";
import { sample } from "./astra-clips.ts";
import { prepared, resolveSlots } from "./c1-receipts.ts";
import { checkPlugin, dummy, model, prepare } from "./c1-client.ts";
import { mock } from "./c1-host.ts";
import { projectAudio } from "./c1-project.ts";
import { loopbackRequest } from "./v20-replay-host.ts";
import { restartFixture } from "./c1-restart.ts";

type Json = Record<string, any>;
const get = 'tools.mcp__codex_attachment_manager__cam_listen({file:"take.wav"})';
const listen = "text((await " + get + ").content[0].text)";
const codes = [
  'text(ALL_TOOLS.some(t=>t.name.endsWith("__cam_listen")))',
  listen, // cached tool, relay inactive
  listen, // cached tool, engine epoch changed
  "for(const r of await Promise.all([" + get + "," + get + "]))text(r.content[0].text)",
  "const r=await " + get + ";await yield_control();text(r.content[0].text)",
  "", // fill in the host-issued cell id
  listen, // recovery
];

let thread = "", turn = "", plugin = "", rollout = "", n = 0, failure: unknown;
let lists = 0, launchers = 0;
const expanded: number[] = [];
const peer = createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
  if (!plugin || failure || !loopbackRequest(req) || req.method !== "POST") return void res.writeHead(404).end();
  try {
    assert(!req.headers.authorization || req.headers.authorization === "Bearer " + dummy);
    const meta = JSON.parse(String(req.headers["x-codex-turn-metadata"]));
    turn ||= meta.turn_id;
    assert(turn && meta.turn_id === turn && meta.thread_id === thread);
    const chunks: Buffer[] = [];
    for await (const b of req) chunks.push(b);
    const q = JSON.parse(decodeBody(Buffer.concat(chunks), req.headers["content-encoding"])!.toString());
    n++;
    assert(q.model === model && q.stream && !q.previous_response_id && n <= codes.length + 1);
    const input: Json[] = q.input;
    const results = input.filter(i => ["custom_tool_call_output", "function_call_output"].includes(i.type));
    assert.equal(results.length, n - 1);
    const last = JSON.stringify(results.at(-1)?.output ?? "");
    const receipts = prepared(c.dir);
    for (const r of receipts) {
      assert(r.thread === thread && r.turn === turn && r.epoch === c.epoch && r.file === "take.wav");
      assert(input.some(i => i.id === r.itemId && i.call_id === r.callId && i.name === "exec"));
    }
    const slots = resolveSlots({dir:c.dir,epoch:c.epoch,thread,turn,route:url},input,input);
    for(const slot of slots)assert(slot.wav.equals(take));
    const out = projectAudio(input, slots);
    expanded.push(out.count);
    assert.equal(out.count, Number(n === 8));
    if (!out.count) assert.equal(out.input, input);
    if (n === 2) {
      assert(last.includes("true"), "tool not visible");
      // The app can launch more than one MCP process while initializing.
      // Measure cache reuse only from the completed discovery onwards.
      lists = count("list");
      launchers = count("launcher");
      assert(lists > 0 && launchers > 0);
    }
    if (n === 3 || n === 4) {
      assert(last.includes("No audio delivered"));
      assert.equal(receipts.length, 0);
    }
    if (n === 5) {
      assert.equal(receipts.length, 2);
      assert(receipts.every(r => r.callId === "call_4" && last.includes(r.marker)));
    }
    if (n === 6) {
      const cell = /Script running with cell ID ([a-zA-Z0-9_-]+)/.exec(last);
      assert(cell && receipts.length === 3 && !last.includes("CAM-READY-"), "missing exec yield");
      codes[5] = JSON.stringify({ cell_id: cell[1], yield_time_ms: 10000 });
    }
    if (n === 7) {
      assert.equal(results.at(-1)?.call_id, "call_6");
      assert.equal(results.at(-1)?.type, "function_call_output");
      assert(receipts.some(r => r.callId === "call_5" && last.includes(r.marker)), "wait lost the exec receipt");
    }
    if (n === 8) {
      assert.equal(receipts.length, 4);
      const r = slots[0];
      assert(r.callId === "call_7" && last.includes(r.marker));
      const projected = out.input.find(i => i.call_id === r.callId && i.type === "custom_tool_call_output");
      assert(projected?.output.at(-1).audio_url === "data:audio/wav;base64," + take.toString("base64"));
    }
    if(n===2)await engine.stop();
    if(n===3){
      refreshed=await engine.start();
      assert(refreshed.startedAt!==initial.startedAt);
    }
    state(n !== 2, c.epoch, n>3?refreshed:initial);
    mock(res, n, codes, n === 6 ? "wait" : "exec");
  } catch (e) {
    failure = e;
    console.error("request", n);
    res.writeHead(400).end();
  }
});
peer.on("upgrade", (_, socket) => {
  socket.on("error", () => {});
  socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
});
peer.listen(0, "127.0.0.1").unref();
await once(peer, "listening");
const address = peer.address();
assert(address && typeof address === "object");
const url = "http://127.0.0.1:" + address.port + "/backend-api/codex";
const c = prepare("grant", url, false);
using bin = c.bin;
assert.equal(c.home, join(c.dir, "home"));
const take = Buffer.from(sample().data, "base64");
writeFileSync(join(c.work, "take.wav"), take, { flag: "wx" });
await using engine=await restartFixture(c);
const initial=await engine.start();
let refreshed=initial;
const state = (active: boolean, epoch: string, engine?:Json) => writeFileSync(join(c.dir, "active.json"),
  JSON.stringify({ active, epoch, thread, turn, plugin, rollout, route: url, grant: true, engine }));
const app = c.launch();
const count = (event: string) => c.audit().filter(e => e.event === event).length;
try {
  await app.initialize({ experimentalApi: true });
  const { config } = await app.request("config/read", { includeLayers: false });
  assert(config.openai_base_url === url && config.model_provider === "openai" && config.chatgpt_base_url === new URL(url).origin);
  const start = await app.request("thread/start", { model, modelProvider: "openai", cwd: c.work,
    sandbox: "read-only", approvalPolicy: "never", ephemeral: false });
  thread = start.thread.id;
  rollout = start.thread.path;
  plugin = (await checkPlugin(app, thread, "grant")).plugin;
  const done = await runTurn(app, thread, [text("Check the synthetic recording.")], 45000);
  if (failure) throw failure;
  assert(done.turnId === turn && done.status === "completed" && n === 8 && done.reply === "OK");
  assert.deepEqual(done.errors, []);
  assert.equal(count("list"), lists);
  assert.equal(count("launcher"), launchers);
  const reasons = c.audit().filter(e => e.event === "probe").map(e => e.reason);
  assert.deepEqual(reasons, ["inactive", "stale-engine", "prepared", "prepared", "prepared", "prepared"]);
  console.log(JSON.stringify({ requests: n, lists, launchers, reasons, expanded, recoveryExact: true }));
} finally {
  state(false, c.epoch);
  try {
    if (thread) assert.deepEqual(await archiveThreads(app, [thread]), []);
  } finally {
    await app.stop();
    peer.closeAllConnections();
    peer.close();
  }
}
