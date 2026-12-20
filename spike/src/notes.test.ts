// Purpose: v0.8 — feature lines and ratings (docs/history/v0.8/plan.md): the record lines read from the model's own replies
// in both indexes, how a placeholder shows them, the feature line note's place, and ids on this turn's new images.
// Input: synthetic records, transcripts and request items; output: Node test assertions only.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildClaudeIndex } from "../../plugin/src/adapters/claude/claude-index.ts";
import { rewriteMessages } from "../../plugin/src/adapters/claude/claude-rewrite.ts";
import { findImages, type ImageRef } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";
import { addNotes, copyNotes, lineParts, notesBy, sceneOf, withoutRecords, type Notes } from "../../plugin/src/core/notes.ts";
import { autoPlaceholder, clip, featureNote, plainPlaceholder, type Described } from "../../plugin/src/core/words.ts";
import { rewriteItems } from "../../plugin/src/adapters/protocols/openai-responses/rewrite.ts";
import { buildIndex, writesNotes, type Parsed } from "../../plugin/src/adapters/codex/thread-index.ts";
import { claudeTurnTexts } from "../../plugin/src/adapters/claude/panel.ts";
import { loadPanelState } from "../../plugin/src/adapters/codex/panel.ts";
import { groupOf, panelStateOf } from "../../plugin/src/panel/panel-state.ts";
import { image, pngA, pngB, text, transcript } from "./claude-fixtures.ts";
import { assistant, line, sampleSessions, THREAD, turn } from "./testfixtures.ts";
import { png } from "./testkit.ts";

const notesOf = (text: string, turn: number | null = 1) => {
  const notes = new Map<string, Notes>();
  addNotes(notes, text, turn);
  return notes;
};

test("record lines: a feature line per image, written once; ratings pile up with their turns", () => {
  const notes = notesOf([
    "两张都生成好了。",
    "",
    "[//]: # (cam IMG-001 深蓝雨夜｜近景，正脸，霓虹反光)",
    "[//]: # (cam IMG-002 暖色灯光｜中景，侧脸，逆光)",
    "[//]: # (cam IMG-001 深蓝雨夜｜别的写法)",
    "[//]: # (cam IMG-002 评价：太暗)",
  ].join("\n"), 3);
  addNotes(notes, "[//]: # (cam IMG-002 评价: 脸最好)\n  [//]: # (cam IMG-003 rated: too dark )", 5);
  assert.deepEqual(notes.get("IMG-001"), { line: "深蓝雨夜｜近景，正脸，霓虹反光", ratings: [] });
  assert.deepEqual(notes.get("IMG-002"), { line: "暖色灯光｜中景，侧脸，逆光", ratings: [{ turn: 3, text: "太暗" }, { turn: 5, text: "脸最好" }] });
  assert.deepEqual(notes.get("IMG-003"), { line: null, ratings: [{ turn: 5, text: "too dark" }] });
  // Not a record line: inside other text, ASCII parentheses inside, no id, more than three spaces before it.
  const none = notesOf("看这里 [//]: # (cam IMG-004 x)\n[//]: # (cam IMG-005 带(括号)的)\n[//]: # (cam 没有编号)\n    [//]: # (cam IMG-006 缩进太多)");
  assert.equal(none.size, 0);
  assert.equal(sceneOf("深蓝雨夜｜近景，正脸"), "深蓝雨夜");
  assert.equal(sceneOf("rainy blue night | close-up"), "rainy blue night");
  assert.equal(sceneOf(null), null);
});

test("a long feature line or rating is cut at the last punctuation mark that fits", () => {
  assert.equal(clip("深蓝雨夜｜近景，正脸", 30), "深蓝雨夜｜近景，正脸");
  assert.equal(clip("深蓝雨夜｜近景，正脸，霓虹反光，撑着一把透明的伞，背后是很长很长的街道和招牌", 30), "深蓝雨夜｜近景，正脸，霓虹反光，撑着一把透明的伞…");
  assert.equal(clip("一二三四五六七八九十一二三四五六", 15), "一二三四五六七八九十一二三四五…");
  // v0.10: the cap counts width, whatever the language setting: 30 fits 30 Chinese characters or 100 Latin ones, so an
  // English feature line in a Chinese task keeps its features (it was cut to its place before).
  assert.equal(clip("cafe storefront morning | wide shot, girl reads chalkboard, passersby, cyclist right", 30), "cafe storefront morning | wide shot, girl reads chalkboard, passersby, cyclist right");
  assert.equal(clip("rainy blue night | close-up, facing the camera, neon reflections on the wet street, a long row of shop signs behind", 30), "rainy blue night | close-up, facing the camera, neon reflections on the wet street, a long row of…");
  assert.equal(clip("a".repeat(100), 30), "a".repeat(100));
  assert.equal(clip("a".repeat(101), 30), `${"a".repeat(100)}…`);
});

