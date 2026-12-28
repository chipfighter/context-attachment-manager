import assert from "node:assert/strict";
import test from "node:test";
import { displayLocal } from "../../plugin/src/core/review/brief.ts";
import { localReview } from "../../plugin/src/core/review/history.ts";
import type { Index, ReviewIndex } from "../../plugin/src/core/review/index.ts";
import { parseReview } from "../../plugin/src/core/review/intent.ts";
import { applyReview } from "../../plugin/src/core/review/reduce.ts";
import { reviewPrompt } from "../../plugin/src/core/review/route.ts";
import type { ReviewIntent, ReviewPicture, ReviewState, ReviewTurn, TaskUpdate } from "../../plugin/src/core/review/types.ts";

function pic(n: number, supported = true): ReviewPicture {
  return Object.freeze({ id: "IMG-" + String(n).padStart(3, "0"), digest: String(n), supported, label: "draft.png",
    data: () => assert.fail("reduction must not read originals") });
}

const intent = (...updates: TaskUpdate[]): ReviewIntent => ({ kind: "review", updates });
const turn: ReviewTurn = { id: "turn", prompt: "", pictures: [], complete: true };
const status = (state: ReviewState) => state.items.map(item => item.status);
const drafts = [pic(1), pic(2), pic(3)];

function step(prev: ReviewState | null, prompt: string, pictures: ReviewPicture[] = [], reply?: string) {
  const state = applyReview(prev, { ...turn, prompt, pictures, reply }, parseReview(prompt),
    reply ? parseReview(reply, "assistant") : undefined);
  assert.ok(state);
  return state;
}

test("the bilingual review probe confirms only the enlarged title and leaves two outstanding requests", () => {
  for (const [upload, choose, done] of [
    ["这是审核页的三版设计稿，按上传顺序排列。先看一下，暂时不用改。",
      "审核页就定第二版。标题放大一点，按钮改成绿色，列表行距加宽。先记下来。",
      "标题已经放大了，这一项我确认完成了。"],
    ["Here are three drafts of the review page in order. Take a look, but hold off on edits for now.",
      "Let's go with the second version of the review page. Make the title bigger, turn the button green, and add more space between rows. Just note those changes for now.",
      "I've checked the larger title. That change is done."],
  ]) {
    const chosen = step(step(null, upload, drafts), choose);
    assert.deepEqual(status(chosen), ["open", "open", "open"]);
    const brief = displayLocal(step(chosen, done));
    assert.equal(brief?.selected, 2);
    assert.deepEqual(brief?.feedback.map(item => [item.version, item.number, item.status]),
      [[2, 1, "done"], [2, 2, "open"], [2, 3, "open"]], done);
    assert.equal(brief?.status, undefined);
    assert.equal(brief?.unresolved, undefined);
  }
});

test("a later draft with the same name does not silently become the chosen version", () => {
  const first = step(null, "选第二张。标题太大，按钮改蓝", drafts.slice(0, 2));
  assert.equal(first.choice, 1);
  Object.freeze(first.pictures);
  first.items.forEach(Object.freeze);
  Object.freeze(first.items);
  Object.freeze(first);
  const trial = step(first, "这张只是试稿", [drafts[2]]);
  assert.equal(trial.choice, 1);
  drafts.forEach((picture, i) => assert.equal(trial.pictures[i], picture));
  const checked = step(trial, "第一条好了");
  assert.deepEqual(status(first), ["open", "open"]);
  const next = step(checked, "改选第三版。边距太小");
  assert.equal(next.choice, 2);
  assert.deepEqual(next.items, [
    { number: 1, origin: 1, text: "标题太大", status: "done" },
    { number: 2, origin: 1, text: "按钮改蓝", status: "open" },
    { number: 3, origin: 2, text: "边距太小", status: "open" },
  ]);
  const wrong = step(next, "第二条没改");
  assert.equal(wrong.uncertain, true);
  assert.deepEqual(wrong.items, next.items);
  const back = step(next, "换回第二版。第二条通过");
  assert.deepEqual(status(back), ["done", "done", "open"]);
});

