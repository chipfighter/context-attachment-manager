// Local synthetic Codex calls only. Exercise both the exact wire budget
// and a real stdio process with engine supervision and updates disabled.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { imageBatchPlan, imageResultBytes } from "../../plugin/src/adapters/codex/image-batch.ts";
import { CODEX_IMAGE_LINE_BYTES, codexImageResultBudget, mcpLine } from "../../plugin/src/core/mcp-line.ts";
import { writeSelection } from "../../plugin/src/core/selection.ts";
import { readUsage } from "../../plugin/src/core/usage.ts";
import { toolsFor } from "../../plugin/src/mcp-codex.ts";
import { sampleSessions, THREAD, upload } from "./testfixtures.ts";
import { png } from "./testkit.ts";

const entry = (id: string, base64Chars: number) => ({
  id, label: '[图片 ' + id + ' 取回的原图｜细节 "A"\\B\n📷]', image: { mime: "image/png", base64Chars },
});
const blocks = ({ label, image }: ReturnType<typeof entry>) => [
  { type: "text", text: label }, { type: "image", data: "A".repeat(image.base64Chars), mimeType: image.mime },
];
const jsonBytes = (value: object) => Buffer.byteLength(JSON.stringify(value));

test("Codex computes the full UTF-8 line including escaped labels, RPC ID and newline", () => {
  const one = entry("IMG-001", 2048), two = entry("IMG-002", 4096);
  const id = '取图 "A"\\B\n📷';
  const single = { content: blocks(one), isError: false };
  assert.equal(imageResultBytes(one.label, one.image.mime, one.image.base64Chars), jsonBytes(single));
  assert.equal(codexImageResultBudget(id) - jsonBytes(single),
    16 * 1024 * 1024 - Buffer.byteLength(mcpLine({ id, result: single })));
  const missing = { id: "IMG-999", label: "缺项" };
  const entries = [one, missing, two, one];
  const size = jsonBytes({ content: [...blocks(one), { type: "text", text: missing.label }, ...blocks(two), ...blocks(one)], isError: false });
  assert.equal(imageBatchPlan(entries, size, "zh"), null);
  const plan = imageBatchPlan(entries, size - 1, "zh")!;
  assert.equal(plan.isError, true);
  assert.deepEqual(plan.structuredContent, { status: "too_large", steps: [
    { ids: [one.id, missing.id, two.id] }, { ids: [one.id] },
  ] });
  assert.match(plan.content[0].text, /未附图/);
  assert.deepEqual(JSON.parse(plan.content[0].text.split("\n")[1]), plan.structuredContent.steps);
  assert.equal(imageBatchPlan([missing], jsonBytes({ content: [{ type: "text", text: "缺项" }], isError: true }), "zh"), null);
});

test("eight distinct IDs keep their requested order across uneven batches", () => {
  const ids = ["IMG-008", "IMG-003", "IMG-007", "IMG-004", "IMG-001", "IMG-006", "IMG-005", "IMG-002"];
  const sizes = [2, 3, 2.5, 3, 3, 3, 2.5, 3];
  const entries = ids.map((id, i) => entry(id, 4 * Math.round(sizes[i] * 1024 ** 2 / 4)));
  const budget = codexImageResultBudget(123);
  assert.equal(imageBatchPlan(entries.slice(0, 5), budget, "en"), null);
  assert.equal(imageBatchPlan(entries.slice(5), budget, "en"), null);
  const plan = imageBatchPlan(entries, budget, "en")!;
  assert.deepEqual(plan.structuredContent, { status: "too_large", steps: [
    { ids: ids.slice(0, 5) }, { ids: ids.slice(5) },
  ] });
});