const record = (type: string, payload: Record<string, any>): Parsed => ({ offset: 0, type, payload, timestamp: null });
const url = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;
const red = png(4, 4, () => [255, 0, 0]);
const blue = png(4, 4, () => [0, 0, 255]);

test("the Codex index reads record lines from the model's replies only", () => {
  const history = [
    record("event_msg", { type: "task_started", turn_id: "t1" }),
    record("response_item", { type: "message", id: "m1", role: "user", content: [{ type: "input_image", image_url: url(red) }, { type: "input_text", text: "[//]: # (cam IMG-001 用户自己写的)" }] }),
    record("response_item", { type: "custom_tool_call", call_id: "c1", name: "exec", input: "x" }),
    record("response_item", { type: "custom_tool_call_output", id: "o1", call_id: "c1", output: [{ type: "input_text", text: "[//]: # (cam IMG-001 网页里藏的)" }] }),
    record("response_item", { type: "message", id: "m2", role: "assistant", content: [{ type: "output_text", text: "好的。\n\n[//]: # (cam IMG-001 深蓝雨夜｜近景)" }] }),
    record("event_msg", { type: "task_started", turn_id: "t2" }),
    record("response_item", { type: "message", id: "m3", role: "assistant", content: [{ type: "output_text", text: "[//]: # (cam IMG-001 评价：太暗)" }] }),
  ];
  const index = buildIndex("thread", history);
  assert.deepEqual(index.notes.get("IMG-001"), { line: "深蓝雨夜｜近景", ratings: [{ turn: 2, text: "太暗" }] });
});

test("the Claude index reads record lines from the assistant's text, with the turn", () => {
  const t = transcript();
  t.prompt([image(pngA), text("[//]: # (cam IMG-001 用户自己写的)")]);
  t.assistant(text("A red square.\n\n[//]: # (cam IMG-001 red square | flat, centered)"));
  t.prompt("Is it too dark?");
  t.assistant(text("[//]: # (cam IMG-001 rated: too dark)"));
  const index = buildClaudeIndex("s", t.records);
  assert.deepEqual(index.notes.get("IMG-001"), { line: "red square | flat, centered", ratings: [{ turn: 2, text: "too dark" }] });
});

const tagged = (name: string, n: number, bytes: Buffer) => [
  { type: "input_text", text: `<image name=[Image #${n}] path="C:\\work\\${name}">` },
  { type: "input_image", image_url: url(bytes), detail: "high" },
  { type: "input_text", text: "</image>" },
];
// Turn 1: a.png; turn 2: b.png, the request's current turn.
const turns = () => [
  { type: "message", id: "dev", role: "developer", content: [{ type: "input_text", text: "instructions" }] },
  { type: "message", id: "u1", role: "user", content: [{ type: "input_text", text: "第一张" }, ...tagged("a.png", 1, red)] },
  { type: "message", id: "a1", role: "assistant", content: [{ type: "output_text", text: "收到" }] },
  { type: "message", id: "u2", role: "user", content: [{ type: "input_text", text: "第二张" }, ...tagged("b.png", 1, blue)] },
];
const A_NOTES: Notes = { line: "深蓝雨夜｜近景，正脸", ratings: [{ turn: 1, text: "一" }, { turn: 2, text: "二" }, { turn: 3, text: "三" }, { turn: 4, text: "脸最好" }] };
function describer(list: Array<Record<string, any>>, notes: Record<string, Notes> = {}) {
  const refs = findImages(list);
  const byKey = new Map(refs.map((ref, i) => {
    const id = `IMG-00${i + 1}`;
    return [ref.key, { id, name: ref.name, label: ref.label, kind: ref.kind, turn: i + 1, width: ref.width, height: ref.height, ...(notes[id] ? { notes: notes[id] } : {}) } satisfies Described];
  }));
  return { describe: (ref: ImageRef) => byKey.get(ref.key), key: (id: string) => [...byKey].find(([, v]) => v.id === id)![0] };
}
const texts = (item: Record<string, any>): string[] => item.content.map((part: Record<string, any>) => part.text ?? part.type);