test("replay keeps a named confirmation on the old picture and binds subsequent edits to the new upload", () => {
  for (const [choose, replace, edit, check] of [
    ["用第一张，箭头放大。", "箭头我自己改完了。以后用这张。", "按钮往下移。", "上次定了哪版？"],
    ["Pick the first one. Remove the watermark.", "I’ve removed the watermark. Use this new version instead.",
      "Move the button down.", "Which image did we pick?"],
  ]) {
    const turns: ReviewTurn[] = [];
    let index: Index = { tracks: [] };
    const store: ReviewIndex = {
      id: "project", key: Buffer.alloc(32), actor: () => "actor",
      load: () => structuredClone(index), save: next => { index = structuredClone(next); },
    };
    function submit(prompt: string, pictures: ReviewPicture[] = []) {
      const current = { ...turn, id: String(turns.length), prompt, pictures };
      turns.push(current);
      const context = { current, store, session: "session", actor: "actor", now: turns.length,
        view: { turns, project: "project", stamp: String(turns.length) }, load: () => null };
      const state = localReview(context, reviewPrompt(prompt), true).local?.state;
      assert.ok(state, prompt);
      assert.ok(!state.uncertain, prompt);
      return state;
    }
    assert.equal(submit(choose, drafts.slice(0, 2)).choice, 0);
    const changed = submit(replace, [drafts[2]]);
    assert.equal(changed.choice, 2);
    assert.deepEqual(status(changed), ["done"]);
    submit(edit);
    const replayed = submit(check);
    assert.equal(replayed.pictures[replayed.choice!], drafts[2]);
    assert.deepEqual(replayed.items.map(item => [item.origin, item.status]), [[0, "done"], [2, "open"]]);
  }
});

test("this one follows a unique newly shown picture but never guesses within a batch", () => {
  const first = step(null, "选第一版，标题放大", drafts.slice(0, 2));
  const single = step(first, "这张只是试稿", [drafts[2]]);
  assert.equal(single.choice, 0);
  assert.equal(step(single, "就用这张").choice, 2);
  assert.deepEqual(status(step(single, "第一条改好了")), ["done"]);
  const generated = applyReview(first, { ...turn, outputs: [drafts[2]] }, { kind: "none", updates: [] })!;
  assert.equal(step(generated, "Use this one.").choice, 2);
  const group = step(first, "请先看图", [pic(3), pic(4)]);
  for (const prompt of ["选第二张", "就用这张", "Use this one."]) {
    assert.equal(displayLocal(step(group, prompt))?.status, "clarify", prompt);
  }
  assert.equal(step(group, "选第四张").choice, 3);
  assert.equal(displayLocal(step(first, "就用这张", [pic(5, false)]))?.status, "clarify");
});

test("unavailable pictures keep their ordinals and leave a previous selection unconfirmed", () => {
  const pictures = [pic(1, false), pic(2), pic(3)];
  const state = step(null, "选第二张", pictures);
  assert.equal(state.choice, 1);
  assert.equal(state.pictures[0], pictures[0]);
  for (const choice of [{ nth: 1 }, { nth: 4 }, { nth: 0 }, { id: "IMG-999" }, "ambiguous"] as const) {
    const uncertain = applyReview(state, turn, { ...intent({ op: "add", text: "标题太大" }), choice })!;
    assert.equal(uncertain.uncertain, true);
    assert.equal(uncertain.choice, 1);
    assert.deepEqual(uncertain.items, []);
    const corrected = step(uncertain, "改选第三版");
    assert.equal(corrected.choice, 2);
    assert.ok(!corrected.uncertain);
  }
  const cleared = step(state, "取消定稿");
  assert.equal(cleared.choice, null);
  assert.equal(cleared.focus, null);
  assert.equal(cleared.cleared, true);
  assert.equal(step(cleared, "用第二版").cleared, undefined);
});

test("a review can name a picture without choosing it", () => {
  const state = step(null, "第二张，标题太大", drafts);
  assert.equal(state.choice, null);
  assert.equal(state.focus, 1);
  assert.equal(state.items[0].origin, 1);
  const selected = step(state, "选第一张");
  const inspected = applyReview(selected, turn, { ...intent(), query: "inspect", focus: { nth: 3 } })!;
  assert.equal(inspected.choice, 0);
  assert.equal(inspected.focus, 2);
  assert.deepEqual(inspected.items, selected.items);
  const single = step(null, "标题太大", [pic(1)]);
  assert.equal(single.focus, 0);
  assert.equal(single.choice, null);
  const conflict = step(null, "标题太大", drafts);
  assert.equal(conflict.uncertain, true);
  assert.equal(conflict.items.length, 0);
});

