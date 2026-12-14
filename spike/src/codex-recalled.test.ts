// #33. All inputs are synthetic. Exercise both labelled and image-only code-mode results.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { applySelection, imageFor, loadPanelState } from "../../plugin/src/adapters/codex/panel.ts";
import { canonicalSelection } from "../../plugin/src/adapters/codex/recalled.ts";
import { buildIndex, imageData } from "../../plugin/src/adapters/codex/thread-index.ts";
import { readSelection, writeSelection } from "../../plugin/src/core/selection.ts";
import { earlierCopies } from "../../plugin/src/core/session.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { assistant, blue, line, red, THREAD, turn, upload } from "./testfixtures.ts";

type Json = Record<string, any>;
const one = "IMG-001", two = "IMG-002", three = "IMG-003", four = "IMG-004";
const initial = line("session_meta", { id: THREAD }) + turn("a") +
  upload("msg", "a", [["one.png", red], ["two.png", blue]]) + turn("b");
const script = (ids: string[]) => 'const r=await tools.mcp__codex_attachment_manager__cam_view_image({ids:' +
  JSON.stringify(ids) + '});for(const p of r.content)if(p.type==="image")image(p);';
const part = (bytes: Buffer) => ({ type: "input_image", image_url: "data:image/png;base64," + bytes.toString("base64") });
const timing = { type: "input_text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" };
const result = (call_id: string, output: Json[]) => ({ type: "custom_tool_call_output", call_id, output });
const call = (call_id: string, input: string) => ({ type: "custom_tool_call", name: "exec", namespace: "functions", call_id, input });
const pair = (input: string, parts: Json[], id = "fetch") => line("response_item", call(id, input)) +
  line("response_item", result(id, [timing, ...parts]));
const fetchTwo = pair(script([two]), [part(blue)]);
const key = "custom_tool_call_output:fetch#0";
const indexOf = (extra: string) => buildIndex(THREAD, (initial + extra).trim().split("\n").map(s => JSON.parse(s)));

test("a verified image-only return keeps its old id as an alias and never shifts later images", () => {
  const extra = fetchTwo + turn("c") + upload("later", "c", [["later.png", red]]);
  const index = indexOf(extra);
  assert.deepEqual(index.images.map(i => i.id), [one, two, four]);
  assert.equal(index.aliases?.get(three), index.images[1]);
  assert.equal(imageData(index.items!, index.images[2]), red.toString("base64"));
  assert.deepEqual(index.copies.get(key), { key, of: two, turn: 2, alias: three });
  assert.equal(earlierCopies(index, 2).size, 0);
  assert.equal(earlierCopies(index, 3).get(key), two);
  const more = indexOf(extra + pair(script([three]), [part(blue)], "again") +
    pair("await tools.cam_view_image({ids:['IMG-003']})", [
      { type: "input_text", text: "[Image IMG-003 fetched original | copied]" }, part(blue),
    ], "label") + upload("last", "c", [["last.png", blue]]));
  assert.deepEqual([...more.copies.values()].map(c => c.of), [two, two, two]);
  assert.deepEqual(more.images.map(i => i.id), [one, two, four, "IMG-006"]);
});

test("complete groups require every previous id, exact bytes and order", () => {
  const both = "let result = await tools.cam_view_image({ 'ids': ['IMG-002', 'IMG-001',], });\n" +
    "for (const part of result.content) { if (part.type === 'image') { image(part); } }";
  const index = indexOf(pair(both, [part(blue), part(red)]));
  assert.deepEqual([...index.copies.values()].map(c => c.of), [two, one]);
  for (const [s, output] of [
    [both, [part(blue)]], [both, [part(red), part(blue)]], [both, [part(blue), part(blue)]],
    [both, [part(blue), { ...part(red), image_url: part(red).image_url.replace("png", "jpeg") }]],
    [both, [part(blue), part(Buffer.concat([red, Buffer.from([1])]))]],
    [script([two, three]), [part(blue), part(red)]], [script([two, two]), [part(blue), part(blue)]],
    [script([one]), [part(red), { type: "input_text", text: "also generated an image" }]],
    [script([one]), [{ type: "input_image", file_id: "asset" }]],
  ] as [string, Json[]][]) {
    const untouched = indexOf(pair(s, output));
    assert.equal(untouched.copies.size, 0);
    assert.equal(untouched.aliases?.size ?? 0, 0);
  }
});

