import assert from "node:assert/strict";
import { test } from "node:test";
import { buildClaudeIndex } from "../plugin/src/adapters/claude/claude-index.ts";
import { findRequestImages, requestHistory, rewriteMessages } from "../plugin/src/adapters/claude/claude-rewrite.ts";
import { claudeImageSizes, prepareClaudeImageSizes, promptPending } from "../plugin/src/adapters/claude/engine.ts";
import { autoChoice } from "../plugin/src/core/session.ts";

const summary = "Earlier work on the first scene";
const same = "QUJDRA==";
const photo = (data = same) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
const text = text => ({ type: "text", text });
const user = (uuid, content) => ({ uuid, type: "user", message: { role: "user", content } });
const answer = (uuid, body) => ({ uuid, type: "assistant", message: { role: "assistant", content: [text(body)] } });
const first = user("old", [text("Use the foreground"), photo()]);
const prior = answer("prior", "[//]: # (cam IMG-001 rated: reject foreground)");
const cut = { uuid: "cut", type: "system", subtype: "compact_boundary" };
const saved = { ...user("summary", summary), isCompactSummary: true };
const ready = answer("ready", "Ready");
const next = user("new", [text("Keep the background"), photo()]);
const chain = [first, prior, cut, saved, ready];
const build = rows => buildClaudeIndex("synthetic", rows, null, { chain: rows });
const prompt = [saved.message, ready.message, next.message];

test("a late paste after a matched summary cannot inherit the old image's omission, note or statistics", () => {
  const before = build(chain);
  assert.equal(before.notes.get("IMG-001")?.ratings[0]?.text, "reject foreground");
  const current = before.turns + Number(promptPending(prompt, before));
  assert.equal(current, 2);
  const { leaveOut } = autoChoice(before, current, {}, true);
  assert.ok(leaveOut.has("old#0"));
  const rewritten = rewriteMessages(prompt, before, leaveOut, () => null, { auto: { currentTurn: current }, features: true });
  assert.equal(rewritten.report.late, 1);
  assert.equal(rewritten.report.replaced.length, 0);
  assert.deepEqual(rewritten.messages, prompt);
  assert.equal(findRequestImages(prompt, before)[0].key, null);
  const resolve = prepareClaudeImageSizes(prompt);
  assert.deepEqual(resolve(before), {});
  assert.deepEqual(claudeImageSizes(prompt, before), {});

  const after = build([...chain, next]);
  assert.equal(findRequestImages(prompt, after)[0].key, "new#0");
  assert.deepEqual(resolve(after), { "new#0": same.length });
  assert.deepEqual(resolve(before), {});
  const sent = rewriteMessages(prompt, after, leaveOut, () => null, { auto: { currentTurn: current }, features: true });
  const content = sent.messages.find(m => m.content?.some?.(p => p.type === "image")).content;
  assert.match(content.find(b => b.text?.includes("IMG-")).text, /IMG-002/);
  assert.deepEqual(content.at(-1), photo());
  assert.doesNotMatch(JSON.stringify(sent.messages), /reject foreground/);
});

test("a merged summary and paste respect the same cutoff for delivery and delayed statistics", () => {
  const index = build(chain);
  const merged = [{ role: "system", content: "setup" },
    { role: "user", content: [text(summary), text("Different use"), photo()] }];
  assert.equal(requestHistory(merged, index).summary, 1);
  assert.equal(findRequestImages(merged, index)[0].key, null);
  assert.deepEqual(claudeImageSizes(merged, index), {});
  const later = build([...chain, next]);
  assert.equal(findRequestImages(merged, later)[0].key, "new#0");
  assert.deepEqual(claudeImageSizes(merged, later), { "new#0": same.length });
});

test("a retry before compaction still finds the old paste even when a later paste is identical", () => {
  const index = build([...chain, next, answer("final", "OK")]);
  const retry = [first.message];
  assert.equal(requestHistory(retry, index).retryThrough, 0);
  assert.equal(findRequestImages(retry, index)[0].key, "old#0");
  assert.deepEqual(claudeImageSizes(retry, index), { "old#0": same.length });
  const replay = [...retry, prior.message, { role: "user", content: summary }];
  assert.equal(requestHistory(replay, index).summary, null);
});

test("a restored pinned image does not take the identity of a new paste during cache placement", () => {
  const index = build([...chain, next]);
  const restored = photo();
  const edited = [{ role: "user", content: [text(summary), restored] }, ...prompt.slice(1)];
  const refs = findRequestImages(edited, index, requestHistory(prompt, index), new Map([[restored, "old#0"]]));
  assert.deepEqual(refs.map(r => r.key), ["old#0", "new#0"]);
  assert.equal(refs[0].block, restored);
  assert.equal(refs[1].block, next.message.content[1]);
});