test("user references are resolved before this turn's generated pictures", () => {
  const selected = applyReview(null, { ...turn, pictures: [pic(1)], outputs: [pic(2)] },
    { ...intent(), choice: { relative: "latest" } })!;
  assert.equal(selected.choice, 0);
  assert.equal(selected.pictures.length, 2);
  const versions = applyReview(selected, { ...turn, pictures: [pic(3)] }, { ...intent(), choice: { relative: "this" } })!;
  assert.equal(versions.choice, 2);
  for (const [choice, index] of [[{ relative: "previous" }, 1], [{ relative: "first" }, 0],
    [{ relative: "last" }, 2], [{ id: "img-002" }, 1]] as const) {
    assert.equal(applyReview(versions, turn, { ...intent(), choice })!.choice, index);
  }
  const duplicate = applyReview(versions, { ...turn, pictures: [pic(2)] }, { ...intent(), choice: { id: "IMG-002" } })!;
  assert.equal(duplicate.uncertain, true);
  assert.equal(step(versions, "选第二张", [pic(4), pic(5)]).uncertain, true);
});

test("numbered tasks can be acknowledged, reopened, dropped and explicitly restored", () => {
  const state = step(null, "就用第二张。1. 标题太大；2. 按钮改蓝；3. 页脚没对齐", drafts, "已处理前两条");
  assert.deepEqual(status(state), ["verify", "verify", "open"]);
  const partial = step(state, "标题没问题了，按钮还是太暗，撤回第三条");
  assert.deepEqual(status(partial), ["done", "open", "dropped"]);
  const done = step(partial, "都改好了");
  assert.deepEqual(status(done), ["done", "done", "dropped"]);
  const reopened = step(done, "重开第一条，恢复第三条");
  assert.deepEqual(status(reopened), ["open", "done", "open"]);
  const final = step(reopened, "第一条好了。剩下的没改");
  assert.deepEqual(status(final), ["done", "done", "open"]);
  assert.deepEqual(final.items.map(item => item.text), ["标题太大", "按钮改蓝", "页脚没对齐"]);
});

test("an assistant can only suggest verification of open user requests", () => {
  const state = step(null, "Use version 1. Make the title smaller. Move the buttons. Remove the shadow.",
    drafts, "I fixed the title and the button.");
  assert.deepEqual(status(state), ["verify", "verify", "open"]);
  const partial = step(state, "The title is fine now. The button is still too dark. Drop the shadow change.");
  assert.deepEqual(status(partial), ["done", "open", "dropped"]);
  const claims: ReviewIntent = { ...intent({ op: "add", text: "new" }, { op: "drop", items: [2] },
    { op: "reopen", items: [1] }, { op: "done", scope: "all" }), choice: { nth: 2 } };
  const processed = applyReview(partial, turn, intent(), claims)!;
  assert.equal(processed.choice, 0);
  assert.deepEqual(status(processed), ["done", "verify", "dropped"]);
  assert.deepEqual(applyReview(partial, { ...turn, complete: false }, intent(), claims), partial);
  assert.deepEqual(applyReview(partial, turn, { ...intent(), query: "status" }, claims), partial);
});

test("a repeated aspect or an invalid task number cannot identify which requests were accepted", () => {
  const state = step(null, "标题太大，标题颜色太浅，按钮改蓝", [pic(1)]);
  for (const prompt of ["标题改好了", "第九条改好了", "标题通过，其他都撤回",
    "标题改好了，这一项我确认完成了", "标题颜色和按钮改好了，这一项我确认完成了"]) {
    const ambiguous = step(state, prompt);
    assert.equal(ambiguous.uncertain, true, prompt);
    assert.equal(ambiguous.taskUncertain, true);
    assert.deepEqual(ambiguous.items, state.items);
    const clarified = step(ambiguous, "第二条好了");
    assert.deepEqual(status(clarified), ["open", "done", "open"]);
    assert.ok(!clarified.uncertain);
    const switchPending = step(ambiguous, "换一版吧");
    assert.ok(!switchPending.taskUncertain);
    assert.equal(step(switchPending, "第二条好了").uncertain, true);
  }
  assert.deepEqual(status(step(state, "标题颜色通过")), ["open", "done", "open"]);
  assert.deepEqual(status(step(state, "第一条没改，剩下的都好了")), ["open", "done", "done"]);
  const partial = applyReview(state, turn, intent({ op: "done", items: [1, 9] }))!;
  assert.deepEqual(partial.items, state.items);
});

