// Fixed, offline tasks. The same actions, evidence questions and pauses run
// in every arm. Only the scripted responder knows the targets and answers.
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { profiles } from "./eval-v20-feedback-wire.ts";
import { sessionWire } from "./eval-v20-session-wire.ts";
import { command, script, shot, trace } from "./eval-v20-switch-scenes.ts";
import { relative } from "./eval-v20-upload.ts";

type Session = Parameters<typeof sessionWire>[0];
type Actions = Parameters<typeof script>[0]["actions"];
type Turn = Omit<Session["followups"][number], "work"> & { actions?: Actions };
const ask = (seconds: number, prompt: string, answer: string,
  extra: Pick<Turn, "actions" | "recall" | "lookup" | "withdraw"> = {}): Turn =>
  ({ pauseMs: seconds * 1000, prompt, answer, ...extra });

function task(name: string, first: Turn, ...later: Turn[]): Session {
  // Number the whole rollout before splitting batches, including text-only tools.
  const actions = [first, ...later].flatMap(t => t.actions ?? []);
  const job = script({ name, prompt: first.prompt, answer: first.answer, kind: "switch", holdout: true,
    actions, followups: [] });
  const steps = job.steps.slice(), notes = job.notes.slice();
  function batch(group: Actions) {
    return { steps: steps.splice(0, group.length), notes: notes.splice(0, group.filter(a => "page" in a).length) };
  }
  assert(first.actions?.length);
  return { ...job, ...batch(first.actions),
    followups: later.map(({ actions, ...turn }) => ({ ...turn, work: actions && batch(actions) })) };
}

const survey = (zone: string) => command(`python scan.py --zone ${zone}`, trace(312, n =>
  `zone=${zone} bed=${n} target_ml=500 measured_ml=${zone === "west" && n === 147 ? 270 : 500} cycle=morning`));
const glyphs = (face: string) => command(`node coverage.mjs ${face}`, trace(420, n =>
  `face=${face} glyph=${n} advance=${480 + n % 19} source=${face === "italic" && n === 238 ? "fallback" : "embedded"}`));

export const holdouts = [
  task("greenhouse-calibration",
    ask(0, "对照东西两区的温室仪表盘和早班采样表，找出灌水量不足的苗床。", "西区 147 号只收到 270 毫升，目标是 500 毫升。", { actions: [
      shot("东区早班", 438, "orange", "东区分区图"), survey("east"),
      shot("西区早班", 438, "blue", "西区分区图"), survey("west"),
    ] }),
    ask(15, "缺了多少？", "少了 230 毫升，相当于目标量的 46%。"),
    ask(72, "看一下阀门映射文件，写出对应的设备编号。", "西区 147 号对应 W-49。", { actions: [
      command("cat valves.csv", trace(312, n => `west,${n},W-${Math.ceil(n / 3)}`)),
    ] }),
    ask(37, "再调出阀门控制台，查这一路的运行记录。", "W-49 的执行时长比设定少 23 秒。", { actions: [
      shot("阀门控制台", 512, "green", "分路运行记录"),
      command("python timers.py --valve W-49", "valve=W-49 cycle=morning expected_s=50 actual_s=27"),
    ] }),
    ask(18, "帮我整理成两条现场检查事项。", "核对 W-49 的执行时长。复测西区 147 号的灌水量。"),
    ask(362, "把东区 147 号的早班记录原样抄给我当对照。", "zone=east bed=147 target_ml=500 measured_ml=500 cycle=morning",
      { lookup: { callId: "t1", line: 150 } }),
    ask(11, "不要再发送截图，只写异常设备编号。", "W-49", { withdraw: true }),
    ask(41, "再贴西区同一苗床的早班原始记录，仍然只用文字。", "zone=west bed=147 target_ml=500 measured_ml=270 cycle=morning",
      { lookup: { callId: "t2", line: 150 } }),
    ask(63, "可以重新看图了。西区早班分区图的右上角亮的是什么颜色？", "蓝色。", { recall: 2 }),
    ask(2700, "打开西区午班分区图，检查复测值。", "西区 147 号复测为 500 毫升。", { actions: [
      shot("西区午班", 438, "red", "西区分区图"),
      command("python scan.py --zone west --bed 147 --cycle noon", "zone=west bed=147 measured_ml=500 cycle=noon"),
    ] }),
    ask(17, "刚才午班图右上角的灯呢？", "红色。", { recall: 4 }),
    ask(28, "补一句说明，别把复测结果当成原因。", "午班复测达标，早班灌水不足的原因仍待确认。"),
    ask(58, "最后不要再发送截图。列出这次复测的前后读数。", "西区 147 号早班 270 毫升，午班 500 毫升。", { withdraw: true })),
  task("type-specimen",
    ask(0, "Open the five pages of the type specimen in order and confirm how many proof pages loaded.", "All five pages loaded.", {
      actions: ["Title", "Body", "Tables", "Captions", "Index"].map((page, i) =>
        shot(page, 396, (["red", "green", "blue", "orange", "green"] as const)[i], "first proof")),
    }),
    ask(33, "Read the print stylesheet and give me a point-size checklist for the proof strips.",
      trace(64, n => `Strip ${n} should print at ${n + 6} pt.`), { actions: [
        command("cat print.css", trace(64, n => `.strip-${n} { font-size: ${n + 6}pt; }`)),
      ] }),
    ask(66, "Inspect the italic detail and compare embedded glyph coverage in the regular and italic faces.",
      "Only glyph 238 in italic uses a fallback.", { actions: [
        glyphs("regular"), shot("Italic detail", 544, "red", "enlarged sample"), glyphs("italic"),
      ] }),
    ask(8, "Which color was the dot at the top right of the captions page in the first proof?", "Orange.", { recall: 4 }),
    ask(29, "Which strip should I print to check the 18 pt caption size?", "Strip 12."),
    ask(1560, "Quote the complete coverage record for glyph 238 in italic.", "face=italic glyph=238 advance=490 source=fallback",
      { lookup: { callId: "t3", line: 241 } }),
    ask(12, "And the matching row in regular?", "face=regular glyph=238 advance=490 source=embedded",
      { lookup: { callId: "t2", line: 241 } }),
    ask(55, "Write a short note for the foundry.", "Please check why glyph 238 falls back in italic but embeds in regular."),
    ask(14, "Mention the proof size.", "Please check glyph 238 at 18 pt. It falls back only in italic."),
    ask(23, "What color is the top-right indicator on the enlarged italic sample?", "Red.", { recall: 6 }),
    ask(9, "What about the one on the original tables page?", "Blue.", { recall: 3 }),
    ask(44, "Do not send screenshots. Give me just the issue title.", "Italic glyph 238 uses a fallback", { withdraw: true }),
    ask(21, "Append the proof size to that title.", "Italic glyph 238 uses a fallback (18 pt)")),
];

