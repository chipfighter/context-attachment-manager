// Synthetic work sessions. Each pause is the elapsed time since the last
// response, not a delay to sleep. Configuration changes persist from that
// request on. "after" inserts content only after the original screenshots.
import { command, layout, script, shot, trace, type SwitchScene } from "./eval-v20-switch-scenes.ts";

export type IdleFollowup = SwitchScene["followups"][number] & {
  pauseMs: number;
  reconnect?: boolean;
  change?: "instructions" | "tools" | "metadata" | "model" | "after";
};
export type IdleScene = Omit<SwitchScene, "followups"> & { followups: IdleFollowup[] };
type Scenario = Omit<Parameters<typeof script>[0], "followups"> & { followups: IdleFollowup[] };

const minute = 60, hour = 60 * minute;
function ask(seconds: number, prompt: string, answer: string,
    event: Pick<IdleFollowup, "recall" | "reconnect" | "change"> = {}): IdleFollowup {
  return { pauseMs: seconds * 1000, prompt, answer, ...event };
}

const cases: Scenario[] = [{
  name: "stamp-font", kind: "short", holdout: false,
  prompt: "标签模板里货号用的什么字体？只查样式。",
  actions: [command("rg -A2 '^.sku ' print/tag.css", ".sku {\n  font-family: 'IBM Plex Mono', monospace;\n  font-size: 11pt;")],
  answer: "货号用 IBM Plex Mono，字号 11 磅。",
  followups: [
    ask(13, "给印厂留句话。", "请将货号设为 11 磅 IBM Plex Mono。"),
    ask(81, "没装这个字体会怎么样？", "模板会退回到系统等宽字体，字形可能有差异。", { change: "metadata" }),
    ask(9 * minute, "把这个风险也写进备注。", "货号用 11 磅 IBM Plex Mono，缺少字体时会改用系统等宽字体，请核对打样。"),
  ],
}, {
  name: "talkback", kind: "short", holdout: false,
  prompt: "Where’s the little status light on the talkback console?",
  actions: [shot("Booth · Talkback", 376, "orange", "dark bar above the channel list")],
  answer: "It’s in the upper-right corner of the top bar.",
  followups: [
    ask(21, "How would you describe that to a new operator?", "Look just above the channel list, on the right."),
    ask(37 * minute, "I’m back in the booth. Check the preview again. Was the light red or orange?", "Orange.", { reconnect: true, recall: 1 }),
    ask(46, "Give me the label for a callout.", "Orange status light"),
  ],
}, {
  name: "piano-loops", kind: "switch", holdout: false,
  prompt: "练琴软件的循环点好像错了一拍。帮我对比三个练习段的预览和节拍事件。",
  actions: ["前奏", "主歌", "尾声"].flatMap((section, i) => [
    shot("慢练·" + section, 408, i === 1 ? "orange" : "green", "节拍和循环列表"),
    command(`node check-loop.mjs --part ${i + 1} --beats`, trace(192, n =>
      `part=${section} beat=${n} expected_tick=${480 * n} played_tick=${480 * (n + Number(i === 1 && n === 129))} bpm=90`)),
  ]),
  answer: "主歌第 129 拍的播放位置晚了 480 tick，正好一拍。前奏和尾声一致。",
  followups: [
    ask(12, "给我一句能复现的描述。", "用 90 BPM 播放主歌循环，检查第 129 拍是否晚一拍。"),
    ask(33, "把事件里两个值也写进去。", "主歌第 129 拍预期 61920 tick，实际播放位置是 62400 tick。"),
    ask(18, "给个标题。", "主歌循环第 129 拍播放延迟一拍"),
    ask(52, "补个验收条件。", "复测第 129 拍应落在 61920 tick，确认前奏和尾声仍对齐。"),
    ask(7, "合成一个简短的 issue。", "主歌循环晚一拍。以 90 BPM 复现，第 129 拍应为 61920 tick，实际为 62400。修复后复核三个片段。"),
  ],
}, {
  name: "book-fair", kind: "switch", holdout: false,
  prompt: "We’re preparing a pocket guide for a book fair. Which hall listings run off the mobile preview?",
  actions: ["East", "West", "North", "South"].flatMap(hall => [
    shot("Fair · " + hall, 264, hall === "West" ? "red" : "blue", "exhibitors grouped by booth"),
    layout(".exhibitor", 154, hall === "West" ? 19 : 0),
  ]),
  drops: ["t2"], answer: "The West Hall listing at row 77 extends 19 px past the right edge on a 264 px screen.",
  followups: [
    ask(28, "Put it in the release notes.", "Known issue — one West Hall listing is clipped on narrow screens."),
    ask(4 * minute, "Add what we tested.", "We checked four halls at 264 px. Only West Hall row 77 was clipped."),
    ask(2 * hour + 11 * minute, "The organizers want a public-facing version now.", "One West Hall entry may be cut off on smaller phones.", { reconnect: true, change: "instructions" }),
    ask(104, "What should visitors tell us if they run into it?", "Please tell us which listing you opened and what device you used."),
    ask(36, "Combine those two sentences.", "If a West Hall entry is cut off on your phone, please tell us the listing and device."),
    ask(41, "Do not send screenshots. Give me the final copy only.", "If a West Hall listing is clipped, please tell us the listing and device."),
  ],
}, {
  name: "theatre-seats", kind: "switch", holdout: false,
  prompt: "剧院座位表从池座切到楼座时，编号会不会跳过一排？请对照六个分区的图和导出记录。",
  actions: ["池座左", "池座中", "池座右", "楼座左", "楼座中", "楼座右"].flatMap((section, i) => [
    shot("选座·" + section, 360, i === 4 ? "red" : "green", "排号和座位列表"),
    command(`python seating.py audit --zone ${i + 1}`, trace(168, n =>
      `zone=${section} index=${n} row=${Math.ceil(n / 12) + Number(i === 4 && n > 84)} seat=${1 + (n - 1) % 12} seats_per_row=12`)),
  ]),
  drops: ["s3", "s6"], answer: "楼座中区从第 7 排直接跳到第 9 排。其他五区排号连续。",
  followups: [
    ask(19, "是少一排座位，还是编号漏了？", "每区都是 168 个座位，目前只能确认楼座中区排号不连续。"),
    ask(75, "写给票务同事，不要肯定有错。", "楼座中区未见第 8 排编号，请核实是否有意跳号。"),
    ask(11 * minute, "再核实下跳号前后的座位。", "第 84 个是 7 排 12 座，第 85 个是 9 排 1 座。", { change: "tools" }),
    ask(54, "回头看楼座中区那一张，右上角指示灯什么颜色？", "红色。", { recall: 5 }),
    ask(87, "给我一句方便搜工单的关键词。", "楼座中区 7 排 12 座后跳至 9 排 1 座"),
  ],
}, {
  name: "trail-miles", kind: "switch", holdout: false,
  prompt: "Check the two route previews against the waypoint list. The last distance on the ridge walk looks odd.",
  actions: [
    shot("Waybook · River", 272, "green", "river waypoint list"),
    shot("Waybook · Ridge", 272, "blue", "ridge waypoint list"),
    ...["river", "ridge"].map(path => command(`node compare.mjs --trail ${path}`, trace(225, n =>
      `trail=${path} waypoint=${n} distance_m=${n * 40} label_m=${path === "ridge" && n === 225 ? 900 : n * 40} source=walk.csv`))),
  ],
  answer: "The last ridge waypoint is 9,000 m from the start. The label shows 900 m. The river labels agree with the file.",
  followups: [
    ask(66, "Draft a correction for the map editor.", "Please update the final ridge label from 900 m to 9,000 m."),
    ask(84, "I added an editorial note below the preview. Keep the distances in kilometres instead.", "Please change the final ridge label from 0.9 km to 9 km.", { change: "after" }),
    ask(72, "Before I file it, check the ridge screen’s top-right light.", "Blue.", { recall: 2 }),
    ask(59, "Leave the light out of the report and cite the source.", "The ridge label shows 0.9 km at waypoint 225. The source file walk.csv gives 9 km."),
  ],
}, {
  name: "tram-clock", kind: "switch", holdout: false,
  prompt: "对照三站的时刻表预览，看看哪站的末班车时间超出了屏幕。第一站我已经固定了。",
  actions: [
    shot("电车·花园站", 256, "green", "发车时间列表"), layout(".last-departure", 194),
    shot("电车·湖滨站", 256, "orange", "工作日发车列表"), layout(".last-departure", 216, 12),
    shot("电车·广场站", 256, "blue", "站台发车列表"), layout(".last-departure", 168),
  ],
  pinned: [1], answer: "湖滨站第 108 项向右溢出 12 像素，另外两站没有溢出。",
  followups: [
    ask(9, "先提取一个问题标题。", "湖滨站末班车时间在小屏上显示不全"),
    ask(40, "有人说三站都有问题，给我一段复核记录。", "三个站点均按 256 像素宽复核，仅湖滨站第 108 项溢出 12 像素。", { change: "metadata" }),
    ask(23, "花园站固定的那张图，右上角是什么颜色？", "绿色。", { recall: 1 }),
    ask(22 * minute, "现在回来对一下湖滨站的状态点。", "湖滨站右上角是橙色。", { reconnect: true, recall: 2 }),
    ask(91, "只保留复核结论，别写状态灯。", "256 像素宽下仅湖滨站存在末班车时间显示不全的问题。"),
  ],
}, {
  name: "weave-pattern", kind: "switch", holdout: false,
  prompt: "Look through the weaving pattern previews and check the stitch totals before I share the draft.",
  actions: [
    shot("Loom · Border", 424, "green", "border row thumbnails"),
    shot("Loom · Motif", 424, "orange", "repeating motif rows"),
    command("python loom.py count --section border", trace(98, n => `section=border row=${n} expected=42 counted=42 yarn=linen`)),
    command("python loom.py count --section motif", trace(275, n => `section=motif row=${n} expected=84 counted=${n === 48 ? 83 : 84} yarn=cotton`)),
  ],
  answer: "Motif row 48 has 83 stitches instead of 84. The border totals match.",
  followups: [
    ask(16 * hour, "Picking this up the next morning. Where exactly did the count differ?", "Row 48 of the motif is one stitch short.", { reconnect: true }),
    ask(7 * minute, "Check the top corner of the motif preview. What colour was the dot?", "Orange.", { recall: 2 }),
    ask(17, "And the border preview?", "Green.", { recall: 1 }),
    ask(34, "Give me a reminder to put beside the chart.", "Recount motif row 48 before sharing. It should have 84 stitches."),
  ],
}, {
  name: "ferry-board", kind: "switch", holdout: false,
  prompt: "渡轮大屏有一行目的地挤出去了。帮忙看一下四种语言的预览，不用改文件。",
  actions: ["中文", "英语", "法语", "德语"].flatMap((lang, i) => [
    shot("码头·" + lang, 448, i === 3 ? "red" : "blue", "目的地与发船时刻"), layout(".destination", 182, i === 3 ? 22 : 0),
  ]),
  answer: "只有德语预览第 91 行超出 22 像素。其余三种语言均在边界内。",
  followups: [
    ask(24, "按测试记录写，语言和宽度要有。", "448 像素宽时，中文、英语、法语通过，德语第 91 行溢出 22 像素。", { change: "model" }),
    ask(29, "这个结论能推广到其他尺寸吗？", "暂时不能，只测了 448 像素宽。"),
    ask(142, "列两个下一步。", "增加几个屏幕宽度复测，再核对德语目的地的换行效果。"),
    ask(8, "简短点，适合站会。", "德语目的地在 448 像素宽时溢出，待补测其他尺寸。"),
    ask(42, "不要再发送截图，最后给一句英文版。", "One German destination overflows at 448 px. Other widths still need testing."),
  ],
}, {
  name: "retouch-queue", kind: "switch", holdout: false,
  prompt: "Compare the contact sheets with the local render queue. Tell me which exports to rerun.",
  actions: [
    command("node queue.mjs summary", "Three sheets, 180 frames each. Local draft renders."),
    ...["Dawn", "Clouds", "Rain"].flatMap(sheet => [
      shot("Proofs · " + sheet, 392, sheet === "Clouds" ? "red" : "green", "contact sheet thumbnails"),
      command(`node queue.mjs trace ${sheet}`, trace(180, n =>
        `sheet=${sheet} frame=${n} format=tiff expected_side=2048 actual_side=${sheet === "Clouds" && [27, 93].includes(n) ? 1024 : 2048}`)),
    ]),
  ],
  drops: ["t3"], answer: "Rerun Clouds frames 27 and 93. They rendered at 1024 px. All other frames have a 2048 px side.",
  followups: [
    ask(9, "Write a handover note.", "Rerender Clouds 27 and 93 at 2048 px."),
    ask(15, "Include the format.", "Rerender Clouds frames 27 and 93 as 2048 px TIFFs."),
    ask(22, "What was the current size again?", "Both are 1024 px.", { reconnect: true }),
    ask(58, "Can you add that to the note?", "Clouds 27 and 93 came out at 1024 px. Please rerender both as 2048 px TIFFs."),
    ask(34, "Make it a checklist.", "- Rerender Clouds 27 and 93.\n- Verify 2048 px TIFF output."),
    ask(78, "What passed?", "All 360 Dawn and Rain frames, plus the other 178 Clouds frames."),
    ask(40, "Put the totals first.", "538 of 540 frames passed. Rerender Clouds 27 and 93 at 2048 px."),
    ask(18, "Do not send screenshots. Give me the final task title.", "Rerender two undersized Clouds TIFFs"),
  ],
}];

