// Offline position controls for the two accumulating sessions. Move the same
// editing turn across the first screenshot batch, keeping the batch intact.
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { profiles } from "./eval-v20-feedback-wire.ts";
import { sessions, sessionWire } from "./eval-v20-session-wire.ts";
import { relative } from "./eval-v20-upload.ts";

type Session = typeof sessions[number];
type Turn = Session["followups"][number];
type Position = "before" | "after";
const sourceId = "handoff-source";

// Synthetic, field-by-field copy edits and the corresponding source listing.
// Neither text contains the answers to the pixel or line-number questions.
function editingTurn(job: Session) {
  const zh = job.name === "ticket-release";
  const fields = zh ? [
    ["展览名称", "使用场次列表里的完整展名。巡展有多个站点时，在展名后保留站点名称。"],
    ["场次编号", "按导出文件中的字符顺序抄录。编号开头的零也要保留，以便按编号查找。"],
    ["开场时间", "按场馆当地时间填写，写清年月日。午夜场尤其要核实票面上的入场日期。"],
    ["售票截止时间", "查看该场的停售设置，写清具体时间。临时停售时附上值班记录的时间。"],
    ["票种", "沿用选票页的票种名称。同一场有多档票价时，按票种分别记录库存。"],
    ["可售库存", "以最近一批导出为准。区分已锁定和可售的票，避免重复计算待付款订单。"],
    ["页面余票", "照录页面显示的数字。页面仅给出售罄等文字提示时，保留提示原文。"],
    ["选票渠道", "注明访问入口和设备类型。手机浏览器和应用内页面需要分别填写。"],
    ["导出批次", "抄录导出文件上的批次号，并注明生成时间，方便同事找到同一份记录。"],
    ["选票页版本", "填入页面实际加载的版本号。遇到旧版缓存时，另记刷新后的版本。"],
    ["视口宽度", "以浏览器记录的可见区域宽度为准，单位用 CSS 像素。记下当时的缩放比例。"],
    ["卡片右边距", "测量卡片右侧与可见区域边界之间的距离，标明落在边界内还是边界外。"],
    ["复测时间", "写下最近一次完整核对的开始和结束时间，跨班次的复测请一并标明日期。"],
    ["工单编号", "使用工单系统分配的编号。关联多条记录时，逐个说明每条记录负责的范围。"],
    ["客服回复", "只填写已核准对外使用的措辞。保留展名和场次，删去内部排查细节。"],
    ["值班备注", "交代还有哪些场次需要跟进，附上材料位置。留给下一班的动作逐项写清。"],
  ] : [
    ["Reel", "Use the slate identifier and include the unit when multiple crews share a reel number."],
    ["Take number", "Preserve leading zeros and letter suffixes so the next editor can find the matching slate."],
    ["Source file", "Copy the relative path from the media bin. Include the camera folder for duplicate names."],
    ["Export name", "Keep the extension and the revision suffix exactly as they appear in the delivery folder."],
    ["Frame count", "Use the full clip duration in frames. Record any handles separately in the notes."],
    ["Sample rate", "Read the rate from the file properties and include the unit to prevent rounding mistakes."],
    ["Source channels", "Check the channel map on the original clip. Include silent tracks in the track count."],
    ["Export channels", "Inspect the file in the delivery folder. Keep the channel order shown in the player."],
    ["Meter reading", "Mark the timecode of the loudest passage so another editor can repeat the check."],
    ["Player version", "Include the build number and the audio output device used during the review."],
    ["Revision", "Use the label on the export manifest. Keep any suffix added for a partial delivery."],
    ["Replacement file", "Give the new filename and the revision it supersedes. Retain the old file for review."],
    ["Transfer name", "Copy the name as it appears in the transfer list, including the final file extension."],
    ["Archive path", "Start at the shared archive root so the path works on a different editing machine."],
    ["Delivery status", "Enter the last confirmed handoff stage. Include the time and the name of the reviewer."],
    ["Handoff notes", "List any remaining checks and identify the editor responsible for each follow-up."],
  ];
  const draft = fields.map(([name, text], i) => zh
    ? `第${i + 1} 栏「${name}」的填写要求\n${text} 没拿到记录时先空着。之后有人更新过这一项的话，应该能查到旧值。`
    : `Column ${i + 1} (${name})\n${text} Leave the field blank if the information is missing. We need a way to see older values after an edit.`);
  const copy = fields.map(([name, text], i) => zh
    ? `### ${i + 1}. ${name}\n${text}\n\n留空时，表格会显示“待核实”。修改「${name}」后，可以在修订记录中查看原值和版本。`
    : `### ${i + 1}. ${name}\n${text}\n\nAn empty field displays “Pending”. When you change “${name}”, the form saves its old value and revision in the history.`);
  const columns = fields.map(([name], i) => `  {
    key: "column_${i + 1}",
    title: "${name}",
    position: ${i + 1},
    read(entry: Entry) {
      const value = entry.values.column_${i + 1}?.trim();
      return value || pending;
    },
    update(entry: Entry, value: string) {
      const previous = entry.values.column_${i + 1};
      if (previous === value) return;
      entry.history.push({ revision: entry.revision, key: this.key, previous });
      entry.values.column_${i + 1} = value;
    },
  },`);
  const output = `Wall time: 0.1 seconds
Process exited with code 0
Output:
type Entry = {
  revision: string;
  values: Record<string, string>;
  history: { revision: string; key: string; previous: string }[];
};
const pending = "${zh ? "待核实" : "Pending"}";
export const columns = [
${columns.join("\n")}
];
`;
  const prompt = zh ? "对照交班表源码，逐栏改写这份填写说明。每栏会单独展示，请分别解释空值和修订记录。\n\n" :
    "Check the handoff form source and edit these instructions. Each column has its own help card, so cover blanks and revisions on every card.\n\n";
  const call = { type: "function_call", call_id: sourceId, name: "exec_command",
    arguments: JSON.stringify({ cmd: "Get-Content -Raw src/handoff.ts", max_output_tokens: 16000 }) };
  const result = { type: "function_call_output", call_id: sourceId, output };
  return { prompt: prompt + draft.join("\n\n"), answer: copy.join("\n\n"), pauseMs: 0,
    work: { steps: [{ call, result }], notes: [] } };
}