test("a placeholder carries the feature line and the latest three ratings, with their turns", () => {
  const image: Described = { id: "IMG-001", name: "a.png", label: null, kind: "upload", turn: 1, width: 4, height: 4, notes: A_NOTES };
  assert.equal(autoPlaceholder(image), "[图片 IMG-001 已省略｜a.png｜用户上传｜第 1 轮｜4×4]\n特征：深蓝雨夜｜近景，正脸；评价：第 2 轮“二”，第 3 轮“三”，第 4 轮“脸最好”\n需要原图时调用 cam_view_image，传入“IMG-001”。");
  assert.equal(plainPlaceholder(image, "en"), "[Image IMG-001 omitted | a.png | uploaded by the user | turn 1 | 4×4]\nFeatures: 深蓝雨夜｜近景，正脸; rated: \"二\" (turn 2), \"三\" (turn 3), \"脸最好\" (turn 4)\nTo see it again, write \"need IMG-001\" in your reply.");
  assert.equal(autoPlaceholder({ ...image, notes: undefined }), "[图片 IMG-001 已省略｜a.png｜用户上传｜第 1 轮｜4×4]\n需要原图时调用 cam_view_image，传入“IMG-001”。", "nothing noted: no line");
});

test("with feature lines, the note goes before the first image's turn and this turn's new image says its id", () => {
  const input = turns();
  const { describe, key } = describer(input, { "IMG-001": A_NOTES });
  // Turn 2 with automatic selection: turn 1's a.png is left out, b.png is new.
  const { items: out, report } = rewriteItems(input, describe, new Set([key("IMG-001")]), () => null, { auto: { currentTurn: 2 }, features: true });
  assert.deepEqual(out.map((item) => item.role ?? item.type), ["developer", "developer", "developer", "user", "assistant", "user"]);
  assert.equal(out[1].content[0].text, featureNote("zh"));
  assert.match(out[2].content[0].text, /^上下文管理说明（来自用户安装的上下文素材管理工具）：这个任务开着“自动选图”/);
  assert.deepEqual([report.featureAt, report.noteAt, report.labeled], [1, 2, 1]);
  assert.match(texts(out[3])[1], /^\[图片 IMG-001（\[Image #1\]） 已省略｜a\.png｜用户上传｜第 1 轮｜4×4\]\n特征：深蓝雨夜｜近景，正脸；/);
  assert.deepEqual(texts(out[5]).slice(0, 3), ["第二张", "[图片 IMG-002（[Image #1]） 已提供｜b.png｜用户上传｜第 2 轮｜4×4]", `<image name=[Image #1] path="C:\\work\\b.png">`]);
  // Turn 1's own request, nothing left out: the note and a.png's id only.
  const first = turns().slice(0, 2);
  const one = rewriteItems(first, describer(first).describe, new Set(), () => null, { auto: { currentTurn: 1 }, features: true });
  assert.deepEqual(one.items.map((item) => item.role), ["developer", "developer", "user"]);
  assert.deepEqual([one.report.replaced, one.report.featureAt, one.report.noteAt, one.report.labeled], [[], 1, undefined, 1]);
  // Without feature lines (a side chat, a subagent) all is as before: nothing to do, the same items back.
  assert.equal(rewriteItems(first, describer(first).describe, new Set(), () => null, { auto: { currentTurn: 1 } }).items, first);
  // An image the index does not know yet is sent as it is, and counted.
  const unknown = rewriteItems(first, () => undefined, new Set(), () => null, { features: true });
  assert.deepEqual([unknown.items === first, unknown.report.unknown], [true, 1]);
});

test("Claude: the feature line note follows the message holding the first image, joining a note already there", () => {
  const t = transcript();
  t.prompt([image(pngA), text("first")]);
  t.assistant(text("A red square."));
  const p2 = t.prompt([image(pngB), text("second")]);
  const index = buildClaudeIndex("s", t.records);
  const messages = [
    { role: "user", content: [image(pngA), text("first")] },
    { role: "assistant", content: [text("A red square.")] },
    { role: "user", content: [image(pngB), text("second")] },
  ];
  const plain = rewriteMessages(messages, index, new Set(), () => null, { features: true });
  assert.deepEqual(plain.messages.map((message) => message.role), ["user", "system", "assistant", "user"]);
  assert.equal(plain.messages[1].content, featureNote("zh"));
  assert.deepEqual([plain.report.featureAt, plain.report.labeled], [1, 2]);
  assert.match(plain.messages[3].content[0].text, /^\[图片 IMG-002 已提供｜未命名｜用户上传｜第 2 轮｜8×8\]$/);
  // B unchecked: the full note and its short note follow its message; the feature line note stays after A's.
  const some = rewriteMessages(messages, index, new Set([`${p2}#0`]), () => null, { features: true });
  assert.deepEqual(some.messages.map((message) => message.role), ["user", "system", "assistant", "user", "system"]);
  assert.deepEqual([some.report.featureAt, some.report.noteAt], [1, 4]);
});

// v0.10: a placeholder or the list after a compaction changing later rewrote the prompt cache from there (anthropic-messages/cache.ts).
test("v0.10: a placeholder shows the ratings of the image's own turn; the list after a compaction, the notes as they stood then", () => {
  assert.deepEqual(notesBy({ line: "书房｜红色方块", ratings: [{ turn: 1, text: "好" }, { turn: 3, text: "太暗" }] }, 2), { line: "书房｜红色方块", ratings: [{ turn: 1, text: "好" }] });
  assert.equal(notesBy({ line: null, ratings: [{ turn: 3, text: "太暗" }] }, 2), undefined);
  const notes = { line: "x", ratings: [{ turn: null, text: "好" }] };
  assert.equal(notesBy(notes, 1), notes);
  const t = transcript();
  const p1 = t.prompt([image(pngA), text("first")]);
  t.assistant(text("[//]: # (cam IMG-001 书房｜红色方块)\n\nA red square."));
  t.prompt("too dark");
  t.assistant(text("[//]: # (cam IMG-001 评价：太暗)\n\nNoted."));
  const messages = [
    { role: "user", content: [image(pngA), text("first")] },
    { role: "assistant", content: [text("A red square.")] },
    { role: "user", content: [text("too dark")] },
    { role: "assistant", content: [text("Noted.")] },
    { role: "user", content: [text("next")] },
  ];
  const placeholder = rewriteMessages(messages, buildClaudeIndex("s", t.records), new Set([`${p1}#0`]), () => null, { features: true, auto: { currentTurn: 3 } }).messages[0].content[0].text;
  assert.match(placeholder, /书房｜红色方块/);
  assert.doesNotMatch(placeholder, /太暗/);
  t.boundary();
  t.summary();
  t.prompt("after");
  t.assistant(text("[//]: # (cam IMG-001 评价：又好了)\n\nOk."));
  const index = buildClaudeIndex("s", t.records);
  assert.deepEqual(index.compactedNotes.get("IMG-001")?.ratings.map((rating) => rating.text), ["太暗"]);
  assert.deepEqual(index.notes.get("IMG-001")?.ratings.map((rating) => rating.text), ["太暗", "又好了"]);
});

// 2026-10-19: right after a tool result, Haiku 5.5 took the note for part of what the tool returned and refused it.
test("Claude: when the first image came from a tool, the feature line note follows the user's message of that turn", () => {
  const t = transcript();
  t.prompt("Read a.png");
  t.assistant({ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "C:\\work\\a.png" } });
  t.toolResult("toolu_1", [image(pngA)]);
  const index = buildClaudeIndex("s", t.records);
  const messages = [
    { role: "user", content: [text("Read a.png")] },
    { role: "system", content: "SessionStart hook additional context" },
    { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "C:\\work\\a.png" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [image(pngA)] }] },
  ];
  const out = rewriteMessages(messages, index, new Set(), () => null, { features: true });
  assert.deepEqual(out.messages.map((message) => message.role), ["user", "system", "assistant", "user"]);
  assert.deepEqual(out.messages[1].content.map((block: Record<string, any>) => block.text), [featureNote("zh"), "SessionStart hook additional context"]);
  assert.match(out.messages[3].content[0].content[0].text, /^\[图片 IMG-001 已提供｜a\.png｜工具查看的图片｜第 1 轮｜8×8\]$/);
  assert.deepEqual([out.report.featureAt, out.report.labeled], [1, 1]);
  // No message of the user's before it (a request cut short): after the image's own message, as before.
  const bare = rewriteMessages(messages.slice(2), index, new Set(), () => null, { features: true });
  assert.deepEqual([bare.messages.map((message) => message.role), bare.report.featureAt], [["assistant", "user", "system"], 2]);
});

