// Synthetic WS reconnects and the local Codex MCP handler. No model or network.
import assert from "node:assert/strict";
import { appendFileSync, globSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadVerifiedThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import { readSelection, writeSelection } from "../../plugin/src/core/selection.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { capacityFixture, capacityPng } from "./codex-capacity-fixture.ts";
import { wsPair } from "./codex-wire-fixture.ts";
import { line, turn } from "./testfixtures.ts";

type Item = Record<string, any>;
const images = (items: Item[]): [string, string][] => items.flatMap(item =>
  (item.output ?? []).filter((p: Item) => p.type === "input_image").map((p: Item) => [item.call_id, p.image_url]));

test("fetching one emergency omission by ID keeps only its turn-local copy on WS reconnect", async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-replay-recall-"));
  for (const [key, value] of Object.entries({ CAM_LANG: "en", CAM_DATA_DIR: tmp.path, CODEX_HOME: join(tmp.path, "codex") })) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  const { ctx, input, append } = capacityFixture(tmp.path);
  const { threadId, turnId, sessionsDir, dir } = ctx;
  const file = join(sessionsDir, globSync("**/*.jsonl", { cwd: sessionsDir })[0]);
  const selection = structuredClone(readSelection(threadId, dir));
  // Fits six PNGs, so the five most recent captures and one copy can coexist.
  const fullLimit = 110 * 1024;
  const pair = wsPair({ ...ctx, fullLimit }, () => true);
  let sent: Item[] = [];
  for (let i = 1; i <= 9; i++) {
    append();
    if (i > 1) pair.complete(input.at(-2));
    sent = await pair.send(input);
  }
  assert(pair.native.at(-1)!.decoded > fullLimit);
  assert(pair.cam.at(-1)!.decoded <= fullLimit);
  assert(sent.some(item => item.role === "developer" && item.content[0]?.text?.includes("cam_view_image")));
  const placeholder = sent.find(item => item.call_id === "s2" && item.output)!.output;
  assert(placeholder.every((p: Item) => p.type === "input_text"));
  assert.match(placeholder[0].text, /omitted/i);
  const id = placeholder[0].text.match(/IMG-\d+/)?.[0];
  assert.equal(id, "IMG-002");
  const original = images(input)[1][1];
  const request = { type: "custom_tool_call", namespace: "functions", name: "exec", call_id: "recall",
    input: `const r=await tools.cam_view_image({ids:["${id}"]});for(const p of r.content)if(p.type==="image")image(p);` };
  pair.complete(request);
  const record = (item: Item) => {
    input.push(item);
    appendFileSync(file, line("response_item", item));
  };
  record(request);
  const meta = { threadId, callId: request.call_id, "x-codex-turn-metadata": { thread_id: threadId, turn_id: turnId } };
  const fetch = (claims: Item = meta) => callTool("cam_view_image", { ids: [id] }, claims, sessionsDir);
  const denied = (result: Item) => {
    assert.equal(result.isError, true);
    assert(result.content.every((p: Item) => p.type === "text"));
  };
  denied(callTool("cam_view_image", { ids: [id], threadId }, undefined, sessionsDir));
  denied(fetch({ ...meta, thread_id: "01a0d301-0000-7000-8000-00000000ffff" }));
  denied(fetch({ ...meta, callId: "s2" })); // Before this screenshot existed.
  const before = readFileSync(file);
  const response = fetch();
  assert.equal(response.isError, false);
  const fetched = response.content.filter((p: Item) => p.type === "image");
  assert.equal(fetched.length, 1);
  assert.deepEqual(Buffer.from(fetched[0].data, "base64"), capacityPng(2));
  const parts = [{ type: "input_image", image_url: `data:${fetched[0].mimeType};base64,${fetched[0].data}` }];
  assert.deepEqual(parts, [{ type: "input_image", image_url: original }]);
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(readSelection(threadId, dir), selection);
  record({ type: "custom_tool_call_output", call_id: request.call_id, output: parts });
  const verify = (items: Item[]) => {
    assert.deepEqual(items.find(item => item.call_id === "s2" && item.output)!.output, placeholder);
    assert.deepEqual(images(items).filter(([, url]) => url === original).map(([call]) => call), ["recall"]);
    const screens = images(items).filter(([call]) => call.startsWith("s"));
    assert.deepEqual(screens.slice(-5), images(input).filter(([call]) => call.startsWith("s")).slice(-5));
  };
  verify(await pair.send(input));
  append();
  pair.complete(input.at(-2));
  const replay = await pair.send(input);
  verify(replay);
  pair.complete();
  assert(pair.cam.every(row => row.decoded <= fullLimit));
  // A fresh connection with ample space must still respect committed omissions.
  const fresh = wsPair(ctx);
  assert.deepEqual(await fresh.send(input), replay);
  fresh.complete();
  const index = loadVerifiedThreadIndex(sessionsDir, threadId);
  assert.equal(index.images.length, 10);
  assert.deepEqual([...index.copies.values()].map(copy => copy.of), [id]);

  record({ type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] });
  appendFileSync(file, turn("next") + line("turn_context", { turn_id: "next", disabled_plugin_ids: [] }));
  record({ type: "message", role: "user", content: [{ type: "input_text", text: "Summarize." }] });
  const next = wsPair({ ...ctx, turnId: "next" });
  assert.deepEqual(images(await next.send(input)), []);
  next.complete();
  appendFileSync(file, turn("off") + line("turn_context", { turn_id: "off", disabled_plugin_ids: ["codex-attachment-manager@local"] }));
  denied(fetch({ threadId, "x-codex-turn-metadata": { thread_id: threadId, turn_id: "off" } }));
  writeSelection({ ...selection, auto: false }, dir);
  denied(fetch());
});