test("mixed scripts, unknown tools, partial matches and ambiguous call ids keep their own images", () => {
  const code = script([one]);
  for (const source of [
    'image(await tools.view_image({path:"one.png"}))', "generatedImage(await tools.image_gen__imagegen({}))",
    'await tools.cam_view_image({ids:["IMG-001"]})', "/* " + code + " */", JSON.stringify(code),
    code + "image(await tools.view_image({}))", code.replace("image(p)", "image(q)"),
    code.replace("codex_attachment_manager", "other"), code.replace('["IMG-001"]', "ids"),
    code.replace("r.content", "r.content.reverse()"), code.replace("p.type", "other.type"),
    code.replace("r.content", "other.content"), code.replace("ids:", "threadId:'different',ids:"),
  ]) {
    const index = indexOf(pair(source, [part(red)]));
    assert.equal(index.copies.size, 0, source);
    assert.equal(index.images.at(-1)?.id, three);
  }
  assert.equal(indexOf(line("response_item", call("fetch", code)) + pair(code, [part(red)])).copies.size, 0);
  assert.equal(indexOf(line("response_item", call("other", code)) +
    line("response_item", result("fetch", [part(red)]))).copies.size, 0);
  assert.equal(indexOf(line("response_item", call("fetch", script([three]))) +
    upload("later", "b", [["later.png", red]]) + line("response_item", result("fetch", [part(red)]))).copies.size, 0);
  assert.equal(indexOf(line("response_item", call("fetch", code)) +
    line("response_item", { ...result("fetch", [part(red)]), status: "failed" })).copies.size, 0);
  const parallel = [call("a", code), call("b", script([three])), result("a", [part(red)]), result("b", [part(red)])];
  assert.equal(indexOf(parallel.map(i => line("response_item", i)).join("")).copies.size, 1,
    "a parallel call cannot reference an alias created only after it started");
});

test("copies distinguish a retained result, a removed result and a new result after compaction", () => {
  const compact = (keep: Json[]) => line("compacted", { replacement_history: [...keep, { type: "compaction", id: "C1" }] });
  assert.equal(indexOf(fetchTwo + compact([])).copies.get(key)?.compacted, true);
  assert.equal(indexOf(fetchTwo + compact([result("fetch", [timing, part(blue)])])).copies.get(key)?.compacted, false);
  assert.equal(indexOf(compact([]) + fetchTwo).copies.get(key)?.compacted, undefined);
});

test("old pins on an unlabelled copy resolve by occurrence and id, without changing saved manual choices", () => {
  const index = indexOf(fetchTwo);
  const old = { threadId: THREAD, auto: true, pinned: { [key]: { id: three, at: "a" } }, unchecked: { [key]: { id: three, at: "b" } } };
  const migrated = canonicalSelection(index, old);
  assert.deepEqual(migrated.pinned, { "msg#1": { id: two, at: "a" } });
  assert.deepEqual(migrated.unchecked, old.unchecked);
  assert.deepEqual(old.pinned, { [key]: { id: three, at: "a" } });
  const stale = { ...old, pinned: { [key]: { id: four, at: "c" } } };
  assert.deepEqual(canonicalSelection(index, stale), stale);
});

