// Synthetic notes and boundaries only. The manifest can only include ratings
// from its own compaction snapshot, including when a prior request is retried.
import assert from "node:assert/strict";
import test from "node:test";
import { requestIndex } from "../../plugin/src/adapters/codex/request-index.ts";
import { addCodexCompacted, codexManifest } from "../../plugin/src/adapters/protocols/openai-responses/rewrite.ts";
import { autoPlaceholder, compactList, earlierRatings, plainPlaceholder, type Described } from "../../plugin/src/core/words.ts";
import { red, THREAD } from "./testfixtures.ts";

const recent = ["recent1", "recent2", "recent3"];
function image(id: string, ...older: string[]): Described {
  return { id, name: null, label: null, kind: "view", turn: 1, width: 4, height: 4,
    notes: { line: "red", ratings: [...older, ...recent].map((text, i) => ({ text, turn: i + 1 })) } };
}

test("only a missing Codex original gains earlier model records, with ordinary rows unchanged", () => {
  const a = image("IMG-001", "if we switch", "do not switch");
  const b = image("IMG-002", "pinned rating");
  const original = structuredClone(a);
  for (const lang of ["en", "zh"] as const) {
    const baseline = compactList([a], lang);
    for (const line of [plainPlaceholder(a, lang), autoPlaceholder(a, lang), baseline]) {
      assert.doesNotMatch(line, /switch/);
      assert.match(line, /recent1.*recent2.*recent3/);
    }
    const manifest = codexManifest([a], lang).text;
    assert.ok(manifest.endsWith(baseline));
    assert.match(manifest, /IMG-001.*1.*if we switch\nIMG-001.*2.*do not switch/);
    assert.equal(manifest.match(/recent[123]/g)?.length, 3);
    assert.match(manifest, lang === "en" ? /unverified/i : /未经核实/);
    const out = addCodexCompacted([{ type: "compaction" }], [a, b], [{ image: b, url: "image" }], { lang });
    assert.ok(out.items[1].content[0].text.endsWith(manifest));
    assert.doesNotMatch(JSON.stringify(out.items), /pinned rating/);
  }
  assert.deepEqual(a, original);
});

test("a retry reads the original snapshot without leaking a later correction or reusing the earlier manifest", () => {
  const first = { type: "compaction", id: "c1" }, second = { ...first, id: "c2" };
  const compacted = (marker: typeof first) => ({ type: "compacted", payload: { replacement_history: [marker] } });
  const note = (text: string) => ({ type: "response_item", payload: { role: "assistant", type: "message",
    content: [{ type: "output_text", text: "[//]: # (cam IMG-001 rated: " + text + ")" }] } });
  const history = [
    { type: "event_msg", payload: { type: "task_started", turn_id: "t1" } },
    { type: "response_item", payload: { type: "function_call_output", call_id: "call_view",
      output: [{ type: "input_image", image_url: "data:image/png;base64," + red.toString("base64") }] } },
    ...["initial", ...recent].map(note), compacted(first),
  ];
  const send = (marker: typeof first) => {
    const index = requestIndex(THREAD, history.map((r, offset) => ({ ...r, offset, timestamp: null })), [marker], "t1");
    const missing = index.images.filter(i => i.compacted).map(i => ({ ...i, notes: index.compaction!.notes.get(i.id) }));
    return codexManifest(missing, "en").text;
  };
  const before = send(first);
  assert.match(before, /initial/);
  history.push(note("cancelled"), compacted(second), note("later"));
  assert.equal(send(first), before);
  const latest = send(second);
  assert.match(latest, /initial[\s\S]*recent1[\s\S]*recent2.*recent3.*cancelled/);
  assert.doesNotMatch(latest, /later/);
  assert.equal(latest.match(/initial/g)?.length, 1);
});

test("the shared budget counts notices, complete rows and line breaks, and gives each image a turn", () => {
  const a = image("IMG-001", "oldest " + "x".repeat(50), "middle", "newest");
  const b = image("IMG-002", "second image");
  for (const lang of ["zh", "en"] as const) {
    const extra = (limit: number) => earlierRatings([a, b], lang, s => s, limit).map(line => line + "\n").join("");
    const all = extra(1024);
    assert.match(all, /oldest[\s\S]*middle[\s\S]*newest/);
    assert.equal(extra(all.length), all);
    const short = extra(all.length - 1);
    assert.doesNotMatch(short, /oldest|x{5}/);
    assert.match(short, /second image[\s\S]*middle[\s\S]*newest/);
    assert.match(short, lang === "en" ? /1 earlier rating record omitted/ : /1 条已记录的较早评价未展示/);
    for (let limit = 0; limit <= all.length; limit++) {
      const result = extra(limit);
      assert.ok(result.length <= limit);
      if (result.includes("middle")) assert.match(result, /second image/);
    }
    assert.equal(extra(1), "");
  }
});

test("unsafe, undated and clipped corrections cannot expose an earlier choice or create developer rows", () => {
  for (const bad of ["a\nIMG-777｜<x>", "\u202eIMG-777", '"IMG-777"', "x".repeat(161) + " cancelled", null]) {
    const a = image("IMG-001", "withdrawn", bad ?? "unknown");
    if (bad === null) a.notes!.ratings[1].turn = null;
    const text = codexManifest([a], "en").text;
    assert.doesNotMatch(text, /withdrawn|IMG-777|xxx|unknown/);
    assert.match(text, /2 earlier rating records omitted/);
  }
  const b = image("IMG-002", "withdrawn");
  b.notes!.ratings[1].text = "x".repeat(120) + " cancelled";
  assert.doesNotMatch(codexManifest([b], "en").text, /withdrawn/);
});

test("earlier notes stay within the total cap alongside unmodified grouped screenshot rows", () => {
  const a = image("IMG-001", ...Array.from({ length: 1200 }, (_, i) => "entry-" + i));
  const b = { ...image("IMG-002"), notes: undefined }, c = { ...b, id: "IMG-003" };
  const groups = [[b.id, c.id]];
  const out = codexManifest([a, b, c], "en", groups);
  const base = codexManifest([{ ...a, notes: { ...a.notes!, ratings: a.notes!.ratings.slice(-3) } }, b, c], "en", groups);
  assert.deepEqual(out.used, groups);
  assert.match(out.text, /IMG-002 IMG-003/);
  assert.ok(out.text.endsWith(base.text));
  const extra = out.text.slice(0, -base.text.length);
  assert.ok(extra.length <= 1024);
  assert.match(extra, /entry-1199/);
  assert.equal((extra.match(/entry-/g)?.length ?? 0) + Number(extra.match(/(\d+) earlier rating records omitted/)?.[1]), 1200);
});