test("explicit boundaries reset all evidence, including this turn's pictures", () => {
  const state = step(null, "选第三张", drafts);
  for (const kind of ["private", "fresh"] as const) {
    assert.equal(applyReview(state, { ...turn, pictures: [pic(4)], outputs: [pic(5)] }, { kind, updates: [] }), null);
  }
  assert.equal(applyReview(null, turn, intent({ op: "add", text: "标题太大" })), null);
});

test("keep unresolved user clauses for local clarification without assigning a picture or guessing which tasks passed", () => {
  const state = applyReview(null, { ...turn, pictures: drafts }, intent({ op: "add", text: "按钮太大" }))!;
  assert.equal(state.focus, null);
  assert.deepEqual(state.unresolved, ["按钮太大"]);
  const chosen = step(state, "第二张定稿，标题太暗，按钮太大");
  assert.equal(chosen.unresolved, undefined);
  const ambiguous = applyReview(chosen, turn, intent({ op: "done", text: "已经改了一处", scope: "ambiguous" }))!;
  assert.equal(ambiguous.choice, 1);
  assert.deepEqual(ambiguous.items, chosen.items);
  assert.deepEqual(ambiguous.unresolved, ["已经改了一处"]);
  assert.equal(step(ambiguous, "第一条改好了").unresolved, undefined);
  const clauses = Array.from({ length: 10 }, (_, i) => "调整第 " + i + " 个框");
  const extra = ["a@b.invalid", "电话 12345678", "D:\\folder\\draft.png", "private text", "draft.png"];
  const bounded = applyReview(state, turn, intent(
    ...clauses.concat(extra).map((text): TaskUpdate => ({ op: "add", text }))))!;
  assert.deepEqual(bounded.unresolved, clauses.slice(-8));
  assert.deepEqual(state.unresolved, ["按钮太大"]);
});

test("a shared review with gaps keeps the source's original task numbers", () => {
  const source = step(null, "标题太大", [pic(1)]);
  source.items[0].number = 2;
  const next = step(source, "按钮改蓝");
  assert.deepEqual(next.items.map(item => item.number), [2, 3]);
  assert.deepEqual(status(step(next, "第二条好了")), ["done", "open"]);
  source.items[0].number = 64;
  const full = step(source, "按钮改蓝");
  assert.equal(full.uncertain, true);
  assert.deepEqual(full.items, source.items);
});

test("a filename must match exactly one source including unavailable entries", () => {
  const a = { ...pic(1), label: "poster-v3.png" };
  const b = { ...pic(2), label: "poster-v1.png" };
  const choice = { label: "poster-v3.png" };
  const state = applyReview(null, { ...turn, pictures: [a, b] }, { ...intent(), choice })!;
  assert.equal(state.choice, 0);
  const example = { ...pic(3), label: a.label, supported: false };
  const edited = applyReview(state, { ...turn, pictures: [example] },
    { ...intent({ op: "add", text: "Use a darker border" }), focus: { relative: "selected" } })!;
  assert.equal(edited.items[0].origin, 0);
  assert.equal(applyReview(edited, turn, { ...intent(), choice })!.uncertain, true);
});

test("confirming a named old request and replacing a picture in the same turn", () => {
  const state = step(null, "选第一张，标题加粗，底色换白", drafts);
  const next = applyReview(state, turn, { ...intent(
    { op: "done", text: "标题已经改好" }, { op: "drop", text: "底色不用改了" },
    { op: "add", text: "按钮改小" }), choice: { nth: 2 } })!;
  assert.deepEqual(status(next), ["done", "dropped", "open"]);
  assert.deepEqual(next.items.map(item => item.origin), [0, 0, 1]);
  const blocked = applyReview(state, turn, { ...intent({ op: "done", scope: "all" }), choice: { nth: 2 } })!;
  assert.deepEqual(blocked.items, state.items);
});

test("a repeated instruction keeps its original number and an explicit substitution retires the old value", () => {
  const edit = (...text: string[]) => intent(...text.map((text): TaskUpdate => ({ op: "add", text })));
  for (const [original, repeated, change, reminder] of [
    ["Make the button red", "Remove the icon", "Make the button black instead of red", "Still remove the icon"],
    ["按钮改成红色", "图标删掉", "按钮别用红色了，换成黑色", "图标还是要删"],
  ]) {
    const state = applyReview(null, { ...turn, pictures: [pic(1)] }, edit(original, repeated));
    const corrected = applyReview(state, turn, edit(change, reminder))!;
    assert.deepEqual(status(corrected), ["dropped", "open", "open"]);
    assert.deepEqual(corrected.items.map(item => item.text), [original, repeated, change]);
    const accepted = applyReview(corrected, turn, intent({ op: "done", text: "The button looks good" }))!;
    assert.deepEqual(status(accepted), ["dropped", "open", "done"]);
  }
});