test("a subagent's model writes no feature lines; the user's own task does, also before its rollout's first line", () => {
  const sessions = mkdtempSync(join(tmpdir(), "cam-notes-sessions-"));
  const day = join(sessions, "2026", "10", "19");
  mkdirSync(day, { recursive: true });
  const write = (id: string, meta: Record<string, any>) => writeFileSync(join(day, `rollout-2026-10-19T10-00-00-${id}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id, ...meta } })}\n`);
  const own = "01a15100-0000-7000-8000-000000000001";
  const sub = "01a15100-0000-7000-8000-000000000002";
  const forkedSub = "01a15100-0000-7000-8000-000000000003";
  write(own, { source: "vscode" });
  write(sub, { source: { subagent: { thread_spawn: { parent_thread_id: own, depth: 1 } } }, parent_thread_id: own });
  write(forkedSub, { source: { subagent: { thread_spawn: { parent_thread_id: own } } }, forked_from_id: own });
  assert.equal(writesNotes(sessions, own), true);
  assert.equal(writesNotes(sessions, sub), false);
  assert.equal(writesNotes(sessions, forkedSub), false);
  assert.equal(writesNotes(sessions, "01a15100-0000-7000-8000-000000000009"), true, "no rollout yet");
});

// The panel searches and groups by these and never shows them (docs/history/v0.8/plan.md); v0.12: it groups by the category and
// card, and shows the card's name.
test("the panel's data: each image's group and noted words, and per turn what was said, without the record lines", () => {
  const long = "很长的一段话".repeat(60);
  const options = sampleSessions(
    turn("t3") +
    line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>…</environment_context>" }, { type: "input_text", text: "第一张太暗了" }], internal_chat_message_metadata_passthrough: { turn_id: "t3" } }) +
    line("response_item", { type: "function_call", name: "imagegen", arguments: "{\"prompt\":\"深蓝雨夜 近景\"}", call_id: "c1" }) +
    assistant(`[//]: # (cam IMG-001 深蓝雨夜｜近景，正脸)\n[//]: # (cam IMG-002 评价：太暗)\n\n明白。${long}`, "t3"),
  );
  const state = loadPanelState(THREAD, options);
  const place = { category: "place", card: "深蓝雨夜", part: null, page: null, characters: [], run: null };
  assert.deepEqual(state.images.map((image) => [image.id, image.group, image.search]), [
    ["IMG-001", place, "深蓝雨夜｜近景，正脸"],
    ["IMG-002", null, "太暗"],
    ["IMG-003", null, ""],
  ]);
  // Turn 1's own message holds only the images' tags; what the client adds is left out.
  assert.deepEqual([state.turnTexts["1"], state.turnTexts["2"]], ["收到", "需要 IMG-001。IMG-003 与 IMG-002 相同。"]);
  assert.match(state.turnTexts["3"], /^第一张太暗了 \{"prompt":"深蓝雨夜 近景"\} 明白。很长的一段话/);
  assert.ok(!state.turnTexts["3"].includes("[//]") && !state.turnTexts["3"].includes("environment_context"));
  assert.ok(state.turnTexts["3"].length <= 600, "cut short");

  const t = transcript();
  t.prompt([image(pngA), text("看这张")]);
  t.assistant({ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "C:\\work\\b.png" } });
  t.assistant(text("[//]: # (cam IMG-001 white room | wide shot)\n\nA white room."));
  t.prompt("<system-reminder>x</system-reminder>", { isMeta: true });
  t.prompt("Too bright");
  const index = buildClaudeIndex("s", t.records);
  assert.deepEqual(claudeTurnTexts(index.chain), { "1": "看这张 {\"file_path\":\"C:\\\\work\\\\b.png\"} A white room.", "2": "Too bright" });
  const claude = panelStateOf("s", index, new Set(), null, null, true, [], true, claudeTurnTexts(index.chain));
  assert.deepEqual([claude.images[0].group?.card, claude.images[0].search], ["white room", "white room | wide shot"]);
  // v0.12: a line in the new form, and one of a run.
  assert.deepEqual(groupOf({ line: "场景:书房｜林夏、阿橘｜中景", ratings: [] }), { category: "place", card: "书房", part: null, page: null, characters: ["林夏", "阿橘"], run: null });
  assert.deepEqual(groupOf({ line: "界面:淘宝·订单页｜填地址", ratings: [], run: "IMG-020~IMG-023" }), { category: "screen", card: "淘宝", part: "订单页", page: null, characters: [], run: "IMG-020~IMG-023" });
  assert.equal(groupOf(undefined), null);
});

