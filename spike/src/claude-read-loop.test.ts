import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteClaudeBody } from "../../plugin/src/adapters/claude/engine.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { pdfMarker } from "../../plugin/src/core/words.ts";
import { image, pngA, pngB, text, transcript } from "./claude-fixtures.ts";
import { labelsIn, pdfFile } from "./pdf-fixtures.ts";

type Json = Record<string, any>;
const session = "11111111-2222-4333-8444-5555555555f1";
const name = "mcp__plugin_codex-attachment-manager_codex_attachment_manager__cam_view_image";
const mark = { type: "ephemeral" };

function build() {
  const t = transcript();
  t.prompt([image(pngA), image(pngB), text("look")]);
  t.assistant({ type: "tool_use", id: "read", name: "Read", input: { file_path: "C:\\w\\test.pdf" } });
  t.toolResult("read", [{ type: "document", source: {
    type: "base64", media_type: "application/pdf", data: pdfFile({ pages: 4 }).toString("base64"),
  } }]);
  t.assistant(text("done"));
  t.prompt("check");
  function read(group: string) {
    const id = "call" + t.records.length;
    const pdf = /^\d/.test(group);
    const ids = pdf ? ["PDF-001"] : [...group].map(letter => letter === "a" ? "IMG-001" : "IMG-002");
    t.assistant({ type: "tool_use", id, name, input: { ids, ...(pdf ? { pages: group } : {}) } });
    const marker = pdfMarker({ id: "PDF-001", name: "test.pdf", turn: 1, pages: null, textPages: null }, group, "en");
    t.toolResult(id, pdf ? [text(marker, { cache_control: mark })] : ids.flatMap(key => [
      text(`[Image ${key} fetched original | user upload | turn 1 | 8×8]`),
      image(key === "IMG-001" ? pngA : pngB, { cache_control: mark }),
    ]));
  }
  function send(edit?: (messages: Json[]) => void, auto = true) {
    using temp = mkdtempDisposableSync(join(tmpdir(), "cam-read-loop-"));
    const folder = join(temp.path, "projects", "D--test");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, session + ".jsonl"), t.records.map(r => JSON.stringify(r)).join("\n") + "\n");
    const dir = join(temp.path, "selection");
    writeSelection({ threadId: session, unchecked: {}, auto, autoAt: "2026-11-23T00:00:00Z" }, dir);
    const messages = structuredClone(t.records.map(r => r.message));
    edit?.(messages);
    const body = Buffer.from(JSON.stringify({ messages, tools: [{ name }] }));
    const { body: out, report } = rewriteClaudeBody(body, undefined, session, dir, temp.path, {}, null, [], "en");
    const sent: Json[] = JSON.parse(out.toString()).messages;
    const results: Json[][] = sent.flatMap(row => row.content?.[0]?.tool_use_id?.startsWith("call") ? [row.content[0].content] : []);
    return { results, report };
  }
  return { t, read, send };
}

test("Claude sends three complete image groups, folds only excess copies and keeps order and cache marks", () => {
  const { read, send, t } = build();
  for (const group of ["ab", "ab", "ab", "ab", "ab", "ba", "a"]) read(group);
  const { results, report } = send();
  const pixels = results.map(list => list.filter(b => b.type === "image").map(b => b.source.data));
  assert.deepEqual(pixels, [[pngA, pngB], [pngA, pngB], [pngA, pngB], [], [], [pngB, pngA], [pngA]]);
  assert.match(results[3][0].text, /IMG-001.*still included/);
  assert.deepEqual(results[3][1].cache_control, mark);
  assert.deepEqual(report.copies, ["IMG-001", "IMG-002", "IMG-001", "IMG-002"]);
  assert.equal(report.sentImageHashes.length, 9);
  assert.deepEqual(send().results, results);
  t.assistant(text("done"));
  t.prompt("again");
  read("ab");
  assert.equal(send().results.at(-1)![1].source.data, pngA);
});

test("Claude keeps two comparison passes and stops matching on any unverified call or result", () => {
  for (const pass of ["ab", "abc"]) {
    const { read, send } = build();
    for (const key of pass + pass + pass) read(key === "c" ? "ab" : key);
    const { results } = send();
    assert.deepEqual(results.map(group => group.some(part => part.type === "image")),
      [...pass, ...pass, ...pass].map((_, i) => i < pass.length * 2));
  }
  const { read, send } = build();
  for (let i = 0; i < 4; i++) read("ab");
  for (const edit of [
    (rows: Json[]) => { rows.at(-3)!.content[0].is_error = true; },
    (rows: Json[]) => { rows.at(-3)!.content[0].content.pop(); },
    (rows: Json[]) => { rows.at(-3)!.content[0].content[3] = image(pngA); },
    (rows: Json[]) => { rows.at(-3)!.content[0].content.push(text("other")); },
    (rows: Json[]) => { rows.at(-3)!.content[0].content[0].text += "\nother"; },
    (rows: Json[]) => { rows.at(-4)!.content[0].name = "other"; },
    (rows: Json[]) => { rows.at(-4)!.content[0].input.ids.reverse(); },
    (rows: Json[]) => { rows.at(-4)!.content[0].id = rows.at(-2)!.content[0].id; },
    (rows: Json[]) => { rows.splice(-3, 1); },
    (rows: Json[]) => { rows.splice(-2, 0, { role: "user", content: [image(pngA)] }); },
  ]) assert.equal(send(edit).results.at(-1)![3].source.data, pngB);
});

test("Claude keeps actual PDF pages, distinguishes page selections and replays one turn independently", () => {
  const { t, read, send } = build();
  for (const group of ["1", "2", "1", "2", "1", "2", "3"]) read(group);
  for (const auto of [true, false]) {
    const { results, report } = send(undefined, auto);
    assert.deepEqual(results.map(parts => parts[1] ? labelsIn(Buffer.from(parts[1].source.data, "base64")) : []),
      [["PAGE-1"], ["PAGE-2"], ["PAGE-1"], ["PAGE-2"], [], [], ["PAGE-3"]]);
    assert.deepEqual(results[4][0].cache_control, mark);
    assert.match(results[4][0].text, /PDF-001.*still included/);
    assert.deepEqual(report.pdfs.fetched.map((f: Json) => f.pages), [[1], [2], [1], [2], [3]]);
  }
  const missing = send(rows => { rows.at(-9)!.content[0].content = [text("unavailable")]; });
  assert.equal(missing.results[4][1].type, "document");
  t.assistant(text("done"));
  t.prompt("page 1?");
  read("1");
  const { results } = send();
  assert.deepEqual(labelsIn(Buffer.from(results.at(-1)![1].source.data, "base64")), ["PAGE-1"]);
  assert.equal(results[4].length, 1);
});
