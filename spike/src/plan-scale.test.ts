import assert from "node:assert/strict";
import test from "node:test";
import { planRewrite, type Slot } from "../../plugin/src/core/plan.ts";
import { compactRows } from "../../plugin/src/core/words.ts";

function image(id: number, contentId = String(id), width = 40) {
  return { id: "IMG-" + String(id).padStart(3, "0"), turn: 1, kind: "tool" as const,
    name: null, label: null, key: String(id), contentId, mime: "image/png", width, height: 40,
    base64Chars: 32, replaceable: true } satisfies Slot & { id: string; turn: number };
}

test("plan indexes long histories once per occurrence, even when every dropped image has the pins' size", () => {
  const slots = Array.from({ length: 2000 }, (_, i) => image(i + 1));
  const drop = new Set(slots.slice(1000).map(s => s.key));
  let reads = 0, hashes = 0;
  const plan = planRewrite(slots, slot => { reads++; return slot; }, drop,
    slot => { hashes++; return slot.contentId; }, { features: true, auto: { currentTurn: 2 } });
  assert.equal(plan.report.replaced.length,1000);
  assert.equal(plan.report.labeled,1000);
  assert.equal(reads,slots.length);
  assert.equal(hashes,slots.length);
  assert.deepEqual(plan.actions.slice(999,1002).map(a=>a.slot),[1999,0,1]);
});

test("a byte match, an earlier pixel match, a different size and repeated positions keep their identities", () => {
  const first = image(1), second = image(2), different = image(3,"other",80);
  const slots = [first, second, different, image(4), image(5,"2"), image(6,"1"), image(7,"7",30)];
  const pixels = (s: Slot) => s.contentId === "4" ? null : "same";
  const plan = planRewrite(slots,s=>s,new Set(["4","5","6","7"]),pixels);
  assert.deepEqual(plan.report.replaced.map(r=>r.sameAs),[null,"IMG-001","IMG-001",null]);
  const rows = compactRows(slots.map(s=>({...s,pixelSha256:pixels(s)})),"en");
  assert.doesNotMatch(rows[3],/IMG-001/);
  assert.match(rows[5],/IMG-001/);
  const copies = planRewrite([first, first, image(9,"1")],s=>s,new Set(["9"]),
    ()=>assert.fail("no decode for a leading exact match"),{features:true});
  assert.deepEqual(copies.actions.map(a=>a.slot),[2,0,1]);
});