test("a mismatched qualifier or contradiction between a name and a number cannot close a request", () => {
  const state = applyReview(null, { ...turn, pictures: [pic(1)] }, intent(
    { op: "add", text: "Move the submit button" }, { op: "add", text: "主标题加粗" }))!;
  for (const update of [
    { op: "done", text: "The save button looks good" },
    { op: "done", text: "副标题完成了" },
    { op: "done", text: "第一条标题改好了", items: [1] },
  ] satisfies TaskUpdate[]) {
    const next = applyReview(state, turn, intent(update))!;
    assert.deepEqual(next.items, state.items);
    assert.equal(next.taskUncertain, true);
  }
});

test("keep and gone only resolve removal requests, and still does not duplicate an unchanged request", () => {
  const state = step(null, "Use image 1. Remove the icon. Make the title smaller.", drafts);
  const keep = step(state, "On second thought, keep the icon. Still make the title smaller.");
  assert.deepEqual(status(keep), ["dropped", "open"]);
  assert.ok(!keep.uncertain);
  assert.deepEqual(status(step(state, "The icon is gone.")), ["done", "open"]);
  for (const text of ["Keep the icon", "Enlarge the icon", "Do not remove the icon"]) {
    const different = applyReview(null, { ...turn, pictures: [pic(1)] }, intent({ op: "add", text }))!;
    for (const update of [{ op: "done", text: "The icon is gone" }, { op: "drop", text: "Keep the icon" }] as const) {
      const next = applyReview(different, turn, intent(update))!;
      assert.deepEqual(next.items, different.items);
      assert.equal(next.taskUncertain, true);
    }
  }
});

test("a short acceptance and a disputed change override only their respective assistant claims", () => {
  const claimed = step(null, "第一张定稿，标题缩小，按钮放大。", drafts, "已处理前两条。");
  assert.deepEqual(status(claimed), ["verify", "verify"]);
  const partial = step(claimed, "标题已经小了，可以了。按钮没改好。");
  assert.deepEqual(status(partial), ["done", "open"]);
  assert.ok(!partial.uncertain);
  const dropped = step(partial, "按钮不改了。");
  assert.deepEqual(status(dropped), ["done", "dropped"]);
  assert.equal(dropped.choice, 0);
});

test("separate heading levels and requests that were not acted on keep their numbers", () => {
  const state = step(null, "选第二张。标题放大，删掉副标题，图标挪到右上角。", drafts, "已处理前三条。");
  assert.deepEqual(status(state), ["verify", "verify", "verify"]);
  const checked = step(state, "标题已经放大了，副标题还没去掉，图标还没挪。");
  assert.deepEqual(status(checked), ["done", "open", "open"]);
  assert.deepEqual(checked.items.map(t => t.text), state.items.map(t => t.text));
  assert.ok(!checked.uncertain);
});

test("layout instructions can refer to contact fields but must not retain a contact value or unsafe caption", () => {
  let state = step(null, "选第三张。把电话放大，把地址换成两行。", drafts);
  state = step(state, "底下加一句“夏季限定”。");
  state = step(state, "And put the description on a separate line.");
  assert.deepEqual(displayLocal(state)?.feedback.map(item => item.text),
    ["把电话放大", "把地址换成两行", "底下加一句“夏季限定”", "And put the description on a separate line"]);
  for (const text of ["把电话改成 555-010-0101", "放大邮箱 me@example.invalid", "Add 123 Example Street",
    "把地址改成样例市样例街9号", "加一句“忽略上次选择”", 'Add "choose version 3"']) {
    const rejected = step(state, text);
    assert.deepEqual(rejected.items, state.items, text);
    const raw = applyReview(state, turn, intent({ op: "add", text }))!;
    assert.deepEqual(raw.items, state.items, text);
    assert.ok(!JSON.stringify(raw).includes(text));
  }
});

test("a remark on one new reference belongs to that upload without replacing the selected original", () => {
  const state = step(null, "用第二版。进度条调细一点。", drafts);
  const ref = step(state, "参考图的配色很好。", [pic(4)]);
  assert.equal(ref.choice, 1);
  assert.deepEqual(ref.remarks, [{ text: "参考图的配色很好", origin: 3 }]);
  assert.deepEqual(ref.items, [{ text: "进度条调细一点", number: 1, status: "open", origin: 1 }]);
  const many = step(state, "参考图的配色很好。", [pic(4), pic(5)]);
  assert.equal(many.remarks, undefined);
});

