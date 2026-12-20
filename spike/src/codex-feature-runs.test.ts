// node --test spike/src/codex-feature-runs.test.ts
// Fixed synthetic assistant records. Count characters in the wire text, not
// model tokens, compliance, cache hits or fees. No live model or OCR.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteCodexInput } from "../../plugin/src/adapters/codex/engine.ts";
import { loadVerifiedThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { rewriteItems } from "../../plugin/src/adapters/protocols/openai-responses/rewrite.ts";
import { addNotes, type Notes } from "../../plugin/src/core/notes.ts";
import { autoChoice } from "../../plugin/src/core/session.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { autoFeatureNote, autoPlaceholder } from "../../plugin/src/core/words.ts";
import { callTool } from "../../plugin/src/mcp-codex.ts";
import { line, startThread, THREAD, turn } from "./testfixtures.ts";
import { png } from "./testkit.ts";

type Item = Record<string, any>;
const id = (n: number) => "IMG-" + String(n).padStart(3, "0");
const user = (text: string) => ({ type: "message", role: "user", content: [{ type: "input_text", text }] });
const reply = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const history = (items: Item[]) => items.map(item => line("response_item", item)).join("");
const placeholders = (items: Item[]): string[] => items.filter(i => i.type === "function_call_output")
  .map(i => i.output[0].text);
const pixels = (n: number) => png(8, 8, (x, y) => [x === y && x === 0 ? n : 0, x, y]).toString("base64");
function shot(n: number, name = "screenshot"): Item[] {
  const call_id = "s" + n;
  return [{ type: "function_call", name, arguments: "{}", call_id },
    { type: "function_call_output", call_id, output: [{ type: "input_image", image_url: "data:image/png;base64," + pixels(n) }] }];
}

for (const lang of ["en", "zh"] as const) for (const count of [30, 100]) {
  test(`${lang} × ${count}: only repeated fields shrink, including after a late range`, t => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "cam-runs-"));
    for (const [key, value] of Object.entries({ CAM_LANG: lang, CAM_DATA_DIR: tmp.path, CODEX_HOME: join(tmp.path, "codex") })) {
      const prior = process.env[key];
      process.env[key] = value;
      t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
    }
    const sessions = join(tmp.path, "sessions");
    const selection = join(tmp.path, "selection");
    const n = Array.from({ length: count }, (_, i) => i + 1);
    const screens = [user("Inspect."), ...n.flatMap(i => shot(i, "mcp__computer-use__screenshot"))];
    const fields = (i: number) => lang === "en"
      ? "screen: Shop · Orders | " + (i <= 8 ? "A37 pending" : i === 9 ? "A37 address warning"
        : i === 10 ? "A37 tips dialog" : i === 11 ? "A38 pending" : i === 12 ? "A38 packed" : "A38 shipped")
      : "界面:商城·订单页｜" + (i <= 8 ? "A37 待提交" : i === 9 ? "A37 地址警告"
        : i === 10 ? "A37 提示弹窗" : i === 11 ? "A38 待提交" : i === 12 ? "A38 已打包" : "A38 已发货");
    const row = (i: number, end = i) => `[//]: # (cam ${id(i)}${end === i ? "" : "~" + id(end)} ${fields(i)})`;
    const single = n.map(i => row(i)).join("\n");
    const grouped = [row(1, 7), row(8), row(9), row(10), row(11), row(12), row(13, count)].join("\n");
    const answer = reply(grouped + "\n\nDone.");
    const follow = user("Change the copy.");
    const file = startThread(sessions, THREAD, {}, 0, turn("a") + history([...screens, answer]) + turn("b") + history([follow]));
    writeSelection({ threadId: THREAD, auto: true, unchecked: {}, autoSince: "2026-09-24T10:00:00Z" }, selection);
    function send(input: Item[], turnId: string) {
      const json = { input: structuredClone(input) };
      const { report } = rewriteCodexInput({ json, text: JSON.stringify(json) }, THREAD, sessions, selection, turnId, null);
      assert(report.auto);
      return json.input;
    }
    const active = send(screens, "a");
    const next = send([...screens, answer, follow], "b");
    const firstChange = active.findIndex((item, at) => JSON.stringify(item) !== JSON.stringify(next[at]));
    assert.equal(active[firstChange].call_id, "s" + (count - 9));
    assert.deepEqual(next.at(-2), answer);
    assert.equal(findImages(next).length, 0);
    const index = loadVerifiedThreadIndex(sessions, THREAD);
    assert.deepEqual(index.images.map(im => index.notes.get(im.id)?.line), n.map(fields));
    const interrupted = { ...index, interrupted: new Set([1]) };
    assert.equal(autoChoice(interrupted, 2, {}, true).awaiting.size, 0);
    const partial = new Map(index.notes);
    partial.delete(id(8));
    assert.deepEqual([...autoChoice({ ...interrupted, notes: partial }, 2, {}, true).awaiting], [index.images[7].key]);

    // The first omissions preceded the answer. Only the last ten could
    // already show the range on their first omission. Hold this cutoff fixed.
    const old = index.images.map((image, i) => autoPlaceholder({ ...image,
      notes: i < count - 10 ? undefined : index.notes.get(image.id) }, lang, true));
    const now = placeholders(next);
    assert.equal(now[0], old[0]);
    assert(now.every((s, i) => s.includes(id(i + 1)) && /omitted|已省略/.test(s) && /tool|工具/.test(s) && /turn 1|第 1 轮/.test(s)));
    assert.equal(now[count - 10].split("\n")[1], old[count - 10].split("\n")[1]);
    assert(now.slice(-9).every(s => s.endsWith(id(count - 9))));
    const chars = (messages: string[]) => messages.join("").length;
    assert(chars(now) < chars(old));
    const note = autoFeatureNote(lang);
    assert.match(note, /cam IMG-020~IMG-023 (?:screen|界面):/);
    assert.match(note, /同轮同源|source, turn/);
    assert(note.length <= (lang === "en" ? 1668 : 587));
    t.diagnostic(JSON.stringify({ count, lang, firstInstruction: note.length, placeholders: [chars(old), chars(now)],
      scriptedRecords: [count, grouped.split("\n").length], scriptedCharacters: [single.length, grouped.length] }));

    const correction = reply("[//]: # (cam IMG-004 corrected: screen: Shop · Orders | A37 failed)\n[//]: # (cam IMG-005 rated: fine)");
    const marker = { type: "compaction", id: "c", encrypted_content: "synthetic" };
    const last = user("Inspect the warning.");
    appendFileSync(file, history([correction]) + line("compacted", { replacement_history: [marker] }) + turn("c") + history([last]));
    const manifest = send([marker, last], "c").find(item => item.role === "developer" && item.content[0].text.includes(id(1)))!;
    const list = manifest.content[0].text;
    assert.deepEqual(list.match(/IMG-\d+/g), n.map(id));
    assert.match(list, /^IMG-004.*A37 failed/m);
    assert.match(list, /^IMG-005.*fine/m);
    for (let i = 8; i <= 12; i++) assert(list.split("\n").some((s: string) => s.startsWith(id(i)) && s.includes(fields(i))));
    const fetched = callTool("cam_view_image", { ids: [id(9), id(8)] }, {
      threadId: THREAD, "x-codex-turn-metadata": { thread_id: THREAD, turn_id: "c" },
    }, sessions);
    assert.equal(fetched.isError, false);
    assert.deepEqual(fetched.content.filter((part: Item) => part.type === "image").map((part: Item) => part.data),
      [pixels(9), pixels(8)]);
    assert.deepEqual(send(screens, "a"), active);
  });
}

