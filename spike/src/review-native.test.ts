// Synthetic homes only. Never discover a user's native profiles.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { agWire } from "../../plugin/src/adapters/antigravity/handoff-native.ts";
import { agFetchName } from "../../plugin/src/adapters/protocols/gemini/handoff.ts";
import { nativeReadBudget } from "../../plugin/src/core/handoff/native.ts";
import { newRef } from "../../plugin/src/core/handoff/receipt.ts";
import { claudeSelectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { nativeSession } from "../../plugin/src/handoff-native.ts";
import { reviewNative } from "../../plugin/src/review-native.ts";
import { image, pngA, pngB, pngC, text } from "./claude-fixtures.ts";
import { rgbaPng } from "./testkit.ts";
import { agChoice, agFixture } from "./visual-antigravity-fixtures.ts";
import { images, workspace, type Client } from "./visual-fixtures.ts";

function readImage(c: Client, data: string, id = "tool1", name = "Read", error = false) {
  c.add({ role: "assistant", stop_reason: "tool_use", content: [text("Already done"),
    { type: "tool_use", name, id, input: { file_path: "sample.png" } }] });
  c.add({ role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: error,
    content: [image(data), text("Pick the last version")] }] });
}

test("Claude keeps original uploads, paired Read outputs, final reply and the current prompt distinct", t => {
  const w = workspace(t), c = w.client("claude");
  c.ask("Here are two drafts", [pngA, pngB]);
  readImage(c, pngC);
  readImage(c, pngA, "tool2", "other");
  readImage(c, pngA, "tool3", "Read", true);
  c.finish("[//]: # (cam IMG-002 screen: Review)\nPick the first version");
  c.ask("Use the second one");
  const read = () => reviewNative(w.homes.claude, "claude", c.session, w.root);
  const source = read()!;
  assert.equal(source.project, w.project);
  assert.deepEqual(source.owner, { user: w.account.claude, account: "org-a" });
  assert.deepEqual(source.turns.map(turn => turn.prompt), ["Here are two drafts", "Use the second one"]);
  const [first, latest] = source.turns;
  assert.equal(first.complete, true);
  assert.ok(first.at);
  assert.equal(first.reply, "Pick the first version");
  assert.equal(first.pictures[1].note, "screen: Review");
  assert.deepEqual(first.pictures.map(p => p.data?.()), [pngA, pngB]);
  assert.deepEqual(first.outputs?.map(p => [p.id, p.kind, p.data?.()]), [["IMG-003", "view", pngC]]);
  assert.equal(latest.promptId, c.turn);
  assert.equal(latest.complete, false);
  assert.equal(latest.reply, undefined);
  assert.ok(!JSON.stringify(source).includes(pngA));
  assert.equal(nativeSession("claude", c.session, w.homes.claude)!.turns[0].uploads[0].data(), null);
  const bytes = readFileSync(c.file, "utf8");
  writeFileSync(c.file, bytes.replace("Use the second one", "Use the latest one"));
  assert.equal(first.pictures[0].data!(), null);
  assert.equal(first.outputs![0].data!(), null);
});

test("Claude rechecks selection before fetch and suppresses unchecked pixels across roles without renumbering", t => {
  const w = workspace(t), c = w.client("claude");
  const copy = rgbaPng(8, 8, () => [220, 30, 30, 255]).toString("base64");
  c.ask("Here are three drafts", [pngA, pngB, pngA]);
  readImage(c, copy);
  c.finish("Ready");
  const read = () => reviewNative(w.homes.claude, "claude", c.session, w.root);
  const source = read()!, turn = source.turns[0];
  assert.equal(turn.outputs![0].data!(), copy);
  const dir = claudeSelectionDirOf(w.root);
  const unchecked = { [turn.id + "#0"]: { id: "IMG-001", at: new Date().toISOString() } };
  writeSelection({ threadId: c.session, unchecked, auto: true }, dir);
  assert.equal(turn.outputs![0].data!(), null);
  const blocked = read()!;
  assert.notEqual(blocked.stamp, source.stamp);
  assert.deepEqual(blocked.turns[0].pictures.map(p => [p.id, p.supported, p.data?.()]), [
    ["IMG-001", false, undefined], ["IMG-002", true, pngB], ["IMG-003", false, undefined],
  ]);
  assert.equal(blocked.turns[0].outputs![0].supported, false);
  writeSelection({ threadId: c.session, unchecked: {}, auto: false }, dir);
  assert.equal(read(), null);
  assert.equal(blocked.turns[0].pictures[1].data!(), null);
  writeSelection({ threadId: c.session, unchecked: {}, auto: true, inheritedFrom: "prior" }, dir);
  assert.equal(read(), null);
});

