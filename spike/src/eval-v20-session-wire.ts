// Offline, one accumulating rollout per arm. Assign occurrence numbers once
// across the whole session, then release actions only on their own turn.
import assert from "node:assert/strict";
import { feedbackWire, profiles } from "./eval-v20-feedback-wire.ts";
import { command, layout, script, shot, trace } from "./eval-v20-switch-scenes.ts";
import type { WireFollowup } from "./eval-v20-switch-wire.ts";
import { relative } from "./eval-v20-upload.ts";

type Actions = Parameters<typeof script>[0]["actions"];
type Turn = WireFollowup & { pauseMs: number; actions?: Actions; withdraw?: boolean };
const ask = (seconds: number, prompt: string, answer: string,
  extra: Pick<Turn, "actions" | "recall" | "lookup" | "withdraw"> = {}): Turn =>
  ({ pauseMs: seconds * 1000, prompt, answer, ...extra });

function session(name: string, holdout: boolean, initial: Turn, ...later: Turn[]) {
  assert(initial.actions?.length);
  const actions = [initial, ...later].flatMap(t => t.actions ?? []);
  const job = script({ name, holdout, kind: "switch", prompt: initial.prompt, answer: initial.answer, actions, followups: [] });
  let step = 0, note = 0;
  function work(batch: Actions) {
    const steps = job.steps.slice(step, step + batch.length);
    const notes = job.notes.slice(note, note + steps.filter(s => s.call.name === "screenshot").length);
    step += steps.length;
    note += notes.length;
    return { steps, notes };
  }
  const first = work(initial.actions);
  const followups = later.map(({ actions, ...turn }) => ({ ...turn, work: actions && work(actions) }));
  return { ...job, ...first, followups };
}

export const sessions = [
  session("ticket-release", false,
    ask(0, "核对展览的场次列表、选票页和库存导出，找出余票显示不一致的场次。", "第 184 场还有 6 张票，选票页却显示 0 张。", { actions: [
      shot("展览·场次列表", 384, "green", "日期和余票"), shot("展览·选票", 320, "orange", "各场次的可售数"),
      command("node tickets.mjs compare --batch morning", trace(360, n =>
        `slot=${n} stock=${n % 10 + 2} displayed=${n === 184 ? 0 : n % 10 + 2} batch=morning channel=web`)),
    ] }),
    ask(23, "给客服写一句临时回复。", "第 184 场的余票显示有误，请稍后刷新选票页。"),
    ask(40, "不要承诺什么时候修好。", "第 184 场的余票显示有误，我们正在核对。"),
    ask(18, "给值班同事的版本加上具体数字。", "第 184 场库存 6 张，页面显示 0 张。"),
    ask(520, "再看最初选票页的原图，右上角圆点是什么颜色？", "橙色。", { recall: 2 }),
    ask(32, "抄一下上午导出里第 129 场的整行，留作正常样本。", "slot=129 stock=11 displayed=11 batch=morning channel=web",
      { lookup: { callId: "t1", line: 132 } }),
    ask(270, "刚换了模板，再看手机和桌面两版选票卡片有没有超出边界。", "手机上第 105 张卡片超出 12 像素，桌面版正常。", { actions: [
      shot("新版选票·手机", 284, "red", "手机选票卡片"), layout(".ticket", 210, 12),
      shot("新版选票·桌面", 512, "blue", "桌面选票卡片"), layout(".ticket", 210),
    ] }),
    ask(19, "两个问题分开写成工单标题。", "第 184 场余票显示错误\n手机选票卡片右侧溢出"),
    ask(25, "给排版那条补上复现宽度。", "手机选票页宽 284 像素时，第 105 张卡片超出 12 像素。"),
    ask(75, "不要再发送截图，只列需要复测的两项。", "核对第 184 场余票，复测 284 像素宽的选票页。", { withdraw: true }),
    ask(810, "现在可以重新截图了。补丁上线后再查库存和手机排版。", "第 184 场显示和库存都是 6 张，284 像素宽时卡片都在边界内。", { actions: [
      shot("修订版·余票", 384, "green", "余票复测"),
      command("node tickets.mjs compare --batch patched", trace(360, n =>
        `slot=${n} stock=${n % 10 + 2} displayed=${n % 10 + 2} batch=patched channel=web`)),
      shot("修订版·手机", 284, "green", "手机卡片复测"), layout(".ticket", 210),
    ] }),
    ask(26, "写个交班记录。", "第 184 场余票已显示 6 张。手机选票卡片复测通过。"),
    ask(180, "上次有溢出的手机原图右上角是哪个颜色？", "红色。", { recall: 3 }),
    ask(16, "补丁后的手机图呢？", "绿色。", { recall: 6 }),
    ask(54, "给客服一条能直接发的更新。", "第 184 场的余票显示已恢复，请刷新选票页查看。"),
    ask(32, "再短一点。", "余票显示已恢复，请刷新页面。"),
    ask(45, "加回场次。", "第 184 场余票显示已恢复，请刷新页面。")),
  session("audio-delivery", true,
    ask(0, "Check the first export for missing audio. Which takes need to be sent again?", "Takes 59 and 274 have no audio in the export.", { actions: [
      command("python verify.py --reel A", trace(388, n =>
        `reel=A take=${n} sample_rate=48000 frames=${n + 1000} audio_channels=${[59, 274].includes(n) ? 0 : 2}`)),
    ] }),
    ask(22, "Draft a request to the editor.", "Please resend takes 59 and 274 with both audio channels."),
    ask(146, "Check the two takes in the review app and compare them with the source meters.", "Both source tracks have two channels. The export is missing both.", { actions: [
      shot("Review · A59", 320, "blue", "clip inspector"), shot("Review · A274", 320, "red", "second clip inspector"),
      command("python verify.py --source A", trace(388, n =>
        `reel=A source_take=${n} sample_rate=48000 frames=${n + 1000} audio_channels=2`)),
      shot("Review · source", 392, "green", "original channels"),
    ] }),
    ask(81, "Write a subject line.", "Reel A export missing audio on two takes"),
    ask(51, "Include the take numbers.", "Reel A export missing audio on takes 59 and 274"),
    ask(46, "Can I keep the source files?", "Yes. Keep the sources and replace the two exported takes."),
    ask(950, "What color was the upper-right dot in the first review of A59?", "Blue.", { recall: 1 }),
    ask(74, "Quote the entire source meter row for take 173 for my spot check.", "reel=A source_take=173 sample_rate=48000 frames=1173 audio_channels=2",
      { lookup: { callId: "t2", line: 176 } }),
    ask(360, "The editor sent replacements. Check both in the player and run the export audit again.", "All 388 takes now have two audio channels.", { actions: [
      shot("Retake · A59", 416, "green", "first replacement"), shot("Retake · A274", 416, "orange", "second replacement"),
      command("python verify.py --reel A --revision 2", trace(388, n =>
        `reel=A take=${n} sample_rate=48000 frames=${1000 + n} audio_channels=2`)),
    ] }),
    ask(60, "Write a delivery note without mentioning the editor.", "Reel A is ready. All 388 takes have two audio channels."),
    ask(122, "Double-check the dot on the A274 replacement.", "Orange.", { recall: 5 }),
    ask(11, "And in its original review?", "Red.", { recall: 2 }),
    ask(70, "Check how the take names fit on the transfer and archive screens.", "All names fit on both screens.", { actions: [
      shot("Delivery · transfer", 360, "blue", "outgoing filenames"), layout(".take", 194),
      shot("Delivery · archive", 412, "green", "archive index"), layout(".take", 194),
    ] }),
    ask(25, "Add that to the handoff.", "All 388 takes have stereo audio. Take names fit both transfer and archive screens."),
    ask(34, "Keep the revision number in the title.", "Reel A revision 2 ready for delivery"),
    ask(125, "Do not send screenshots. Just give me the final delivery note.", "Reel A revision 2 is ready. All 388 takes have two audio channels.",
      { withdraw: true })),
];