test("v0.10: a correction replaces the feature line; a line under another numbering is translated or dropped", () => {
  const notes = new Map<string, Notes>();
  addNotes(notes, "[//]: # (cam IMG-005 角色｜正面近景，右眉有疤)\n\nok", 2);
  addNotes(notes, "[//]: # (cam IMG-005 角色｜正面近景，另一种写法)", 3);
  assert.equal(notes.get("IMG-005")?.line, "角色｜正面近景，右眉有疤");
  addNotes(notes, "[//]: # (cam IMG-005 更正：角色｜正面近景，左眉有疤)\n[//]: # (cam IMG-006 corrected: street | wide shot)", 4);
  assert.equal(notes.get("IMG-005")?.line, "角色｜正面近景，左眉有疤");
  assert.equal(notes.get("IMG-006")?.line, "street | wide shot");
  // An empty correction changes nothing.
  addNotes(notes, "[//]: # (cam IMG-005 更正：)", 5);
  assert.equal(notes.get("IMG-005")?.line, "角色｜正面近景，左眉有疤");
  const mapped = new Map<string, Notes>();
  addNotes(mapped, "[//]: # (cam IMG-001 书房｜窗边)\n[//]: # (cam IMG-002 评价：太暗)\n[//]: # (cam IMG-003 门口｜白天)", 7, (id) => ({ "IMG-001": "IMG-095", "IMG-002": "IMG-096" } as Record<string, string>)[id] ?? null);
  assert.deepEqual([...mapped.keys()], ["IMG-095", "IMG-096"]);
  assert.deepEqual(mapped.get("IMG-096")?.ratings, [{ turn: 7, text: "太暗" }]);
});