test("a terminal oversized item stays in place and is never offered for retry", () => {
  const tooBig = entry("IMG-777", CODEX_IMAGE_LINE_BYTES);
  const small = entry("IMG-001", 2048);
  for (const lang of ["en", "zh"] as const) {
    const tool = toolsFor(lang).find(t => t.name === "cam_view_image")!;
    assert.match(tool.description, /structuredContent\.steps/);
    assert.deepEqual(Object.keys(tool.inputSchema.properties), ["ids"]);
    const single = imageBatchPlan([tooBig], codexImageResultBudget(), lang)!;
    assert.deepEqual(single.structuredContent, { status: "too_large", steps: [{ tooLarge: tooBig.id }] });
    const plan = imageBatchPlan([small, tooBig, small], codexImageResultBudget(), lang)!;
    assert.deepEqual(plan.structuredContent, { status: "too_large", steps: [
      { ids: [small.id] }, { tooLarge: tooBig.id }, { ids: [small.id] },
    ] });
    assert.ok(plan.content.every(p => p.type === "text"));
    const long = imageBatchPlan(Array(100).fill(small), 4096, lang)!;
    assert.deepEqual(long.structuredContent, { status: "too_large", splitAt: 50 });
    assert.ok(jsonBytes(long) <= 4096);
  }
});

test("stdio emits one plan for eight images, then complete 5+3 replies with no inflated usage", { timeout: 30000 }, async t => {
  let state = 1234;
  const next = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state & 255; };
  const bytes = png(915, 915, () => [next(), next(), next()]);
  const { sessionsDir, dataRoot } = sampleSessions(upload("msg_more", "t2", [["细节.png", bytes]]));
  const root = dirname(sessionsDir);
  writeSelection({ threadId: THREAD, unchecked: {}, auto: true }, join(dataRoot, "selection"));
  const server = fileURLToPath(new URL("../../plugin/src/plugin-server.ts", import.meta.url));
  const child = spawn(process.execPath, [server], { env: {
    ...process.env, CODEX_HOME: root, CAM_DATA_DIR: dataRoot, CAM_LANG: "zh", CAM_HOST: "codex",
    CAM_AUTO_UPDATE: "0", CAM_NO_ENGINE: "1",
  }, stdio: ["pipe", "pipe", "inherit"] });
  const closed = once(child, "close");
  t.after(async () => {
    child.stdin.end();
    await closed;
    rmSync(root, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let lineBytes = 0;
  async function fetch(id: string, ids: string[]) {
    child.stdin.write(mcpLine({ id, method: "tools/call", params: {
      name: "cam_view_image", arguments: { ids }, _meta: { threadId: THREAD, callId: "exec-1" },
    } }));
    const line = (await lines.next()).value;
    assert.ok(line);
    lineBytes = Buffer.byteLength(line) + 1;
    assert.ok(lineBytes <= CODEX_IMAGE_LINE_BYTES);
    const reply = JSON.parse(line);
    assert.equal(reply.id, id);
    return reply.result;
  }
  const ids = Array<string>(8).fill("IMG-004");
  const plan = await fetch('取图\n"8"', ids);
  assert.equal(plan.isError, true);
  assert.deepEqual(plan.structuredContent.steps, [{ ids: ids.slice(0, 5) }, { ids: ids.slice(5) }]);
  assert.deepEqual(plan.content.map((p: any) => p.type), ["text"]);
  assert.equal(readUsage(dataRoot).totals.fetched, 0);
  const encoded = bytes.toString("base64");
  for (const [i, step] of plan.structuredContent.steps.entries()) {
    const reply = await fetch(String(i), step.ids);
    assert.equal(reply.isError, false);
    assert.equal(reply.content.length, 2 * step.ids.length);
    for (let j = 0; j < reply.content.length; j += 2) {
      assert.match(reply.content[j].text, /IMG-004.*细节/);
      assert.ok(reply.content[j + 1].data === encoded, "complete original");
    }
    if (i === 0) {
      // An RPC ID making the same five-image line one byte too long
      // must change the emitted plan, even though the images still fit.
      const longer = "0" + "x".repeat(CODEX_IMAGE_LINE_BYTES - lineBytes + 1);
      const again = await fetch(longer, step.ids);
      assert.deepEqual(again.structuredContent.steps, [{ ids: ids.slice(0, 4) }, { ids: ids.slice(4, 5) }]);
    }
  }
  assert.equal(readUsage(dataRoot).totals.fetched, 8);
  writeSelection({ threadId: THREAD, unchecked: {}, auto: false }, join(dataRoot, "selection"));
  const disabled = await fetch("disabled", ids);
  assert.equal(disabled.isError, true);
  assert.equal(disabled.structuredContent, undefined);
  assert.match(disabled.content[0].text, /没有开自动选图/);
});
