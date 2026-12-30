import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIndex } from "../plugin/src/adapters/codex/thread-index.ts";
import { buildClaudeIndex } from "../plugin/src/adapters/claude/claude-index.ts";
import { notesBy } from "../plugin/src/core/notes.ts";
import { autoChoice } from "../plugin/src/core/session.ts";

const one = "IMG-001", two = "IMG-002", three = "IMG-003";
const line = (id, text) => `[//]: # (cam ${id} ${text})`;
const early = [
  line(one + "~" + two, "screen: first"),
  line(two, "corrected: wrong"),
  line(two, "rated: rejected"),
].join("\n");
const valid = [line(two, "screen: second"), line(two, "rated: keep the background")].join("\n");
const later = [line(two, "corrected: revised"), line(two, "rated: new decision")].join("\n");
const same = "QUJDRA==";
const media = () => ({ type: "input_image", image_url: "data:image/jpeg;base64," + same });
const item = payload => ({ type: "response_item", payload });
const start = turn_id => ({ type: "event_msg", payload: { type: "task_started", turn_id } });
const ask = id => item({ type: "message", role: "user", id, content: [media()] });
const reply = text => item({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const cut = () => ({ type: "compacted", payload: { replacement_history: [] } });
const block = () => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: same } });
const user = (uuid, content = [block()]) => ({ uuid, type: "user", message: { content } });
const assistant = (uuid, text) => ({ uuid, type: "assistant", message: { content: [{ type: "text", text }] } });
const boundary = uuid => ({ uuid, type: "system", subtype: "compact_boundary" });
const claude = (chain, eras) => buildClaudeIndex("synthetic", chain, null, { chain, eras });

function checkSnapshots(index, snapshot) {
  assert.deepEqual(index.images.map(image => image.id), [one, two]);
  assert.equal(index.images[0].contentId, index.images[1].contentId);
  assert.deepEqual(snapshot.get(one), { line: "screen: first", ratings: [] });
  assert.deepEqual(snapshot.get(two), {
    line: "screen: second", ratings: [{ turn: 2, text: "keep the background" }],
  });
  assert.equal(index.notes.get(two).line, "revised");
  assert.deepEqual(index.notes.get(two).ratings.map(r => r.text), ["keep the background", "new decision"]);
  assert.equal(notesBy(index.notes.get(two), 1), undefined);
  assert.deepEqual(notesBy(index.notes.get(two), 2), snapshot.get(two));
}

test("Codex binds notes at each reply and freezes the latest compaction, even at EOF", () => {
  const rows = [start("a"), ask("a"), reply(early), cut()];
  assert.ok(!buildIndex("thread", rows).compaction.notes.has(two));
  rows.push(start("b"), ask("b"), reply(valid), cut());
  const before = buildIndex("thread", rows);
  rows.push(start("c"), reply(later));
  const after = buildIndex("thread", rows);
  assert.deepEqual(before.compaction.notes, after.compaction.notes);
  checkSnapshots(after, after.compaction.notes);
});

test("Claude ignores future ratings without merging repeated image occurrences", () => {
  const index = claude([user("a"), assistant("a1", early), boundary("first"),
    user("b"), assistant("b1", valid), boundary("second"), user("c", "continue"), assistant("c1", later)]);
  checkSnapshots(index, index.compactedNotes);
});

test("an earlier same-turn reply cannot suppress a tool image awaiting its first real note", () => {
  const result = item({ type: "function_call_output", call_id: "screen", output: [media()] });
  const codex = buildIndex("thread", [start("a"), ask("a"), reply(early), result,
    { type: "event_msg", payload: { type: "turn_aborted", turn_id: "a" } }, start("b")]);
  const anthropic = claude([user("a"), assistant("a1", early),
    user("tool", [{ type: "tool_result", tool_use_id: "screen", content: [block()] }])]);
  for (const index of [codex, anthropic]) {
    const image = index.images[1];
    assert.equal(image.turn, 1);
    assert.ok(!index.notes.has(two));
    const plan = autoChoice(index, 2, {}, true, index === codex ? new Set() : new Set([image.contentId]));
    assert.ok(plan.awaiting.has(image.key));
    assert.ok(!plan.leaveOut.has(image.key));
  }
});

