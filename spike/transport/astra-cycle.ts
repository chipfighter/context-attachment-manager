// One user turn, 24 blind revisions. The host stores receipts; only the outbound
// request contains the native audio. A/B is one indivisible listening group.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { encodeBody } from "../../plugin/src/core/engine/transport.ts";
import { hash } from "./astra-edit-audit.ts";
import { makeBank } from "./astra-takes.ts";

type Json = Record<string, any>;
export const policies = ["keep", "latest", "batch", "wide"] as const;
export type Policy = typeof policies[number];
export const anchor = [1,2,3,5,7,9];
export function firstGroup(n: number, policy: Policy) {
  if (policy === "keep") return 1;
  if (policy === "latest") return Math.max(1,n);
  const stride = policy === "batch" ? 4 : 8;
  return 1 + Math.max(0, Math.floor((n - 3) / stride)) * stride;
}
export const cyclePrompt = "为雨夜悬疑对白做连续24版盲听质检。按预设顺序逐次渲染。每版听完再反馈，不能跳过。检查敲门次数、尾部钟声音高，有对照时比较哪版雨更响，并给一句极短混音建议。全部结束后一句话总结。";
export const cycleInstructions = "你是混音师，逐版听真实声音。只用 render_next，一次调用一次，禁止并行。先以 START 开始。之后每次给上一版的听辨和修改建议。每四版附一段旧参考 R，其他轮只有本版 V。只数本版 V 开头的敲门，判断 V 尾钟高低。用紧凑格式：次数1/2/3 + 高H或低L + 雨更响的R或V（无参考写-），空格后给不超过12个字的听感建议。听不到用?。共24版，必须给最后一版评分，收到 DONE 才结束。请勿中途输出其他消息。";
export const cycleTool = { type: "function", name: "render_next",
  description: "提交上一版听辨，按固定混音自动化参数渲染下一版。第一次填 START，最终收到 DONE。每次等待听完再调。",
  inputSchema: { type: "object", properties: { review: { type: "string", description: "START 或上一版的三位听辨码和建议" } },
    required: ["review"], additionalProperties: false } };
export function correct(s: string, key: string) {
  const value = s.trim().toUpperCase();
  return { knocks: value[0] === key[0], bell: value[1] === key[1],
    rain: key[2] === "-" ? null : value[2] === key[2] };
}
export class Cycle {
  readonly bank: ReturnType<typeof makeBank>;
  readonly policy: Policy;
  readonly issued: string[] = [];
  readonly reviews: Json[] = [];
  delivered = 0;
  constructor(work: string, policy: Policy, seed = 2173) {
    this.bank = makeBank(work, seed);
    this.policy = policy;
    assert.equal(this.bank.length, 24);
    assert.equal(new Set(this.bank.map(t => hash(t.data))).size, 24);
  }
  targets(n: number) { return n % 4 ? [n] : [anchor[n / 4 - 1], n]; }
  key(n: number) {
    const v = this.bank[n - 1];
    if (!(n % 4)) assert.notEqual(v.rain, this.bank[anchor[n / 4 - 1]-1].rain);
    return String(v.knocks) + (v.bell === "high" ? "H" : "L") + (n % 4 ? "-" : v.rain === "loud" ? "V" : "R");
  }
  perform(method: string, p: Json) {
    if (method !== "item/tool/call") return;
    const response = (text: string, success = true) => ({ success, contentItems: [{ type: "inputText", text }] });
    const n = this.issued.length;
    if (n > 24) return response("DONE");
    if (p.tool !== cycleTool.name || n !== this.delivered || typeof p.arguments?.review !== "string")
      return response("请逐次提交上一版听辨，等待每次工具结果。", false);
    if (n > 0) {
      const review = p.arguments.review;
      this.reviews.push({ n, review, key: this.key(n), ...correct(review, this.key(n)) });
    }
    const label = n === 24 ? "DONE" : "MIX-" + (n + 1) + "-" + randomBytes(8).toString("hex");
    this.issued.push(label);
    return response(label);
  }
  inspect(q: Json, enc: string | undefined) {
    const n = Math.min(this.issued.length, 24), first = firstGroup(n, this.policy);
    const ids = new Set<string>(), found: number[] = [], sent: number[] = [];
    const input = q.input.map((item: Json) => {
      if (item.type === "function_call" && item.name === cycleTool.name) ids.add(item.call_id);
      if (item.type !== "function_call_output" || !ids.delete(item.call_id)) return item;
      const label = typeof item.output === "string" ? item.output : item.output?.[0]?.text;
      const i = this.issued.indexOf(label) + 1;
      if (!i || i > 24) return item;
      found.push(i);
      const parts: Json[] = [{ type: "input_text", text: "V" + i + (i % 4 ? "" : " 对照") }];
      if (i >= first) for (const k of this.targets(i)) {
        sent.push(k);
        parts.push({ type: "input_text", text: k === i ? "V" : "R" },
          { type: "input_audio", audio_url: "data:audio/wav;base64," + this.bank[k-1].data.toString("base64") });
      }
      return { ...item, output: parts };
    });
    assert.deepEqual(found, Array.from({ length: n }, (_, i) => i + 1), "receipt or order mismatch");
    if (n) assert.deepEqual(sent.slice(-this.targets(n).length), this.targets(n));
    const raw = Buffer.from(JSON.stringify({ ...q, input })), body = encodeBody(raw, enc);
    this.delivered = this.issued.length;
    return { body, row: { n, first, sent, bytes: raw.length, wire: body.length, encoding: enc, fresh: [] } };
  }
  mock(res: import("node:http").ServerResponse, n: number) {
    const item = n <= 25 ? { type: "function_call", name: cycleTool.name, status: "completed", id: "fc_" + n,
      call_id: "call_" + n, arguments: JSON.stringify({ review: n === 1 ? "START" : this.key(n - 1) + " 测试" }) }
      : { type: "message", role: "assistant", id: "msg_26", status: "completed", content: [{ type: "output_text", text: "OK", annotations: [] }] };
    const response = { id: "resp_" + n, model: "gpt-6.3-astra", status: "in_progress", output: [] };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const event = (e: Json) => res.write("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n");
    event({ type: "response.created", response });
    event({ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } });
    event({ type: "response.output_item.done", output_index: 0, item });
    event({ type: "response.completed", response: { ...response, output: [item], status: "completed",
      usage: { input_tokens: 1000, output_tokens: 10, total_tokens: 1010 } } });
    res.end();
  }
}