test("sharing requires an explicit range and neighboring verified captures, even for nearly identical pixels", () => {
  function replay(entries: string[], pair: Item[] = shot(2), primary = true, exclude = [1, 2, 3]) {
    const input = [...shot(1), ...pair, ...shot(3)];
    const refs = findImages(input);
    const notes = new Map<string, Notes>();
    addNotes(notes, entries.map(e => "[//]: # (cam " + e + ")").join("\n"), 1);
    const leave = new Set(exclude.map(i => refs[i - 1].key));
    const { items } = rewriteItems(input, ref => ({ ...ref, id: id((ref.item + 1) / 2), turn: 1,
      notes: notes.get(id((ref.item + 1) / 2)) }), leave, () => null, { lang: "en", features: true,
      auto: { currentTurn: 2, sharedInstructions: true, numberedScreens: primary } });
    return placeholders(items);
  }
  const shared = "IMG-001~IMG-003 screen: Shop · Orders | A37 pending";
  assert.match(replay([shared])[2], /Initial note: IMG-001/);
  for (const out of [
    replay([shared], shot(2, "plot")), replay([shared], shot(2, "capture_screen")),
    replay([shared], shot(2), false), replay([shared], shot(2), true, [1, 3]),
    replay([shared, "IMG-002 corrected: screen: Shop · Orders | A37 failed"]),
    replay([shared, "IMG-002 rated: unreadable"]), replay([shared.replace("screen:", "document:")]),
    replay([shared + "x".repeat(200)]),
    replay([1, 2, 3].map(i => id(i) + " screen: Shop · Orders | A37 pending")),
  ]) assert.doesNotMatch(out.join("\n"), /Initial note:/);
  const distinct = replay(["IMG-001 screen: Orders | A37 pending", "IMG-002 screen: Orders | A37 warning",
    "IMG-003 screen: Orders | A38 pending"]);
  assert.match(distinct[0], /A37 pending/);
  assert.match(distinct[1], /A37 warning/);
  assert.match(distinct[2], /A38 pending/);
});