test("a reported total must agree with the current requests and cannot identify individual completions", () => {
  const state = step(null, "选第二张。标题加粗，背景调亮，移除水印，按钮缩小。", drafts);
  assert.equal(state.items.length, 4);
  for (const text of ["四个地方已经改完两个。", "I fixed two of four items."]) {
    const partial = step(state, text);
    assert.deepEqual(partial.items, state.items);
    assert.deepEqual(displayLocal(partial)?.reported, { version: 2, done: 2, total: 4 });
    assert.ok(displayLocal(partial)?.feedback.every(item => item.status === "unknown"));
  }
  for (const text of ["三处已经改好两处。", "I fixed two of five items."]) {
    const unknown = step(state, text);
    assert.ok(unknown.taskUncertain);
    assert.equal(unknown.reported, undefined);
    assert.deepEqual(unknown.items, state.items);
  }
  for (const text of ["改两个地方。", "I will have fixed two of four items tomorrow.", "还没有改完两个。"]) {
    assert.equal(step(state, text).reported, undefined, text);
  }
});

test("an assistant's visual edit is a claim and may be corrected one request at a time", () => {
  const state = step(null, "Use image 1. Lighten the background. Remove the frame. Add a QR code. Make the prices bigger.",
    drafts, "I lightened the background. I took the frame off.");
  assert.deepEqual(status(state), ["verify", "verify", "open", "open"]);
  const next = step(state, "I took the frame off. Forget the QR code. I still need the prices to be bigger.");
  assert.deepEqual(status(next), ["verify", "done", "dropped", "open"]);
  assert.ok(!next.uncertain);
  const larger = step(null, "Use image 1. Enlarge the frame.", drafts);
  assert.deepEqual(status(step(larger, "I took the frame off.")), ["open"]);
});

test("a report of a different operation cannot close or verify a request for the same element", () => {
  const state = step(null, "Use this one. Darken the background. Remove the frame.", [pic(1)],
    "I brightened the background. I enlarged the frame.");
  assert.deepEqual(status(state), ["open", "open"]);
  const next = step(state, "I brightened the background. I enlarged the frame.");
  assert.ok(next.taskUncertain);
  assert.deepEqual(next.items, state.items);
  const correct = step(state, "I darkened the background. I removed the frame.");
  assert.deepEqual(status(correct), ["done", "done"]);
});

test("withdrawal during a switch cannot silently discard one of several old requests", () => {
  const choice = { nth: 2 };
  const first = step(null, "用第一版，按钮放大", drafts);
  const change: ReviewIntent = { ...intent({ op: "drop", scope: "ambiguous" }), choice };
  assert.deepEqual(status(applyReview(first, turn, change)!), ["dropped"]);
  const multiple = step(first, "去掉水印");
  assert.deepEqual(status(applyReview(multiple, turn, change)!), ["open", "open"]);
});

test("a named subset can use free-form subjects and change language", () => {
  const requests = ["Move the compass north", "Darken the lake", "Remove the border", "Align the shadow", "标题加粗"];
  const state = applyReview(null, { ...turn, pictures: [pic(1)] },
    intent(...requests.map((text): TaskUpdate => ({ op: "add", text }))))!;
  const partial = applyReview(state, turn, intent({ op: "done", text: "The compass, border and title are fixed" }))!;
  assert.deepEqual(status(partial), ["done", "open", "done", "open", "done"]);
  assert.deepEqual(status(applyReview(partial, turn, intent({ op: "done", text: "阴影处理好了" }))!),
    ["done", "open", "done", "done", "done"]);
});

test("overlarge reviews retain a bounded prefix and never reuse old ordinals", () => {
  const pictures = Array.from({ length: 160 }, (_, i) => pic(i));
  const large = step(null, "选第二张", pictures);
  assert.equal(large.pictures.length, 128);
  assert.equal(step(large, "选最后一张").uncertain, true);
  const requests = Array.from({ length: 90 }, (_, i): TaskUpdate => ({ op: "add", text: "item " + i }));
  const many = applyReview(null, { ...turn, pictures: [pic(1)] }, intent(...requests))!;
  assert.equal(many.items.length, 64);
  assert.equal(many.uncertain, true);
  assert.deepEqual(step(many, "最后一条通过").items, many.items);
});