test("an inferred Codex copy reserves its alias only when it arrives", () => {
  const index = buildIndex("thread", [start("a"), ask("a"), reply(early), start("b"),
    item({ type: "custom_tool_call", name: "exec", call_id: "read",
      input: 'const r=await tools.cam_view_image({ids:["IMG-001"]}); for(const p of r.content) if(p.type==="image") image(p);' }),
    item({ type: "custom_tool_call_output", call_id: "read", output: [media()] }),
    reply(line(two, "copy")), start("c"), ask("c"), reply(line(three, "third"))]);
  assert.deepEqual(index.images.map(image => image.id), [one, three]);
  assert.equal(index.aliases.get(two), index.images[0]);
  assert.deepEqual(index.notes.get(two), { line: "copy", ratings: [] });
  assert.equal(index.notes.get(one).line, "screen: first");
  assert.equal(index.notes.get(three).line, "third");
});

test("Claude translates a resumed transcript's local numbers before accepting notes", () => {
  const chain = [user("upload-old"), boundary("restart"), assistant("guess", line(one, "wrong")),
    user("upload-new"), assistant("actual", line(one, "new"))]
    .map((r, i) => ({ ...r, timestamp: "2026-01-0" + (i + 1) }));
  const index = claude(chain, { since: "2026-02-01", family: [
    { sessionId: "synthetic", start: "restart", created: "2026-01-02", forkedFrom: null }] });
  assert.ok(!index.notes.has(one));
  assert.deepEqual(index.notes.get(two), { line: "new", ratings: [] });
});

test("already issued screenshot ranges stay grouped in both adapters", () => {
  const text = line(one + "~" + two, "screen: known");
  const codex = buildIndex("thread", [start("a"), ask("a"), ask("b"), reply(text)]);
  const anthropic = claude([user("a", [block(), block()]), assistant("reply", text)]);
  for (const index of [codex, anthropic]) {
    for (const id of [one, two]) assert.equal(index.notes.get(id).run, "IMG-001~IMG-002");
  }
});

test("wire labels keep original bytes and only the right occurrence's feedback at a cut", async () => {
  const {addCodexCompacted}=await import("../plugin/src/adapters/protocols/openai-responses/rewrite.ts");
  const {addCompacted}=await import("../plugin/src/adapters/protocols/anthropic-messages/rewrite.ts");
  const {compactRows, includedLabel, restoredLabel, screenshotPlaceholder}=await import("../plugin/src/core/words.ts");
  const marker={type:"compaction",id:"c",encrypted_content:"local"};
  const make=(id,turn,line,text)=>({id,turn,contentId:"same",name:"scene.png",label:null,
    kind:"upload",width:42,height:42,notes:{line,ratings:[{turn,text}]}});
  const a=make(one,1,"first scene","reject foreground");
  const b=make(two,2,"second scene","keep only background");
  const url=media().image_url;
  for(const lang of ["zh","en"]) {
    const rows=compactRows([a,b],lang);
    assert.match(rows[2],/second scene/);
    assert.doesNotMatch(rows[2],/reject foreground/);
    const c=addCodexCompacted([marker],[a,b],[{image:b,url}],{lang});
    const h=addCompacted([{role:"user",content:"summary"}],"summary",[a,b],[{image:b,block:block()}],{lang});
    const label=c.items[2].content[0].text;
    assert.equal(c.items[2].content[1].image_url,url);
    assert.equal(h.messages[0].content[1].text,label);
    assert.deepEqual(h.messages[0].content[2],block());
    assert.match(label,/keep only background/);
    assert.doesNotMatch(label,/reject foreground/);
    for (const list of [c.items[1].content[0].text,h.messages[0].content[3].text]) {
      assert.match(list,/reject foreground/);
      assert.doesNotMatch(list,/keep only background/);
    }
    const bare={...a,notes:undefined};
    assert.equal(restoredLabel(bare,lang),includedLabel(bare,lang));
    assert.match(screenshotPlaceholder({...b,kind:"tool"},lang,one),/keep only background/);
    const truncated=make(two,2,"scene","accept foreground "+"x".repeat(130)+" but reject it");
    truncated.notes.ratings.unshift({turn:1,text:"old decision"});
    for(const shown of [compactRows([truncated],lang)[1],restoredLabel(truncated,lang)]) {
      assert.doesNotMatch(shown,/accept foreground|old decision/);
      assert.match(shown,/核对原话|Check the original/);
    }
  }
});