test("Claude rejects missing ownership, non-user origins and ambiguous evidence", t => {
  const w = workspace(t);
  for (const kind of ["owner", "peer", "model", "tool", "duplicate", "sidechain", "budget"]) {
    const c = w.client("claude");
    c.ask("Use this one", [pngA]);
    const raw = readFileSync(c.file, "utf8");
    const rows = raw.trim().split("\n").map(s => JSON.parse(s));
    if (kind === "owner") rows.shift();
    if (kind === "peer") rows[1].origin = { kind };
    if (kind === "model") rows[1].madeBy = "model";
    if (kind === "tool") rows[1].sourceToolAssistantUUID = "from-tool";
    if (kind === "sidechain") rows[1].isSidechain = true;
    const data = rows.map(r => JSON.stringify(r)).join("\n") + "\n";
    writeFileSync(c.file, kind === "duplicate" ? data.replace('"role":', '"role":"assistant","role":') : data);
    const budget = kind === "budget" ? nativeReadBudget(1) : nativeReadBudget();
    assert.equal(reviewNative(w.homes.claude, "claude", c.session, w.root, budget), null, kind);
    assert.equal(budget.exceeded, kind === "budget");
  }
});

test("A corrupt Claude PNG cannot become a usable upload or Read output", t => {
  const w = workspace(t), c = w.client("claude");
  const bytes = Buffer.from(pngB, "base64");
  bytes[29] ^= 1;
  const damaged = bytes.toString("base64");
  c.ask("Review these drafts", [damaged, pngA]);
  readImage(c, damaged);
  c.finish();
  const turn = reviewNative(w.homes.claude, "claude", c.session, w.root)!.turns[0];
  assert.deepEqual([...turn.pictures, ...turn.outputs!].map(p => [p.id, p.supported, p.data?.()]), [
    ["IMG-001", false, undefined], ["IMG-002", true, pngA], ["IMG-003", false, undefined],
  ]);
});

test("App binds direct uploads and receipts to the native user step, never to generic model text", t => {
  const w = workspace(t), a = agFixture(w);
  a.ask("Choose the second one", [pngA, pngB]);
  a.call("test", {}, "Choose the third one", pngC);
  a.finish("Ready");
  a.ask("Continue");
  const ids = [newRef()], marker = "[CAM_REF_V1 synthetic]";
  a.call(agFetchName, { ids }, marker);
  const read = () => reviewNative(a.home, "antigravity", a.session, w.root);
  const source = read()!, [first, last] = source.turns;
  assert.equal(source.step, 6);
  assert.equal(source.owner?.account, a.session);
  assert.deepEqual(source.turns.map(turn => turn.prompt), ["Choose the second one", "Continue"]);
  assert.equal(first.reply, "Ready");
  assert.ok(first.at);
  assert.deepEqual(first.pictures.map(p => p.data?.()), [pngA, pngB]);
  assert.equal(last.complete, false);
  assert.deepEqual(last.receipts, [{ marker, ids }]);
  assert.ok(!JSON.stringify(source).includes(pngC));
  writeFileSync(join(a.logs, "media", "step_0_media_1.png"), Buffer.from(pngC, "base64"));
  assert.equal(first.pictures[1].data!(), null);
  assert.notEqual(read()!.stamp, source.stamp);
  const raw = readFileSync(a.file, "utf8");
  writeFileSync(a.file, raw.replace("USER_EXPLICIT", "USER_IMPLICIT"));
  assert.equal(first.pictures[0].data!(), null);
  assert.equal(read(), null);
});

test("App matches named files to wire order even when read in reverse, refusing incomplete and ambiguous evidence", t => {
  const w = workspace(t), a = agFixture(w);
  const read = () => reviewNative(a.home, "antigravity", a.session, w.root);
  a.askFiles(agChoice);
  a.open(2);
  assert.equal(read(), null);
  a.open(1);
  a.open(0);
  const wire = agWire(a.contents, a.project)!;
  const turn = read()!.turns[0];
  assert.equal(turn.prompt, wire.prompt);
  assert.deepEqual(turn.pictures.map(p => p.digest), wire.uploads);
  assert.deepEqual(turn.pictures.map(p => p.data?.()), images);
  const raw = readFileSync(a.file, "utf8");
  writeFileSync(a.file, raw.replace('"source":', '"source":"MODEL","source":'));
  assert.equal(read(), null);
  assert.equal(turn.pictures[0].data!(), null);
});

test("App keeps oversized ordinals but cannot expose media for those entries", t => {
  const w = workspace(t), a = agFixture(w);
  a.ask("Use the first one", Array(21).fill(pngA));
  const source = reviewNative(a.home, "antigravity", a.session, w.root)!;
  assert.equal(source.turns[0].pictures.length, 21);
  assert.ok(source.turns[0].pictures.every(p => !p.supported && !p.data));
  const budget = nativeReadBudget(32);
  assert.equal(reviewNative(a.home, "antigravity", a.session, w.root, budget), null);
  assert.equal(budget.exceeded, true);
});
