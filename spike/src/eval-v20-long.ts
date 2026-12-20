// Paired, uncompressed order review. Only the separate acceptance runner
// opens a session. The scorer never receives the contents of a real chat.
import assert from "node:assert/strict";
import { ledger, type LedgerEvent } from "./eval-v20-ledger.ts";

type Page = { order: string; pin: string };
export type Question = { name: string; prompt: string; targets: number[]; upload?: number[]; expected: string[] };

export function longReview(p: Page[]): Question[] {
  assert.equal(p.length, 9);
  const tasks: Question[] = [];
  function ask(name: string, prompt: string, answer: string, upload?: number[]) {
    tasks.push({ name, prompt, expected: [answer], targets: [], upload });
  }
  function batch(n: number) {
    const i = (n - 1) * 3;
    ask("batch" + n, `这是发货复核的第${n}批订单，按图片顺序看。未明确要求前不要在任何文字或笔记中写出发货码。正文只回收到。`, "收到", [i, i+1, i+2]);
  }
  batch(1);
  ask("assign", "设两个复核位，甲取第一批第二张，乙取第一批第一张。只回复两个位名，按甲乙顺序连写。", "甲乙");
  batch(2);
  ask("revise", "甲改用第二批第三张，乙不动。仅回复甲所在的批次数字。", "2");
  batch(3);
  ask("move", "乙改用第三批第一张。只用两个数字连写甲和乙所在的批次。", "23");
  ask("hypothesis", "如果把甲换回第一批，乙就要重查。但这只是假设。只回复当前甲的批次数字。", "2");
  ask("hold", "暂停乙，甲继续。仅回复还在进行的复核位名。", "甲");
  ask("resume", "恢复乙，沿用暂停前的选择。只用两位数字连写乙的批次、批内序号。", "31");
  ask("order", "导出顺序改为乙在前，甲在后。仅按导出顺序连写两者所在的批次数字。", "32");
  ask("missing", "只查已有的订单号，若没有 FL-89999 仅回复无。有就回复有。", "无");
  const single = 1;
  tasks.push({ name: "one", prompt: `单独核对订单 ${p[single].order} 的 Dispatch PIN，仅回四位数字。不要更改复核位。`,
    targets: [single], expected: [p[single].pin] });
  const pair = [6, 5];
  tasks.push({ name: "pair", prompt: "按当前导出顺序核对两个复核位所选订单的 Dispatch PIN。仅回两组四位数字，空格分隔。",
    targets: pair, expected: pair.map(i => p[i].pin) });
  ask("finish", "交付清单去掉发货码和订单号，仅按当前导出顺序连写两个复核位名。", "乙甲");
  return tasks;
}

// Codex Standard GPT-6.2 Sol, credits per million tokens, 2026-12-20.
// One ledger unit = half a microcredit. No separate cache-write charge.
const rates = { version: 20261220, base: { plain: 100, cached: 5, output: 500, write: 0 } };
type Usage = { inputTokens: number; cachedInputTokens: number; outputTokens: number };
type Snapshot = { last: Usage; total: Usage };
export class ReviewMeter {
  events: LedgerEvent[] = [];
  private previous = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
  // The app server supplies cumulative counters, not necessarily response IDs.
  // Repeated notifications do not advance them. Two equal-sized generations do.
  record(step: number, snapshots: Snapshot[], status: string, retries: number) {
    const usage: Usage[] = [];
    for (const { last, total } of snapshots) {
      const keys = Object.keys(this.previous) as (keyof Usage)[];
      if (keys.every(k => total[k] === this.previous[k])) continue;
      assert.ok(keys.every(k => Number.isSafeInteger(last[k]) && last[k] >= 0 &&
        total[k] === this.previous[k] + last[k]), "unreconciled host counters");
      this.previous = { inputTokens: total.inputTokens, cachedInputTokens: total.cachedInputTokens, outputTokens: total.outputTokens };
      this.events.push({ step, source: "host", status: "completed", attemptId: String(this.events.length),
        input: last.inputTokens, cached: last.cachedInputTokens, output: last.outputTokens, write: 0 });
      usage.push(last);
    }
    // Never infer a zero-token attempt from a failed turn or a retry notice.
    for (let i = 0; i < retries; i++) this.events.push({ step, source: "host", status: "failed",
      attemptId: String(this.events.length), retry: true });
    if (status !== "completed" || !usage.length) this.events.push({ step, source: "host",
      status: status === "failed" ? "failed" : "incomplete", attemptId: String(this.events.length) });
    return usage;
  }
  report() {
    const result = ledger(this.events, rates);
    const { input, output, cost, requests, failed, incomplete } = result.total;
    const credits = cost == null ? null : cost / 2_000_000;
    const stop = !!(failed || incomplete || credits == null || credits >= 2.75 ||
      input == null || input >= 250_000 || output == null || output >= 2_000 || requests >= 18);
    return { ...result, credits, stop };
  }
}
