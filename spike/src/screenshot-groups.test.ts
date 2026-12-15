import assert from "node:assert/strict";
import test from "node:test";
import { buildIndex, type Parsed, type ThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import { groupedManifest, screenshotGroups } from "./screenshot-groups.ts";
import { addCodexCompacted } from "../../plugin/src/adapters/protocols/openai-responses/rewrite.ts";
import { png, rgbaPng } from "./testkit.ts";

type Item = Record<string, any>;
const turn = (turn_id: string) => ({ type: "task_started", turn_id });
const notes = (...lines: string[]) => ({ type: "message", role: "assistant", content: [
  { type: "output_text", text: lines.map(line => `[//]: # (cam ${line})`).join("\n") },
] });
const marker = { type: "compacted", replacement_history: [{ type: "compaction", id: "c" }] };
function fixture(...items: Item[]) {
  const records: Parsed[] = [turn("a"), ...items].map((payload, offset) => ({
    type: payload.type === "task_started" ? "event_msg" : payload.type === "compacted" ? "compacted" : "response_item",
    offset, timestamp: null, payload,
  }));
  return buildIndex("fixture", records, { strict: true, chronologicalNames: true });
}
const part = (n: number, width = 12) => ({
  type: "input_image", image_url: "data:image/png;base64," +
    png(width, 10, (x, y) => [x === 4 && y === 2 ? n : 0, 15, 200]).toString("base64"),
});
function shot(n: number, name = "capture_screen", output = [part(n)] as Item[]): Item[] {
  const call_id = "s" + n;
  return [
    { type: "function_call", name, arguments: "{}", call_id },
    { type: "function_call_output", call_id, output },
  ];
}
function exec(n: number, input: string): Item[] {
  const call_id = "e" + n;
  return [
    { type: "custom_tool_call", namespace: "functions", name: "exec", call_id, input },
    { type: "custom_tool_call_output", call_id, output: [part(n)] },
  ];
}
const ids = (idx: ThreadIndex) => new Set(idx.images.map(i => i.id));
const groups = (idx: ThreadIndex, allowed = ids(idx), pinned = new Set<string>()) =>
  screenshotGroups(idx, allowed, pinned).map(g => g.map(i => i.id));

test("one changed pixel still has its own address, on the original sanitized manifest in both languages", () => {
  const index = fixture(...shot(1), ...shot(2), ...shot(3), marker);
  for (const lang of ["zh", "en"] as const) {
    const m = groupedManifest(index, index.images, lang);
    const suffix = lang === "zh" ? "｜-｜工具｜第 1 轮" : " | - | tool | turn 1";
    const [header, ...rows] = m.original.split("\n");
    assert.match(header, lang === "zh" ? /^\[压缩之前的图片，.* 3 张/ : /^\[Images from before the compaction, the 3 /);
    assert.deepEqual(rows, ["IMG-001", "IMG-002", "IMG-003"].map(id => id + suffix));
    assert.equal(m.grouped, header + "\nIMG-001 IMG-002 IMG-003" + suffix);
    assert.deepEqual(m.groups, [index.images]);
  }
  assert.deepEqual(groupedManifest(index, [], "en"), { original: "", grouped: "", groups: [] });
});

test("a forwarded browser result may contain status text but no other image operations", () => {
  const script = "const response = await tools.mcp__browser__screenshot({}); " +
    "for (const entry of response.content) if (entry.type === 'image') image(entry); else text(entry.text);";
  function forwarded(n: number, code: string) {
    const [call, result] = exec(n, code);
    delete call.namespace;
    result.output.unshift({type:"input_text",text:"Script completed\nWall time 0.1 seconds\nOutput:"});
    result.output.push({type:"input_text",text:"Page " + n});
    return [call, result];
  }
  assert.deepEqual(groups(fixture(...forwarded(1,script), ...forwarded(2,script))), [["IMG-001","IMG-002"]]);
  for (const other of [script + " text(secret)", script.replace("image(entry)", "image(other)"),
    script.replace("response.content", "cache.content"), script.replace("screenshot", "other"),
    script.replace("{}", "{target:1}")]) {
    assert.deepEqual(groups(fixture(...forwarded(1,other), ...forwarded(2,other))), []);
  }
  const [call,result] = forwarded(2,script);
  result.output.push(part(3));
  assert.deepEqual(groups(fixture(...forwarded(1,script), call, result)), []);
});

test("only neighboring, eligible, unpinned occurrences can share a row", () => {
  const index = fixture(...shot(1), ...shot(2), ...shot(3), ...shot(4), ...shot(5));
  const allowed = ids(index);
  allowed.delete("IMG-003");
  const expected = [["IMG-001", "IMG-002"], ["IMG-004", "IMG-005"]];
  assert.deepEqual(groups(index, allowed), expected);
  assert.deepEqual(groups(index, ids(index), new Set(["IMG-003"])), expected);
  assert.deepEqual(groups({ ...index, requestAmbiguous: true }), []);
  assert.deepEqual(groups({ ...index, items: undefined }), []);
  assert.deepEqual(groups(fixture(...shot(1), turn("b"), ...shot(2))), []);
  assert.deepEqual(groups(fixture(...shot(1), ...shot(2, "capture_screen", [part(2, 16)]))), []);
  assert.deepEqual(groups(fixture(...shot(1), { type: "message", role: "user", content: [part(9)] }, ...shot(2))), []);
});

test("tool provenance must be unambiguous, single-purpose and shared by every member", () => {
  const browser = "image(await browser.screenshot())", tools = "image(await tools.screenshot({}))";
  assert.deepEqual(groups(fixture(...exec(1, browser), ...exec(2, browser), ...exec(3, tools), ...exec(4, tools))),
    [["IMG-001", "IMG-002"], ["IMG-003", "IMG-004"]]);
  for (const script of [browser + "; image(other)", "// " + tools, "text('" + browser + "')", "image(await tools.view_image({}))"]) {
    assert.deepEqual(groups(fixture(...exec(1, script), ...exec(2, script))), [], script);
  }
  const [call, result] = shot(2);
  for (const bad of [
    [...shot(1), ...shot(2, "screenshot")], [...shot(1, "plot"), ...shot(2, "plot")],
    [...shot(1), result], [...shot(1), call, call, result], [...shot(1), call, { ...result, isError: true }],
    [...shot(1), { ...call, arguments: '{"tab":2}' }, result],
    [...shot(1), ...shot(2, "capture_screen", [part(2), part(3)])],
    [...shot(1), ...shot(2, "capture_screen", [{ type: "input_image", file_id: "remote" }])],
    [...shot(1), { type: "message", role: "assistant", content: [part(2)] }],
  ]) assert.deepEqual(groups(fixture(...bad)), []);
});

test("a shared screen run is allowed, individual features, corrections and ratings stay distinct", () => {
  const three = [...shot(1), ...shot(2), ...shot(3)];
  const run = "IMG-001~IMG-003 screen:app | review";
  const shared = fixture(...three, notes(run), marker, turn("b"), notes("IMG-002 rated: too small"));
  const m = groupedManifest(shared, shared.images, "en");
  assert.match(m.grouped, /IMG-001 IMG-002 IMG-003 .*screen:app \| review$/);
  assert.doesNotMatch(m.original, /too small/);
  for (const lines of [
    [run, "IMG-002 rated: too small"], [run, "IMG-002 corrected: screen:app | different"],
    ["IMG-001~IMG-003 document:app | review"], ["IMG-001 screen:app", "IMG-002 screen:app"],
  ]) assert.deepEqual(groups(fixture(...three, notes(...lines), marker)), []);
});

test("duplicates, including re-encoded pixels, and fetched copies interrupt a sequence", () => {
  const same = { type: "input_image", image_url: "data:image/png;base64," +
    rgbaPng(12, 10, (x, y) => [x === 4 && y === 2 ? 1 : 0, 15, 200, 255]).toString("base64") };
  const duplicate = fixture(...shot(1), ...shot(2, "capture_screen", [same]), ...shot(3));
  assert.notEqual(duplicate.images[0].contentId, duplicate.images[1].contentId);
  assert.equal(duplicate.images[0].pixelSha256, duplicate.images[1].pixelSha256);
  assert.deepEqual(groups(duplicate), []);
  const copy = shot(8, "cam_view_image", [{ type: "input_text", text: "[Image IMG-001 fetched original | copy]" }, part(1)]);
  const withCopy = fixture(...shot(1), ...copy, ...shot(2));
  assert.equal(withCopy.copies.size, 1);
  assert.deepEqual(groups(withCopy), []);
});

test("a non-grouped row keeps the production field escaping intact", () => {
  const index = fixture(...shot(1), notes('IMG-001 rated: <a> | "b"'), marker);
  const { original, grouped } = groupedManifest(index, index.images, "en");
  assert.equal(grouped, original);
  assert.match(grouped, /rated: "a +¦ +b" \(turn 1\)$/);
});

test("a duplicate ID in the last column is not a group, and manual mode keeps individual rows", () => {
  const idx = fixture(...shot(1), ...shot(2), ...shot(3), ...shot(4, "capture_screen", [part(3)]), marker);
  const grouped = groups(idx);
  assert.deepEqual(grouped, [["IMG-001","IMG-002"]]);
  for (const lang of ["zh","en"] as const) {
    const list = (auto: boolean) => addCodexCompacted([{type:"compaction"}], idx.images, [],
      {lang,auto,groups:grouped}).items[1].content[0].text as string;
    const text = list(true);
    assert.match(text, lang === "zh" ? /首列/ : /first column/);
    assert.match(text, /^IMG-001 IMG-002[ ｜]/m);
    assert.match(text, /^IMG-004.*(?:同 |same as )IMG-003$/m);
    assert.doesNotMatch(list(false), /IMG-001 IMG-002|首列|first column/);
  }
});

test("unbounded shared notes do not enter the grouping parser", () => {
  const index = fixture(...shot(1), ...shot(2), notes("IMG-001~IMG-002 screen:app | " + "x".repeat(500)), marker);
  assert.deepEqual(groups(index), []);
});

test("an old alias pin protects its original, without introducing an extra row", () => {
  const script = 'const r=await tools.cam_view_image({ids:["IMG-002"]});for(const p of r.content)if(p.type==="image")image(p);';
  const index = fixture(...shot(1), ...shot(2), ...shot(3), ...exec(2, script), ...shot(5), ...shot(6), marker);
  assert.equal(index.aliases?.get("IMG-004")?.id, "IMG-002");
  const m = groupedManifest(index, index.images, "en", new Set(["IMG-004"]));
  assert.deepEqual(m.groups.map(g => g.map(i => i.id)), [["IMG-005", "IMG-006"]]);
  assert.deepEqual(m.grouped.match(/IMG-\d+/g), ["IMG-001", "IMG-002", "IMG-003", "IMG-005", "IMG-006"]);
  assert.equal(m.grouped.split("\n")[2], m.original.split("\n")[2]);
});

test("a later repeated capture cannot change the manifest and a reordered list cannot borrow rows", () => {
  const before = fixture(...shot(1), ...shot(2), marker);
  const after = fixture(...shot(1), ...shot(2), marker, turn("b"), ...shot(3, "capture_screen", [part(1)]));
  const archived = after.images.filter(i => i.compacted);
  assert.equal(groupedManifest(after, archived, "zh").grouped, groupedManifest(before, before.images, "zh").grouped);
  const outOfOrder = groupedManifest(after, archived.toReversed(), "zh");
  assert.equal(outOfOrder.grouped, outOfOrder.original);
  const other = fixture(...shot(5), ...shot(6), marker);
  const foreign = groupedManifest(after, other.images, "zh");
  assert.equal(foreign.grouped, foreign.original);
});

test("a later rating is already a boundary for the live index before the first compaction", () => {
  const live = fixture(...shot(1), ...shot(2), turn("b"), notes("IMG-002 rated: keep it"));
  assert.deepEqual(groups(live), []);
});