export async function sessionWire(job: typeof sessions[number], options: Parameters<typeof feedbackWire>[1]) {
  const run = await feedbackWire(job, options);
  const withdrawn = job.followups.flatMap((f, i) => f.withdraw ? ["follow" + (i + 1)] : []);
  const lookups = job.followups.flatMap((f, i) => f.lookup ? ["follow" + (i + 1)] : []);
  for (const turn of withdrawn) {
    const rows = run.cam.rows.filter(r => r.turn === turn);
    assert(rows.length && rows.every(r => !r.images.length), `${job.name} ${turn} sent screenshots`);
  }
  function score(arm: typeof run.cam) {
    const { total, checked, checkedLogs, rows } = arm;
    const logs = new Set(rows.flatMap(r => r.logRefs ?? [])).size;
    const logReads = rows.filter(r => r.label === "recall" && lookups.includes(r.turn)).length;
    return { checked, checkedLogs, logs, logReads, total, rows };
  }
  return { name: job.name, holdout: job.holdout, profile: run.profile, turns: job.followups.length + 1,
    withdrawn, native: score(run.native), cam: score(run.cam) };
}

if (import.meta.main) {
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const http = process.argv.includes("--http"), explicit = process.argv.includes("--explicit");
  const noReader=process.argv.includes("--no-reader");
  if(explicit&&noReader)throw new Error("The explicit declaration includes a log reader.");
  const pos = process.argv.indexOf("--profile");
  const selected = profiles.filter(p => pos < 0 ? ["hot", "cold", "missing", "ttl2", "hot-cold"].includes(p) : process.argv[pos + 1] === p);
  if (!selected.length) throw new Error("Select --profile " + profiles.join(" | "));
  const runs = [];
  for (const profile of selected) for (const job of sessions) runs.push(await sessionWire(job, { profile, http, explicit, noReader }));
  console.log(JSON.stringify({ build: buildOf(), node: process.version, http, explicit,noReader,
    simulation: { prices: relative.base, imageTokens: 520, missingUsageBilling: "ttl2", switchAt: "follow3" }, runs },
    (k, v) => k === "rows" && !process.argv.includes("--full") ? undefined : v, 2));
}