// v0.12 (docs/history/v0.12/plan.md §2): a feature line names its category and name, and may list the characters in the picture.
test("feature lines: category, name, characters and features; the old form still counts", () => {
  assert.deepEqual(lineParts("场景:雨夜街头｜林夏、阿橘｜中景，打红伞"), { category: "place", name: "雨夜街头", card: "雨夜街头", part: null, page: null, characters: ["林夏", "阿橘"], features: "中景，打红伞" });
  assert.deepEqual(lineParts("角色：阿橘｜三视图，白底"), { category: "character", name: "阿橘", card: "阿橘", part: null, page: null, characters: [], features: "三视图，白底" });
  assert.deepEqual(lineParts("界面:淘宝·订单页｜弹窗，地址未填"), { category: "screen", name: "淘宝·订单页", card: "淘宝", part: "订单页", page: null, characters: [], features: "弹窗，地址未填" });
  assert.deepEqual(lineParts("文档:租房合同 第3页｜扫描件，红章"), { category: "document", name: "租房合同 第3页", card: "租房合同", part: null, page: 3, characters: [], features: "扫描件，红章" });
  assert.deepEqual(lineParts("其他:色板｜五色，冷蓝调"), { category: "other", name: "色板", card: "色板", part: null, page: null, characters: [], features: "五色，冷蓝调" });
  // English, with " | " between the parts; "none" lists nobody; a name list may use commas or "and".
  assert.deepEqual(lineParts("place: rainy street | Lin Xia and the cat | medium shot, red umbrella"), { category: "place", name: "rainy street", card: "rainy street", part: null, page: null, characters: ["Lin Xia", "the cat"], features: "medium shot, red umbrella" });
  assert.deepEqual(lineParts("screen: Settings - Network | none | Wi-Fi list")?.characters, []);
  assert.equal(lineParts("screen: Settings - Network | none | Wi-Fi list")?.card, "Settings");
  assert.equal(lineParts("document: Lease.pdf p. 12 | signature page")?.page, 12);
  assert.equal(lineParts("document: Lease.pdf p. 12 | signature page")?.card, "Lease.pdf");
  // The same name twice in the list counts once.
  assert.deepEqual(lineParts("场景:书房｜林夏，林夏｜近景")?.characters, ["林夏"]);
  // A screen or a document lists no characters: a third part is more features (Haiku 5.5, gate 1).
  assert.deepEqual(lineParts("document: lease p. 3 | scanned, red stamp | page of dark lines"), { category: "document", name: "lease p. 3", card: "lease", part: null, page: 3, characters: [], features: "scanned, red stamp｜page of dark lines" });
  assert.deepEqual(lineParts("界面:淘宝·订单页｜弹窗｜地址未填")?.characters, []);
  // The v0.8–v0.11 form: a place, or what an image set nowhere is.
  assert.deepEqual(lineParts("深蓝雨夜｜近景，正脸"), { category: "place", name: "深蓝雨夜", card: "深蓝雨夜", part: null, page: null, characters: [], features: "近景，正脸" });
  assert.equal(lineParts("角色｜正面近景")?.category, "character");
  assert.equal(lineParts("角色｜正面近景")?.name, null);
  assert.deepEqual([lineParts("网页｜搜索结果")?.category, lineParts("文档｜第一页")?.category, lineParts("物品｜红伞")?.name, lineParts("多个地点｜九宫格")?.name], ["screen", "document", "物品", "分镜"]);
  assert.deepEqual([lineParts("web page | results")?.category, lineParts("several places | grid")?.name, lineParts("object | umbrella")?.category], ["screen", "storyboard", "other"]);
  // A colon after a word that is no category: the old form, a place.
  assert.equal(lineParts("咖啡店:外景｜白天")?.name, "咖啡店:外景");
  assert.equal(lineParts("咖啡店:外景｜白天")?.category, "place");
  assert.equal(lineParts(null), null);
  assert.equal(lineParts("  "), null);
});