export function contextSession(job: Session, position: Position) {
  const edit = editingTurn(job);
  const turns: Turn[] = [{ prompt: job.prompt, answer: job.answer, pauseMs: 0,
    work: { steps: job.steps, notes: job.notes } }, ...job.followups];
  const first = turns.findIndex(t => t.work?.steps.some(s => s.call.call_id === "s1"));
  assert(first >= 0);
  // Both turns happen at the original screenshot timestamp. Keep earlier
  // pauses before the pair, so later user turns have identical clocks.
  const batch = turns[first];
  if (position === "before") turns.splice(first, 1, { ...edit, pauseMs: batch.pauseMs }, { ...batch, pauseMs: 0 });
  else turns.splice(first + 1, 0, edit);
  const [initial, ...followups] = turns;
  assert(initial.work);
  const bytes = { user: Buffer.byteLength(edit.prompt), assistant: Buffer.byteLength(edit.answer),
    sourceResult: Buffer.byteLength(edit.work.steps[0].result.output) };
  return { job: { ...job, prompt: initial.prompt, answer: initial.answer, ...initial.work, followups }, bytes };
}

export async function contextWire(job: Session, position: Position, options: Parameters<typeof sessionWire>[1]) {
  const fixture = contextSession(job, position);
  const run = await sessionWire(fixture.job, options);
  for (const arm of [run.native, run.cam]) {
    // switchWire.audit compares every decoded message and ordinary result
    // verbatim. Close its one text exception for the added source listing.
    assert.equal(arm.rows.filter(r => r.label === sourceId).length, 1);
    assert(!arm.rows.some(r => r.logRefs?.includes(sourceId)));
    if (options.noReader) assert.equal(arm.logs, 0);
  }
  const delta = run.cam.total.cost! - run.native.total.cost!;
  const firstRewrite = run.cam.rows.find(r => r.firstChange === "s1") ?? null;
  return { ...run, position, contextBytes: fixture.bytes, delta, firstRewrite };
}

if (import.meta.main) {
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const flag = { type: "boolean", default: false } as const;
  const { values: { http, "no-reader": noReader, full, profile: requested } } = parseArgs({
    options: { http: flag, "no-reader": flag, full: flag, profile: { type: "string" } },
  });
  const selected = profiles.filter(p => requested === undefined ? ["hot", "ttl2", "cold", "missing"].includes(p) : p === requested);
  if (!selected.length) throw new Error("Select --profile " + profiles.join(" | "));
  const runs = [];
  for (const profile of selected) for (const job of sessions) for (const position of ["before", "after"] as const)
    runs.push(await contextWire(job, position, { profile, http, noReader }));
  const reproduce = ["node spike/src/eval-v20-session-context.ts", ...process.argv.slice(2)].join(" ");
  console.log(JSON.stringify({ build: buildOf(), node: process.version, http, noReader, reproduce,
    simulation: { prices: relative.base, imageTokens: 520, missingUsageBilling: "ttl2", switchAt: "follow3" }, runs },
    (k, v) => k === "rows" && !full ? undefined : v, 2));
}
