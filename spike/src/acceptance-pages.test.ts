import assert from "node:assert/strict";
import test from "node:test";
import { pageFacts, revisionFacts } from "./acceptance-pages.ts";

test("revision study: one order in three batches, only the unread PIN changes", () => {
  const rows = revisionFacts(24, 11813);
  const versions = rows.filter(row => row.order === rows[1].order);
  assert.deepEqual(versions, [rows[1], rows[10], rows[20]]);
  assert.equal(new Set(rows.map(row => row.pin)).size, 24);
  for (const item of versions) assert.deepEqual({ ...item, pin: "" }, { ...rows[1], pin: "" });
  assert.throws(() => revisionFacts(20, 11813), RangeError);
});

test("acceptance pages: unique orders and PINs, disjoint from visible decoys", () => {
  for (const seed of [0, 7, -1, 20261216]) {
    const pages = pageFacts(192, seed);
    assert.equal(pages.length, 192);
    assert.equal(new Set(pages.map(p => p.order)).size, pages.length);
    assert.equal(new Set(pages.map(p => p.pin)).size, pages.length);
    for (const { order, pin } of pages) {
      assert.match(order, /^FL-\d{5}$/);
      assert.match(pin, /^\d{4}$/);
      assert.ok(!["4038", "4083", "2026"].includes(pin));
      assert.ok(!pages.some(p => p.order.includes(pin)));
    }
  }
});

test("acceptance pages: exactly two twins per combination, only last order digit and PIN change", () => {
  const pages = pageFacts(192, 42);
  for (let i = 0; i < pages.length; i += 2) {
    const a = pages[i], b = pages[i + 1];
    assert.equal(a.order.slice(0, -1), b.order.slice(0, -1));
    assert.notEqual(a.order.at(-1), b.order.at(-1));
    assert.notEqual(a.pin, b.pin);
    const matches = pages.filter(p => p.city === a.city && p.status === a.status && p.sku === a.sku);
    assert.deepEqual(matches, [a, b]);
  }
  assert.deepEqual(pages.slice(0, 8).filter((_, i) => !(i % 2)).map(p => p.status),
    ["Picking", "Packing", "Picked", "Packed"]);
});

test("acceptance pages: reproducible across batch sizes, seed sensitive, no browser needed", () => {
  const rows = pageFacts(50, 100);
  assert.deepEqual(rows, pageFacts(99, 100).slice(0, 50));
  assert.deepEqual(pageFacts(1, 100), rows.slice(0, 1));
  assert.notDeepEqual(rows.map(p => p.pin), pageFacts(50, 101).map(p => p.pin));
  for (const count of [0, -1, 1.5, 193, NaN]) assert.throws(() => pageFacts(count, 0), RangeError);
  assert.throws(() => pageFacts(50, NaN), RangeError);
});
