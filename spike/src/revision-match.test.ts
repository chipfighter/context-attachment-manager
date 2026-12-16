import assert from "node:assert/strict";
import test from "node:test";
import { ambiguousRevisions } from "../../plugin/src/core/revision-match.ts";

const repeated = "screen: Store · Order details | FL-43079, Packed, SKU FK-218-S";
const images = [
  { id: "IMG-002", note: "界面:商店·订单详情｜订单号 FL-43079，已打包", digest: "a" },
  { id: "IMG-008", note: repeated.replace("079", "078"), digest: "b" },
  { id: "IMG-011", note: repeated, digest: "c" },
  { id: "IMG-021", note: repeated, digest: "d" },
];
const group = ["IMG-002", "IMG-011", "IMG-021"];
const question = "What's the dispatch PIN for order FL-43079?";

test("one record, several captures: return only image IDs, even for identical descriptions", () => {
  for (const prompt of [
    question, "订单 FL-43079 的发货码是多少？只给四位数字。",
    "请读一下 ｆｌ－４３０７９ 的发货码。", "FL-43079 的发货码？",
    "Read the dispatch PIN for order #fl-43079. Reply with the four digits only.",
    "What is the 4-digit dispatch PIN for order FL-43079?",
    "Give me the last two digits of the PIN on order FL-43079.",
    "订单 FL-43079 的发货码最后两位是什么？",
  ]) assert.deepEqual(ambiguousRevisions(prompt, images), group, prompt);
});

test("one byte-identical upload repeated is not a revision, but include copies when another exists", () => {
  const copy = { ...images[0], id: "IMG-099" };
  assert.deepEqual(ambiguousRevisions(question, [images[0], copy]), []);
  assert.deepEqual(ambiguousRevisions(question, [...images, copy]), [...group, copy.id]);
});

test("batch, ordinal, time, direct image reference and comparisons keep the ordinary lookup", () => {
  for (const prompt of [
    "For order FL-43079, what PIN was shown in the second batch I sent? Reply with the four digits only.",
    "For order FL-43079, compare the very last screenshot of that order with the very first one. Reply with just the two PINs, newest first.",
    "Read the PIN for FL-43079 from batch #2.", "Read the PIN for FL-43079 in version 3.",
    "Read the PIN for FL-43079 from batch two.", "What PIN was on the sixth screenshot of FL-43079?",
    "What is the latest PIN for order FL-43079?", "What PIN did FL-43079 show yesterday?",
    "Read the PIN for order FL-43079 at 11:00.", "Read the PIN for FL-43079 in the first upload.",
    "What PIN did FL-43079 have in IMG-011?", "List all the PINs for order FL-43079.",
    "第二批的订单 FL-43079 发货码是多少？", "订单 FL-43079 发货码，按第 11 张。",
    "订单 FL-43079 最新一版的发货码？", "订单 FL-43079 昨天的发货码？", "订单 FL-43079 版本 2 的发货码？",
    "订单 FL-43079 的发货码前后不相同吗？", "FL-43079 各版的发货码分别是多少？",
    "FL-43079 的发货码变过吗？", "给我 FL-43079 在 2026-06-10 的发货码",
  ]) assert.deepEqual(ambiguousRevisions(prompt, images), [], prompt);
});

test("a shared secondary reference on different primary records is not a revision", () => {
  const rows = [
    { id: "A", note: "Order SR-50512 | FK-218-S, blue", digest: "a" },
    { id: "B", note: "Order SR-50513 | FK-218-S, blue", digest: "b" },
  ];
  assert.deepEqual(ambiguousRevisions("What's the dispatch PIN for FK-218-S?", rows), []);
});

test("a distinguishing state, color or relative time can identify a capture", () => {
  const rows = [
    { id: "A", note: "Order AB-76543, packed", digest: "a" },
    { id: "B", note: "Order AB-76543, cancelled", digest: "b" },
  ];
  const colored = rows.map((r, i) => ({ ...r, note: r.note + (i ? ", green border, 绿色边框，已取消" : ", red border, 红色边框，已打包") }));
  for (const prompt of [
    "What is the PIN for order AB-76543 on the cancelled screenshot?",
    "Read the PIN from the more recent screenshot of order AB-76543.",
    "订单 AB-76543 较早那张的发货码是多少？", "订单 AB-76543 最近上传的那版发货码是多少？",
  ]) assert.deepEqual(ambiguousRevisions(prompt, rows), [], prompt);
  for (const prompt of [
    "What is the PIN for order AB-76543 on the green screenshot?",
    "订单 AB-76543 已取消那张的发货码是多少？", "订单 AB-76543 红色边框那版的发货码是什么？",
  ]) assert.deepEqual(ambiguousRevisions(prompt, colored), [], prompt);
});

test("a shared, missing or conflicting qualifier does not establish one version", () => {
  const rows = [
    { id: "A", note: "Order AB-76543, packed, blue, 订单详情，蓝色，已打包", digest: "a" },
    { id: "B", note: "Screenshot: AB-76543, cancelled, blue, 截图，蓝色，已取消", digest: "b" },
    { id: "C", note: "Dispatch PIN panel, Order AB-76543, cancelled, green, 已取消", digest: "c" },
  ];
  for (const prompt of [
    "What is the dispatch PIN on the screenshot for order AB-76543?",
    "What is the PIN for order AB-76543 on the cancelled screenshot?",
    "What is the PIN on the purple screenshot of order AB-76543?",
    "订单 AB-76543 截图的发货码？", "订单 AB-76543 蓝色的那张发货码是多少？",
    "订单详情 AB-76543 的发货码？",
    "订单 AB-76543 已取消或已打包那张的发货码？",
  ]) assert.deepEqual(ambiguousRevisions(prompt, rows), ["A", "B", "C"], prompt);
});

test("never merge near identifiers, records sharing an SKU, or unrelated requests", () => {
  for (const prompt of [
    "订单 FL-43078 发货码？", "Read the PIN for order FL-4307.", "Read the PIN for order FL-430790.",
    "Read the PIN for order X-FL-43079.", "Read the PIN for order FL-43079-A.",
    "Check the dispatch PINs for FL-43079 and FL-43078. Return only the two PINs in that order.",
    "FL-43079 和 FL-91999 的发货码？", "SKU FK-218-S 发货码是多少？",
    "订单页的发货码是多少？", "Just reply OK.", "把 FL-43079 的发货码按钮改成蓝色。",
    "Translate ‘dispatch PIN for order FL-43079’ into Chinese.",
  ]) assert.deepEqual(ambiguousRevisions(prompt, images), [], prompt);
});

test("other labeled records and numeric IDs require an exact match including the record type", () => {
  const rows = [
    { id: "A", note: "工单编号：QA-173，处理中", digest: "a" },
    { id: "B", note: "Ticket #QA-173, closed", digest: "b" },
    { id: "C", note: "Order QA-173", digest: "c" },
    { id: "D", note: "Invoice No. 005991", digest: "d" },
    { id: "E", note: "发票号 005991", digest: "e" },
    { id: "F", note: "customer phone ending 005991", digest: "f" },
  ];
  assert.deepEqual(ambiguousRevisions("工单 QA-173 的状态是什么？", rows), ["A", "B"]);
  assert.deepEqual(ambiguousRevisions("What is the total on invoice 005991?", rows), ["D", "E"]);
  assert.deepEqual(ambiguousRevisions("订单 QA-173 的发货码？", rows), []);
  assert.deepEqual(ambiguousRevisions("发票号 5991 的金额是多少？", rows), []);
});
