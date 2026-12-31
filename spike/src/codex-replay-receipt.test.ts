import assert from "node:assert/strict";
import { appendFileSync, existsSync, globSync, mkdtempDisposableSync, readFileSync, statSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rewriteBody } from "../../plugin/src/adapters/codex/engine.ts";
import { commitReplay, type ReplayReceipt } from "../../plugin/src/adapters/codex/replay.ts";
import { logToolFor } from "../../plugin/src/adapters/codex/tool-logs.ts";
import { capacityFixture } from "./codex-capacity-fixture.ts";
import { line } from "./testfixtures.ts";

function fixture(root: string, screens: number) {
  const { ctx, input, append } = capacityFixture(root);
  const file = globSync("**/*.jsonl", { cwd: ctx.sessionsDir })[0];
  for (const call_id of ["normal", "error"]) {
    const output = (call_id === "error" ? "error: failed test\n" : "ran tests\n") + "test passed\n".repeat(1000);
    const items = [{ type: "function_call", name: "run_tests", call_id, arguments: "{}" },
      { type: "function_call_output", call_id, output }];
    input.push(...items);
    appendFileSync(join(ctx.sessionsDir, file), items.map(item => line("response_item", item)).join(""));
  }
  for (let i = 0; i < screens; i++) append();
  const tool = logToolFor("en");
  const raw = Buffer.from(JSON.stringify({ input, tools: [{ type: "function", name: tool.name, parameters: tool.inputSchema }] }));
  return (limit = 300_000) => {
    let receipt: ReplayReceipt | undefined;
    const result = rewriteBody(raw, undefined, ctx.threadId, ctx.sessionsDir, ctx.dir, ctx.turnId, null, undefined, {
      replayBudget: { dir: ctx.dir, limit, stage(_confirm, value) {
        assert.equal(receipt, undefined, "only the winning trial may stage a receipt");
        receipt = structuredClone(value);
      } },
    });
    return { ...result, receipt };
  };
}

test("one transferable receipt confirms only the selected screenshot and log cuts", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-replay-confirm-"));
  const send = fixture(temp.path, 5);
  const ordinary = send();
  const abandoned = send(26_000);
  assert.equal(abandoned.report.omittedLogs, 2);
  const selected = send(36_000);
  assert.equal(selected.report.omittedLogs, 1);
  assert(selected.report.replayOmitted > 0);
  const { receipt } = selected;
  assert(receipt?.images && receipt.history);
  assert.doesNotMatch(JSON.stringify(receipt), /base64|test passed|failed test|run_tests|function_call|screenshot/);
  assert.equal(existsSync(receipt.images.file), false);
  assert.equal(statSync(receipt.history.file).size, 0);
  assert(send().body.equals(ordinary.body));
  commitReplay(receipt);
  assert.equal(readFileSync(receipt.images.file, "utf8"), receipt.images.line);
  assert.equal(readFileSync(receipt.history.file, "utf8"), receipt.history.line);
  const retry = send();
  assert(retry.body.equals(selected.body));
  assert.equal(retry.receipt, undefined);
});

test("history checks available space before staging and again after transfer", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-replay-cap-"));
  const send = fixture(temp.path, 0);
  const { receipt } = send(18_000);
  assert(receipt?.history && !receipt.images);
  const file = receipt.history.file;
  const limit = 4 * 1024 ** 2;
  truncateSync(file, limit);
  commitReplay(receipt);
  assert.equal(statSync(file).size, limit);
  const next = send(18_000);
  assert.equal(next.report.omittedLogs, undefined);
  assert.equal(next.receipt, undefined);
});