test("MCP, panel requests and selection agree on the original behind a historical id", t => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-recall-"));
  const previous = process.env.CAM_DATA_DIR;
  process.env.CAM_DATA_DIR = tmp.path;
  t.after(() => {
    if (previous === undefined) delete process.env.CAM_DATA_DIR;
    else process.env.CAM_DATA_DIR = previous;
    tmp.remove();
  });
  const options = { sessionsDir: join(tmp.path, "sessions"), dataRoot: tmp.path };
  mkdirSync(options.sessionsDir);
  const dir = join(tmp.path, "selection");
  writeFileSync(join(options.sessionsDir, "rollout-2026-12-14T00-00-00-" + THREAD + ".jsonl"),
    initial + fetchTwo + assistant("I need IMG-003.", "b") + turn("c") + upload("more", "c", [["third.png", red]]));
  writeSelection({ threadId: THREAD, auto: true, unchecked: {}, pinned: { [key]: { id: three, at: "a" } } }, dir);
  const state = loadPanelState(THREAD, options);
  assert.deepEqual(state.images.map(i => [i.id, i.checked, i.requested]), [[one, false, false], [two, true, true], [four, false, false]]);
  assert.equal(readSelection(THREAD, dir).pinned?.[key].id, three);
  assert.equal(imageFor(THREAD, three, 1000, options).dataUrl, part(blue).image_url);
  const response = callTool("cam_view_image", { ids: [three, four] }, {
    threadId: THREAD, "x-codex-turn-metadata": { thread_id: THREAD, turn_id: "c" },
  }, options.sessionsDir);
  assert.deepEqual(response.content.filter((p: Json) => p.type === "image").map((p: Json) => p.data),
    [blue.toString("base64"), red.toString("base64")]);
  applySelection(THREAD, { mode: "auto", uncheck: [two] }, options);
  assert.deepEqual(readSelection(THREAD, dir).pinned, {});
  applySelection(THREAD, { mode: "auto", check: [three] }, options);
  assert.equal(readSelection(THREAD, dir).pinned?.["msg#1"].id, two);
});

// Use the actual HTTP body rewriter for the two ways Codex can retain content:
// user uploads kept before the compaction marker, and tool results dropped.
test("same-turn recall is restored once after compaction, including when the original is a retained upload", t => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-recall-compact-"));
  t.after(() => tmp.remove());
  const uploaded = JSON.parse(upload("msg", "a", [["one.png", red], ["two.png", blue]])).payload;
  const marker = { type: "compaction", id: "C1", encrypted_content: "opaque" };
  const again = [call("again", script([two])), result("again", [timing, part(blue)])];
  const encode = (items: Json[]) => items.map(item => line("response_item", item)).join("");
  const urls = (items: Json[]) => items.flatMap(i => (i.output ?? i.content ?? []).flatMap((p: Json) => p.image_url ?? []));
  for (const mode of ["keep-upload", "drop-all", "keep-copy", "repeat", "labelled"]) {
    const sessions = join(tmp.path, mode, "sessions"), dir = join(tmp.path, mode, "selection");
    mkdirSync(sessions, { recursive: true });
    const path = join(sessions, "rollout-2026-12-14T00-00-00-" + THREAD + ".jsonl");
    const at = (extra: Json[]) => [...extra, marker];
    const kept = at(mode === "drop-all" ? [] : mode === "keep-copy" ? [uploaded, ...again] : [uploaded]);
    const first = mode === "labelled" ? pair("await tools.cam_view_image({ids:['IMG-002']})", [
      { type: "input_text", text: "[Image IMG-002 fetched original | two.png]" }, part(blue),
    ]) : fetchTwo;
    const before = initial + first + (mode === "keep-copy" || mode === "repeat" ? encode(again) : "");
    writeFileSync(path, before + line("compacted", { replacement_history: kept }));
    const send = (turnId: string, input: Json[] = kept) => {
      const reply = rewriteBody(Buffer.from(JSON.stringify({ input })), undefined, THREAD, sessions, dir, turnId);
      return { items: JSON.parse(reply.body.toString()).input as Json[], report: reply.report };
    };
    const auto = { threadId: THREAD, unchecked: {}, auto: true };
    writeSelection(auto, dir);
    const sent = send("b");
    assert.deepEqual(urls(sent.items), [part(blue).image_url], mode);
    if (mode === "keep-copy") {
      assert.equal(sent.report.compacted, undefined);
    } else {
      assert.deepEqual(sent.report.compacted.resent, [two], mode);
      const after = sent.items.findIndex(i => i.type === "compaction") + 1;
      assert.equal(sent.items[after].role, "developer");
      assert.equal(sent.items[after + 1].role, "user");
      assert.deepEqual(urls(sent.items.slice(0, after)), [], "no insertion in the older prefix");
    }
    if (mode === "keep-upload") {
      appendFileSync(path, encode(again));
      const continued = send("b", [...kept, ...again]);
      assert.deepEqual(continued.items.slice(0, sent.items.length), sent.items, "a later fetch cannot move the manifest");
      assert.deepEqual(send("b").items, sent.items, "an older retry cannot read the later fetch");
      writeSelection({ ...auto, pinned: { [key]: { id: three, at: "a" } } }, dir);
      const pinned = send("b");
      assert.deepEqual(urls(pinned.items), [part(blue).image_url]);
      assert.equal(pinned.report.compacted, undefined, "a pinned original is already present");
      writeSelection({ ...auto, auto: false, unchecked: { "msg#1": { id: two, at: "b" } } }, dir);
      assert.deepEqual(urls(send("b").items), [part(red).image_url], "manual exclusion wins");
      writeSelection(auto, dir);
    }
    appendFileSync(path, turn("c"));
    assert.deepEqual(urls(send("c").items), [], "copy stops being sent on the next user turn");
  }
});