// Distinct tasks reserved for evaluation, including a small control.
const holdout: Scenario[] = [{
  name: "quilting-cards", kind: "switch", holdout: true,
  prompt: "拼布课的材料卡现在有五种尺寸。看各张预览，检查裁切记录，确认哪种要改。",
  actions: [224, 252, 320, 352, 416].flatMap(width => [
    shot(`拼布·${width}版`, width, width === 224 ? "orange" : "green", "材料规格列表"),
    layout(".piece-size", 128, width === 224 ? 9 : 0),
  ]),
  answer: "224 像素版第 64 条向右超出 9 像素，其他四种尺寸没有溢出。",
  followups: [
    ask(125, "整理成课前排查清单。", "检查 224 像素版第 64 条，调整后复查全部五种尺寸。"),
    ask(73, "我把样式说明补在预览下面了。先给讲师一句话。", "最窄版有一条材料规格显示不全，建议上课前复查。", { change: "after" }),
    ask(23, "看一下最窄那张图的右上角，灯是红色的吗？", "灯是橙色。", { recall: 1 }),
    ask(3 * hour, "不要再发送截图，只给出要修的那一条。", "224 像素版第 64 条材料规格向右溢出 9 像素。", { reconnect: true }),
  ],
}, {
  name: "planetarium-show", kind: "switch", holdout: true,
  prompt: "The planetarium show has two projector feeds. Check the cue previews for any drift between them.",
  actions: [
    shot("Orbit · Dome", 440, "green", "dome cue list"),
    shot("Orbit · Horizon", 440, "red", "horizon cue list"),
    command("python compare_cues.py --range 1-260", trace(260, n =>
      `cue=${n} dome_frame=${n * 144} horizon_frame=${n * 144} frame_rate=24`)),
    command("python compare_cues.py --range 261-520", trace(260, n =>
      `cue=${n + 260} dome_frame=${(n + 260) * 144} horizon_frame=${(n + 260) * 144 + (n >= 154 ? 12 : 0)} frame_rate=24`)),
  ],
  drops: ["t1"], answer: "Starting at cue 414, the horizon feed is 12 frames late. At 24 fps, that’s half a second.",
  followups: [
    ask(32, "Give me the exact first frame pair.", "Cue 414 starts at frame 59616 on the dome and 59628 on the horizon."),
    ask(51 * hour, "We’re back after the weekend. Summarize the issue for the projectionist.", "The horizon feed runs half a second behind the dome from cue 414 onward.", { reconnect: true, change: "model" }),
    ask(95, "What color was the dome status light in that preview?", "Green.", { recall: 1 }),
    ask(18, "And on the horizon feed?", "Red.", { recall: 2 }),
    ask(186, "Do not send screenshots. Write the test to run at rehearsal.", "Play cues 413 and 414 across both feeds. Check for a 12-frame offset starting at cue 414."),
  ],
}, {
  name: "seed-catalogue", kind: "switch", holdout: true,
  prompt: "苗圃的种子目录要交印了。请看每组预览，核实新旧目录之间有没有漏项。我固定了香草那张图。",
  actions: ["花卉", "香草", "蔬菜"].flatMap((section, i) => [
    shot("苗圃·" + section, 384, i === 0 ? "red" : "green", "品种缩略图目录"),
    command(`node compare-index.js --section ${section}`, trace(237, n =>
      `section=${section} entry=${n} source_card=${i + 1}-${n} previous=true draft=${i !== 0 || n !== 179} edition=spring`)),
  ]),
  pinned: [2], answer: "花卉组第 179 项在新目录里缺失，原卡号 1-179。香草和蔬菜组没有漏项。",
  followups: [
    ask(14 * minute, "先拟一条内部校对意见。", "请对照原卡 1-179 核查春季目录花卉组是否漏收。", { change: "instructions" }),
    ask(67, "确认一下我固定的预览右上方的灯。", "绿色。", { recall: 2 }),
    ask(14, "原卡号别丢，语气再客气些。", "麻烦核对一下春季目录中的花卉原卡 1-179，确认是否需要补录。"),
    ask(96, "顺手写个可复查的步骤。", "查找原卡 1-179，对照春季目录花卉组第 179 项，再核实是否保留。", { change: "tools" }),
    ask(39, "给我一个六七个字的小标题。", "花卉目录复核"),
    ask(72, "最后看看花卉组预览的指示灯。", "红色。", { recall: 1 }),
  ],
}, {
  name: "badge-printer", kind: "short", holdout: true,
  prompt: "Compare the badge printer’s two preview modes. Does the status light move between them?",
  actions: [shot("Badges · Single", 336, "blue", "single badge list"), shot("Badges · Batch", 336, "green", "batch list")],
  answer: "The light stays in the same top-right position.",
  followups: [
    ask(37, "Does the first preview have a blue or a green light?", "Blue.", { recall: 1 }),
    ask(29, "What about the second?", "Green.", { recall: 2, reconnect: true, change: "metadata" }),
    ask(48, "Summarize that in one sentence.", "The light changes from blue to green without moving."),
  ],
}];

export const idleScenes: IdleScene[] = [...cases, ...holdout].map(job => ({ ...script(job), followups: job.followups }));