test("one feature line for a run of screenshots: each image gets it, with the run", () => {
  const notes = notesOf([
    "[//]: # (cam IMG-020~IMG-023 界面:淘宝·订单页｜逐步填写地址)",
    "[//]: # (cam IMG-030～032 界面:淘宝·支付页｜输入密码前)",
    "[//]: # (cam IMG-040-IMG-041 界面:设置｜两张)",
    "[//]: # (cam IMG-050~IMG-049 界面:倒过来｜只算第一张)",
    "[//]: # (cam IMG-060~IMG-999 界面:太长｜只算第一张)",
  ].join("\n"), 4);
  assert.deepEqual([...notes.keys()], ["IMG-020", "IMG-021", "IMG-022", "IMG-023", "IMG-030", "IMG-031", "IMG-032", "IMG-040", "IMG-041", "IMG-050", "IMG-060"]);
  assert.deepEqual(notes.get("IMG-022"), { line: "界面:淘宝·订单页｜逐步填写地址", ratings: [], run: "IMG-020~IMG-023" });
  assert.equal(notes.get("IMG-031")?.run, "IMG-030~IMG-032");
  assert.equal(notes.get("IMG-041")?.run, "IMG-040~IMG-041");
  assert.deepEqual(notes.get("IMG-050"), { line: "界面:倒过来｜只算第一张", ratings: [] });
  assert.deepEqual(notes.get("IMG-060"), { line: "界面:太长｜只算第一张", ratings: [] });
  // A rating for the run goes to each; a correction of one image takes it out of the run.
  addNotes(notes, "[//]: # (cam IMG-020~IMG-021 评价：太乱)\n[//]: # (cam IMG-023 更正：界面:淘宝·确认页｜提交前)", 5);
  assert.deepEqual(notes.get("IMG-021")?.ratings, [{ turn: 5, text: "太乱" }]);
  assert.deepEqual(notes.get("IMG-023"), { line: "界面:淘宝·确认页｜提交前", ratings: [] });
  // The run stays through a copy and through what a placeholder shows.
  assert.equal(copyNotes(notes).get("IMG-022")?.run, "IMG-020~IMG-023");
  assert.equal(notesBy(notes.get("IMG-021"), 4)?.run, "IMG-020~IMG-023");
  // The user does not see run lines either.
  assert.equal(withoutRecords("[//]: # (cam IMG-020~IMG-023 界面:淘宝｜填地址)\n\n好了。"), "好了。");
  // Ids a resumed transcript numbered from its own start are mapped one by one.
  const mapped = new Map<string, Notes>();
  addNotes(mapped, "[//]: # (cam IMG-001~IMG-003 界面:设置｜三张)", 2, (id) => (id === "IMG-002" ? null : id.replace("IMG-00", "IMG-09")));
  assert.deepEqual([...mapped.keys()], ["IMG-091", "IMG-093"]);
});
