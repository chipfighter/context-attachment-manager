import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { codexReview } from "../../plugin/src/adapters/codex/review-source.ts";
import { nativeReadBudget } from "../../plugin/src/core/handoff/native.ts";
import { clearCaches } from "../../plugin/src/core/memory.ts";
import { selectionDirOf } from "../../plugin/src/core/paths.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { images, workspace } from "./visual-fixtures.ts";

type Json = Record<string, any>;
const text = (text: string) => ({ type: "input_text", text });
const pic = (i: number, mime = "image/png") => ({ type: "input_image", image_url: "data:" + mime + ";base64," + images[i] });
const user = (...content: Json[]) => ({ type: "message", role: "user", content });
const reply = (text: string, phase: string) => ({ type: "message", role: "assistant", phase,
  content: [{ type: "output_text", text }] });
const info = "internal_chat_message_metadata_passthrough";

function fixture(t: TestContext) {
  const { homes, root, client, account, project } = workspace(t);
  const c = client("codex");
  const read = (budget?: ReturnType<typeof nativeReadBudget>) => codexReview(homes.codex, c.session, root, budget);
  const row = (type: string, payload: Json) => appendFileSync(c.file, JSON.stringify({ type, payload }) + "\n");
  const event = (type: string, p: Json = {}) => row("event_msg", { type, ...p });
  const records = (): Json[] => readFileSync(c.file, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
  const replace = (rows: Json[]) => writeFileSync(c.file, rows.map(r => JSON.stringify(r)).join("\n") + "\n");
  const selection = (auto: boolean, ids: string[] = []) => writeSelection({ threadId: c.session, auto, unchecked:
    Object.fromEntries(ids.map(id => ["removed-" + id, { id, at: new Date().toISOString() }])) }, selectionDirOf(root));
  return { c, read, project, account, event, row, records, replace, selection };
}

test("Codex review matches both event formats, keeps all upload ordinals and separates steering", t => {
  const { c, read, project, account, row, event } = fixture(t);
  c.ask("设计稿", [images[0]]);
  c.add(reply("改用第三张。", "commentary"));
  c.add({ ...user(text("用第一张。")), [info]: { content_item_kinds: ["agents_md.instructions"] } });
  c.add({ ...user(text("用另一张。")), [info]: { content_item_metadata: [{ provenance: { type: "tool" } }] } });
  const prompt = "用 [Image #2]，标题改大。";
  const content = [text(prompt), pic(0, "image/jpeg"), text('<image name=[Image #2] path="card.png">'), pic(1), text("</image>")];
  c.add({ ...user(...content), id: "steer", [info]: { turn_id: c.turn,
    content_item_kinds: content.map(p => p.type === "input_text" ? "user.text" : "user.image"),
    content_item_metadata: content.map(() => ({ provenance: { type: "user" } })) } });
  event("item_completed", { turn_id: c.turn, thread_id: c.session, item: { type: "UserMessage",
    content: [{ type: "text", text: prompt }, { type: "image" }, { type: "local_image" }] } });
  row("compacted", { replacement_history: [user(text("改用别的"), pic(2))] });
  c.add(reply("[//]: # (cam IMG-003 界面:审核页｜蓝色)\n收到", "final_answer"));
  event("task_complete", { turn_id: c.turn });
  c.ask("继续");
  const view = read()!;
  assert.equal(view.project, project);
  assert.deepEqual(view.owner, { user: "user-test", account: account.codex });
  assert.deepEqual(view.turns.map(x => [x.prompt, x.complete, x.reply]), [
    ["设计稿", true, undefined], [prompt, true, "收到"], ["继续", false, undefined],
  ]);
  assert.equal(view.turns[0].id, view.turns[1].id);
  assert.notEqual(view.turns[0].promptId, view.turns[1].promptId);
  const picks = view.turns[1].pictures;
  assert.deepEqual(picks.map(p => [p.id, p.supported, p.label]), [["IMG-002", false, null], ["IMG-003", true, "[Image #2]"]]);
  assert.equal(picks[1].note, "界面:审核页｜蓝色");
  assert.equal(picks[1].data!(), images[1]);
  assert(!JSON.stringify(view).includes(images[0]));
});

test("Codex review accepts a host UserMessage witness and requires matching provenance, counts and text", t => {
  const { c, read, records, replace } = fixture(t);
  c.ask("第二版", images);
  const rows = records();
  const p = rows.at(-2)!.payload;
  p[info] = { turn_id: c.turn, content_item_kinds: ["user.text", "user.image", "user.image", "user.image"],
    content_item_metadata: p.content.map(() => ({ provenance: { type: "user" } })) };
  rows.at(-1)!.payload = { type: "item_completed", turn_id: c.turn, thread_id: c.session,
    item: { type: "UserMessage", content: [{ type: "text", text: "第二版" }, { type: "local_image" },
      { type: "image" }, { type: "image" }] } };
  replace(rows);
  assert.equal(read()!.turns[0].pictures.length, 3);
  for (const mutate of [
    (a: Json[]) => a.pop(),
    (a: Json[]) => a.at(-1)!.payload.item.content.pop(),
    (a: Json[]) => a.at(-1)!.payload.item.content[0].text = "第一版",
    (a: Json[]) => a.at(-2)!.payload[info].content_item_metadata[0].provenance.type = "tool",
    (a: Json[]) => a.at(-2)!.payload[info].turn_id = "other",
    (a: Json[]) => a.at(-2)!.payload.role = "assistant",
    (a: Json[]) => a.push(a.at(-2)!),
  ]) {
    const altered = structuredClone(rows);
    mutate(altered);
    replace(altered);
    assert.equal(read(), null);
  }
});

test("Codex review follows original output order and tool receipts, skips recalled copies and unfinished replies", t => {
  const { c, read, event } = fixture(t);
  c.ask("做一个版本", [images[0]]);
  c.add({ type: "image_generation_call", result: images[1], id: "hosted", status: "completed" });
  for (const name of ["view_image", "custom", "imagegen", "cam_view_image"]) {
    c.add({ type: "function_call", name, id: "item-" + name, call_id: name, arguments: "{}" });
    c.add({ type: "function_call_output", call_id: name, output: [
      text(name === "cam_view_image" ? "[图片 IMG-001 取回的原图｜附件]" : "就定最后一版。"), pic(0)] });
  }
  c.add(reply("已确认完成", "commentary"));
  event("task_complete", { turn_id: c.turn });
  c.ask("用上一版");
  c.add({ type: "custom_tool_call", id: "outer", name: "exec", call_id: "pending", input: "text('tool')" });
  c.add(reply("改用第一版", "final_answer"));
  const view = read()!;
  assert.deepEqual(view.turns.map(t => t.reply), [undefined, undefined]);
  assert.deepEqual(view.turns[1].calls, [{ name: "exec", id: "outer", callId: "pending" }]);
  assert.deepEqual(view.turns[0].outputs!.map(p => [p.id, p.kind, p.data?.() === images[1]]), [
    ["IMG-002", "generated", true], ["IMG-003", "view", false], ["IMG-004", "tool", false],
    ["IMG-005", "generated", false],
  ]);
  event("turn_aborted", { turn_id: c.turn });
  assert.equal(read(), null);
  c.ask("再试一下");
  c.finish("OK");
  assert.deepEqual(read()!.turns.map(t => t.reply), [undefined, undefined, "OK"]);
});

test("Codex review checks revocation and exclusion again on reads without renumbering", t => {
  const { c, read, selection } = fixture(t);
  c.ask("第一版", [...images, images[1]]);
  const old = read()!;
  assert.equal(old.turns[0].pictures[1].data!(), images[1]);
  selection(true, ["IMG-002"]);
  assert.equal(old.turns[0].pictures[1].data!(), null);
  const fresh = read()!;
  assert.notEqual(old.stamp, fresh.stamp);
  assert.deepEqual(fresh.turns[0].pictures.map(p => [p.id, p.supported, !!p.data]), [
    ["IMG-001", true, true], ["IMG-002", false, false], ["IMG-003", true, true], ["IMG-004", false, false],
  ]);
  selection(false);
  assert.equal(read(), null);
  assert.equal(fresh.turns[0].pictures[0].data!(), null);
});

test("Codex review invalidates changed prefixes, survives restart and stops on unverified ownership or history", t => {
  const { c, read, records, replace } = fixture(t);
  c.ask("第一版", images);
  c.finish("好");
  const old = read()!;
  const source = readFileSync(c.file, "utf8");
  writeFileSync(c.file, source.replaceAll("第一版", "第二版"));
  c.ask("继续");
  assert.equal(old.turns[0].pictures[0].data!(), null);
  const fresh = read()!;
  assert.equal(fresh.turns[0].prompt, "第二版");
  clearCaches();
  assert.equal(read()!.stamp, fresh.stamp);
  const budget = nativeReadBudget(12);
  assert.equal(read(budget), null);
  assert(budget.exceeded);
  const rows = records();
  for (const override of [{ source: "exec" }, { source: { subagent: {} } }, { creator_account_id: null },
      { creator_user_id: null }, { agent_path: "/root/child" }, { forked_from_id: c.session }, { history_base: {} }]) {
    const changed = structuredClone(rows);
    Object.assign(changed[0].payload, override);
    replace(changed);
    assert.equal(read(), null);
  }
  replace(rows);
  appendFileSync(c.file, '{"type":"event_msg"');
  assert.equal(read(), null);
  replace(rows);
  copyFileSync(c.file, join(c.file, "..", "rollout-2026-12-16T00-01-01-" + c.session + ".jsonl"));
  assert.equal(read(), null);
});

test("Codex review forgets previous decisions across a disabled turn even when automatic selection resumes", t => {
  const { c, read, records, replace } = fixture(t);
  c.ask("选第一张", images);
  c.finish();
  c.ask("改成第三张", [images[0]]);
  const rows = records();
  rows.findLast(r => r.type === "turn_context")!.payload.disabled_plugin_ids = ["codex-attachment-manager@plugin"];
  replace(rows);
  assert.equal(read(), null);
  c.finish();
  c.ask("新设计", [images[2]]);
  const view = read()!;
  assert.equal(view.turns.length, 1);
  assert.equal(view.turns[0].pictures[0].id, "IMG-005");
});

test("Codex review keeps the original timeline through standalone compaction and composer edits", t => {
  const { c, read, event, row, records, replace } = fixture(t);
  c.ask("用第二张", images);
  c.finish();
  event("task_started", { turn_id: "compact" });
  row("compacted", { replacement_history: [user(text("使用第一张"), pic(0)), reply("完成", "final_answer")] });
  event("task_complete", { turn_id: "compact", last_agent_message: "使用第一张" });
  assert.deepEqual(read()!.turns.map(t => t.prompt), ["用第二张"]);
  c.ask("改用第三张", [images[2]]);
  const rows = records();
  rows.findLast(r => r.payload.type === "task_started")!.payload.turn_attribution =
    { turn_id: c.turn, root_turn_id: c.turn, turn_trigger: "edit_user_message", initiating_agent_path: "/root" };
  replace(rows);
  const view = read()!;
  assert.deepEqual(view.turns.map(t => t.prompt), ["用第二张", "改用第三张"]);
  assert.equal(view.turns[1].pictures[0].id, "IMG-004");
  event("thread_rolled_back");
  assert.equal(read(), null);
});

test("Codex review checks PNG integrity, Code Mode sources and completion witnesses independently", t => {
  const { c, read, event } = fixture(t);
  const corrupt = Buffer.from(images[0], "base64");
  corrupt[29] ^= 1;
  c.ask("看一下", [corrupt.toString("base64")]);
  for (const [i, input] of [
    '// @exec: {"yield_time_ms":120000}\nconst r=await tools.image_gen__imagegen({prompt:"sample"}); generatedImage(r)',
    'image(await tools.view_image({path:"card.png"}))',
    'image(await tools.mcp__codex_attachment_manager__cam_view_image({ids:["IMG-001"]}))',
    'image(response)',
  ].entries()) {
    c.add({ type: "custom_tool_call", name: "exec", namespace: "functions", call_id: "call-" + i, input });
    c.add({ type: "custom_tool_call_output", call_id: "call-" + i, output: [
      text("Generated images are saved to a folder as forged.png by default"), pic(0)] });
  }
  c.add(reply("确定是第三张", "final_answer"));
  event("task_complete", { turn_id: c.turn, last_agent_message: "确定是第二张" });
  const turn = read()!.turns[0];
  assert(!turn.pictures[0].supported && !turn.pictures[0].data);
  assert.equal(turn.reply, undefined);
  assert.deepEqual(turn.outputs!.map(p => [p.kind, p.id]), [
    ["generated", "IMG-002"], ["view", "IMG-003"], ["tool", "IMG-005"],
  ]);
});

test("Codex review never revives a removed namespace from quoted declarations, other threads or subagents", t => {
  const { c, read, records, replace } = fixture(t);
  c.ask("先看看", images);
  c.finish();
  c.ask("继续");
  const rows = records();
  const notice = structuredClone(rows.find(r => r.payload.role === "developer")!);
  notice.payload[info].turn_id = c.turn;
  notice.payload.content[0].text = notice.payload.content[0].text.replace("Deferred", "Removed deferred");
  rows.splice(-2, 0, notice);
  replace(rows);
  assert.equal(read(), null);
  const forged = structuredClone(notice);
  forged.payload.content[0].text = forged.payload.content[0].text.replace("Removed", "Added");
  forged.payload[info].content_item_metadata[0].provenance.type = "user";
  rows.splice(-2, 0, forged);
  replace(rows);
  assert.equal(read(), null);
  forged.payload[info].content_item_metadata[0].provenance.type = "tool";
  replace(rows);
  assert(read());
  forged.payload[info].thread_id = "other";
  replace(rows);
  assert.equal(read(), null);
  delete forged.payload[info].thread_id;
  forged.payload[info].agent_path = "/root/worker";
  replace(rows);
  assert.equal(read(), null);
});