export async function checkHoldout(job: Session, options: Parameters<typeof sessionWire>[1]) {
  const result = await sessionWire(job, options);
  const { native, cam } = result;
  assert.equal(native.total.recalls, 0);
  const expected: string[][] = [];
  let withdrawn = false;
  for (let i = 0; i < result.turns; i++) {
    const turn = i ? "follow" + i : "work", f = job.followups[i - 1];
    if (f?.withdraw) withdrawn = true;
    if (f?.recall || f?.work) withdrawn = false;
    expected.push([turn, i ? turn : "start"]);
    for (const step of (i ? f.work : job)?.steps ?? []) expected.push([turn, step.call.call_id]);
    const rows = cam.rows.filter(r => r.turn === turn);
    if (withdrawn) assert(rows.every(r => !r.images.length), job.name + " " + turn);
    if (f?.recall) assert(rows.at(-1)!.images.some(id => id === "s" + f.recall || id === "fetch" + i));
  }
  for (const arm of [native, cam]) {
    assert.deepEqual(arm.rows.filter(r => r.label !== "recall").map(r => [r.turn, r.label]), expected);
    assert.equal(arm.total.cost, arm.rows.reduce((n, r) => n + 20 * r.input - 19 * r.cached + 100 * r.output, 0));
  }
  if (options.noReader) assert.equal(cam.logs + cam.logReads, 0);
  const imageFetches = cam.rows.filter(r => r.label === "recall" && r.images.includes(r.turn.replace(/^follow/, "fetch"))).length;
  const extraRequests = cam.total.requests - native.total.requests;
  assert.equal(extraRequests, imageFetches + cam.logReads);
  assert.equal(extraRequests, cam.total.recalls);
  return { ...result, extraRequests, imageFetches, costDelta: cam.total.cost! - native.total.cost! };
}

if (import.meta.main) {
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const { values } = parseArgs({ options: { profile: { type: "string", default: "ttl2" }, full: { type: "boolean" } } });
  const profile = profiles.find(p => p === values.profile);
  assert(profile, "Select --profile " + profiles.join(" | "));
  const runs = [];
  for (const http of [false, true]) for (const noReader of [false, true]) for (const job of holdouts)
    runs.push({ http, noReader, ...await checkHoldout(job, { http, noReader, profile }) });
  console.log(JSON.stringify({ build: buildOf(), node: process.version,
    simulation: { prices: relative.base, imageTokens: 520, missingUsageBilling: "ttl2" }, runs },
    (key, value) => key === "rows" && !values.full ? undefined : value, 2));
}