test("manual exclusion also removes this turn's exact copies, without hiding a different version or an independent view", t => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "cam-manual-recall-"));
  t.after(() => tmp.remove());
  const sessions = join(tmp.path, "sessions"), dir = join(tmp.path, "selection");
  mkdirSync(sessions);
  const path = join(sessions, "rollout-2026-12-14T00-00-00-" + THREAD + ".jsonl");
  const first = upload("first", "a", [["same.png", red], ["same.png", blue]]);
  const original = JSON.parse(first).payload;
  const fetch = [call("fetch", script([two])), result("fetch", [timing, part(blue)])];
  const labelled = [call("labelled", "await tools.cam_view_image({ids:['IMG-002']})"),
    result("labelled", [{ type: "input_text", text: "[Image IMG-002 fetched original | same.png]" }, part(blue)])];
  const view = [call("view", 'image(await tools.view_image({path:"same.png"}))'), result("view", [part(blue)])];
  const extra = [...fetch, ...labelled, ...view];
  writeFileSync(path, line("session_meta", { id: THREAD }) + turn("a") + first + turn("b") +
    extra.map(i => line("response_item", i)).join(""));
  const manual = { threadId: THREAD, auto: false, unchecked: { "first#1": { id: two, at: "2026-12-14T00:00:00Z" } } };
  const send = (input: Json[]) => {
    const { body, report } = rewriteBody(Buffer.from(JSON.stringify({ input })), undefined, THREAD, sessions, dir, "b");
    const items: Json[] = JSON.parse(body.toString()).input;
    const urls = items.flatMap(i => (i.output ?? i.content ?? []).flatMap((p: Json) => p.image_url ?? []));
    return { urls, copies: report.copies ?? [], resent: report.compacted?.resent ?? [] };
  };
  writeSelection(manual, dir);
  const redUrl = part(red).image_url, blueUrl = part(blue).image_url;
  const normal = send([original, ...extra]);
  assert.deepEqual(normal.copies, [two, two]);
  assert.deepEqual(normal.urls, [redUrl, blueUrl], "the other upload and the independent view stay");
  const other = part(Buffer.concat([blue, Buffer.from([1])]));
  const stale = send([original, fetch[0], result("fetch", [timing, other]), ...labelled, ...view]);
  assert.deepEqual(stale.copies, [two]);
  assert.deepEqual(stale.urls, [redUrl, other.image_url, blueUrl], "the request disagrees with the recorded copy");
  writeSelection({ ...manual, auto: true }, dir);
  assert.deepEqual(send([original, ...extra]).urls, [blueUrl, blueUrl, blueUrl], "automatic selection retains new fetches");
  writeSelection(manual, dir);
  const kept = [...fetch, { type: "compaction", id: "C1", encrypted_content: "opaque" }];
  appendFileSync(path, line("compacted", { replacement_history: kept }));
  const compacted = send(kept);
  assert.deepEqual(compacted.copies, [two], "a retained copy still follows the original's manual setting");
  assert.deepEqual(compacted.resent, [one, four], "manual exclusion wins over restoring the removed copy");
  assert.deepEqual(compacted.urls, [redUrl, blueUrl]);
});
