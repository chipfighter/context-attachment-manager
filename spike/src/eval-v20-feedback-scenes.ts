// Independent synthetic work batches. Pauses are elapsed user time in
// seconds between replies. No future activity is part of the initial prompt.
import type { IdleFollowup, IdleScene } from "./eval-v20-idle-scenes.ts";
import { command, layout, script, shot, trace } from "./eval-v20-switch-scenes.ts";

type Job = Omit<Parameters<typeof script>[0], "followups"> & { followups: IdleFollowup[] };
const min = 60, hour = 60 * min;
const ask = (seconds: number, prompt: string, answer: string,
  event: Pick<IdleFollowup, "recall" | "reconnect" | "change"> = {}): IdleFollowup =>
  ({ pauseMs: 1000 * seconds, prompt, answer, ...event });

const batches: Job[] = [{
  name: "bike-return", kind: "switch", holdout: false,
  prompt: "有人还车后过了好一会儿才看到结束提示。比对四个测试站点的还车记录和终端预览，找出等得最久的那次。",
  actions: ["东门", "球场", "书店", "礼堂"].flatMap((site, i) => [
    shot("单车·" + site, 252, i === 2 ? "orange" : "green", "还车事件和最近订单"),
    command(`node kiosk.mjs latency --site ${site}`, trace(214, n =>
      `site=${site} event=return dock=${n % 18 + 1} ticket=${i + 1}-${n} lock=ok display_delay_ms=${i === 2 && n === 116 ? 8640 : 220 + n % 91}`)),
  ]),
  answer: "书店站记录 3-116 等了 8.64 秒才显示结束。锁车记录正常。",
  followups: [
    ask(18, "具体哪个车桩？", "书店站 9 号桩。"),
    ask(23, "客服想知道是不是锁没关。", "这条记录显示已锁车，延迟出现在结束提示上。"),
    ask(18, "写一句回复，别说技术细节。", "我们查到这次还车已锁好，屏幕上的结束提示出现得晚了些。"),
    ask(24, "补上等了多久。", "这次还车已经锁好，屏幕上的结束提示晚了约 9 秒。"),
    ask(18, "运营说工单里得保留精确值，另写一条内部备注。", "书店站 9 号桩，记录 3-116，锁车成功后 8.64 秒显示结束。"),
    ask(35, "给我一个不带站点的标题。", "还车成功后结束提示延迟"),
    ask(17, "不要再发送截图。只给我客服那一句。", "这次还车已经锁好，结束提示晚了约 9 秒才出现。"),
  ],
}, {
  name: "rubric-review", kind: "switch", holdout: false,
  prompt: "The teaching team says comments disappear in the exported rubric. Compare the draft, student preview and export for this practice class.",
  actions: [
    shot("Studio class · Draft", 408, "blue", "rubric criterion list"),
    shot("Studio class · Student view", 264, "green", "mobile grading cards"),
    command("python rubric.py check --view student", trace(328, n => `criterion=C${n} draft_chars=${n + 28} student_chars=${n + 28} visibility=published`)),
    shot("Studio class · Export", 360, "red", "exported criteria"),
    command("python rubric.py check --view pdf", trace(328, n =>
      `criterion=C${n} draft_chars=${n + 28} pdf_chars=${[103, 174].includes(n) ? 0 : n + 28} visibility=published`)),
  ],
  drops: ["s3"], answer: "Comments on C103 and C174 are present in the student preview but empty in the PDF.",
  followups: [
    ask(7 * min, "I checked the first item. How much text was missing?", "The PDF lost all 131 characters on C103."),
    ask(7 * min, "And the second one?", "C174 lost all 202 characters."),
    ask(6 * min + 40, "The team confirmed both. Write a note for instructors.", "Please use the online rubric for comments on C103 and C174 while we check the PDF export."),
    ask(7 * min, "Include the total so I can paste it into the bug report.", "Two of 328 criteria lost their comments in the PDF, a total of 333 characters."),
    ask(92, "Can you keep the workaround in there too?", "The PDF omits 333 characters across C103 and C174. Read those comments in the online rubric."),
  ],
}, {
  name: "rain-gauges", kind: "switch", holdout: false,
  prompt: "上周的降雨图里有个断点。核对三台雨量计的采样序列和面板，区分雨量为零和没收到数据。",
  actions: ["山脚", "坡地", "山顶"].flatMap((name, i) => [
    shot("观测站·" + name, 372, i === 1 ? "red" : "green", "采样列表和设备状态"),
    command(`python samples.py list --gauge ${i + 1}`, trace(288, n =>
      `gauge=${name} sample=${n} interval_minutes=5 received=${i !== 1 || n !== 125} mm=${i === 1 && n === 125 ? "null" : n % 9 === 0 ? "0.2" : "0.0"}`)),
  ]),
  answer: "坡地第 125 个采样点没有收到数据。它的读数为空，不能按零雨量处理。",
  followups: [
    ask(12 * min, "先核对山脚那张，顶栏的圆点什么颜色？", "绿色。", { recall: 1 }),
    ask(12 * min, "换成坡地那张呢？", "红色。", { recall: 2 }),
    ask(12 * min, "再回到山脚，确认它和坡地不一样。", "山脚是绿色，和坡地不同。", { recall: 1 }),
    ask(48, "图表上应该怎么标？", "在第 125 个点留空，标为缺测，保留相邻零雨量点。"),
    ask(13 * min, "写成周报脚注，说明采样间隔。", "采样间隔 5 分钟，坡地第 125 点缺测，图中留空。"),
    ask(35, "不要再发送截图，脚注再短一点。", "每 5 分钟采样，坡地第 125 点缺测。"),
  ],
}, {
  name: "puzzle-inventory", kind: "switch", holdout: false,
  prompt: "We split a 1,000-piece puzzle into five trays for a club event. Check the tray scans for missing or repeated numbers.",
  actions: ["A", "B", "C", "D", "E"].flatMap((tray, i) => [
    shot("Puzzle desk · Tray " + tray, 340, i === 3 ? "orange" : "blue", "piece thumbnails in scan order"),
    command(`node tray.js --scan ${tray}`, trace(200, n =>
      `tray=${tray} slot=${n} expected_piece=${200 * i + n} scanned_piece=${i === 3 && n === 161 ? 706 : 200 * i + n} read=ok`)),
  ]),
  drops: ["t1", "s4"], answer: "Tray D contains two scans of 706 and none of 761. The other trays match their lists.",
  followups: [
    ask(3 * min, "Which slots should I check first?", "Check D106 and D161."),
    ask(3 * min, "I found a bad sticker. Could this be just a scan issue?", "Yes. The scans alone don’t establish that a physical piece is missing."),
    ask(3 * min, "Make a quick note for whoever sets up next.", "Check the labels on D106 and D161, then rescan both pieces."),
    ask(42 * min, "Back at the table. What should D161 read?", "D161 should read 761.", { reconnect: true }),
    ask(3 * min, "That fixed it. Update the handover note.", "The D161 sticker was corrected. Confirm the final scan shows one 706 and one 761."),
  ],
}, {
  name: "bread-orders", kind: "switch", holdout: false,
  prompt: "把三家门店的面包预订预览和出炉计划对一下，看看哪天哪家少排了。",
  actions: [
    shot("烘焙坊·河西店", 344, "green", "每日预订批次"), shot("烘焙坊·广场店", 344, "green", "每日预订批次"),
    shot("烘焙坊·林荫店", 344, "orange", "每日预订批次"),
    ...["河西", "广场", "林荫"].map(site => command(`python plan.py --shop ${site} --days 7`, trace(210, n =>
      `shop=${site} day=${Math.ceil(n / 30)} batch=${(n - 1) % 30 + 1} sku=R${n} ordered=48 planned=${site === "林荫" && n === 97 ? 36 : 48}`))),
  ],
  answer: "林荫店第 4 天第 7 批少排了 12 个 R97，其他批次与预订数一致。",
  followups: [
    ask(21 * min, "补个信息，第 1 天是周一。帮我写给排产组。", "请检查林荫店周四第 7 批 R97，预订 48 个，计划只有 36 个。"),
    ask(21 * min, "仓库刚确认有 5 个可用，差多少？", "还差 7 个。"),
    ask(22 * min, "拆成给门店和给后厨两句话。", "门店请确认 5 个库存可用。后厨请为周四第 7 批补排 7 个 R97。"),
    ask(21 * min, "直接给我算式，我好录入。", "48 − 36 − 5 = 7"),
  ],
}, {
  name: "stop-motion", kind: "switch", holdout: false,
  prompt: "Check the contact sheets for the clay animation. Is the pause in the jump intentional, or did the export repeat a frame?",
  actions: [
    shot("Clay · Takeoff", 432, "green", "takeoff frames"), shot("Clay · Apex", 432, "orange", "jump frames"),
    command("node frames.js --manifest jump --first 1 --last 360", trace(360, n =>
      `output_frame=${n} input_still=jump_${n === 211 ? 210 : n}.png hold_requested=false fps=12`)),
    shot("Clay · Landing", 432, "green", "landing frames"),
    command("node frames.js --manifest jump --first 361 --last 720", trace(360, n =>
      `output_frame=${n + 360} input_still=jump_${n + 360}.png hold_requested=false fps=12`)),
  ],
  answer: "Frames 210 and 211 both use jump_210.png. No hold is requested. The export skips jump_211.png.",
  followups: [
    ask(39, "What’s the duration of that extra frame?", "About 83 ms at 12 fps."),
    ask(39, "I’m reviewing the apex sheet. Which colour is the status light?", "Orange.", { recall: 2 }),
    ask(44, "And the landing sheet?", "Green.", { recall: 3 }),
    ask(39, "The animator says the hold was never in the shot list. Write a fix note.", "Restore jump_211.png at frame 211 and review the jump at 12 fps.", { change: "metadata" }),
    ask(2 * hour, "Remind me which still is duplicated.", "jump_210.png appears twice.", { reconnect: true }),
    ask(2 * hour, "Do not send screenshots. Just the export checklist, please.", "Restore jump_211.png. Export at 12 fps. Check frames 210 and 211 for unique stills."),
  ],
}, {
  name: "board-record", kind: "switch", holdout: false,
  prompt: "围棋棋谱导入后，解说标签和手数好像对不上。按三个阶段的预览和解析记录定位第一处偏差。",
  actions: ["布局", "中盘", "收官"].flatMap((stage, i) => [
    shot("棋谱·" + stage, 384, i ? "orange" : "green", "手数和解说缩略卡"),
    command(`node review.js --section ${stage}`, trace(96, n => {
      const move = i * 96 + n;
      return `section=${stage} source_move=${move} imported_move=${move} comment_anchor=${move + Number(move >= 142)} source_path=main comment_id=K${move}`;
    })),
  ]),
  answer: "从中盘第 142 手开始，解说挂到了下一手。落子记录本身与原谱一致。",
  followups: [
    ask(95, "第 141 手对得上吗？", "对得上，K141 仍挂在第 141 手。"),
    ask(95, "收官还偏吗？", "还偏一手，收官最后的 K288 挂到了 289。"),
    ask(96, "给开发写一条最小复现。", "导入主线第 141 和 142 手，检查 K141 与 K142 的挂接位置。"),
    ask(95, "只截两手可能重现不了，换成整份棋谱。", "导入完整主线，比较 K141 和 K142，确认 K142 是否错挂到 143。"),
    ask(95, "多写一个验收点。", "修复后复查 K288 应挂在第 288 手，落子顺序不变。"),
    ask(88, "这个问题能断言是解析器造成的吗？", "目前只能确认导入结果有偏差，无法区分解析和展示阶段。"),
    ask(92, "那就删掉关于原因的猜测。", "完整导入后，从 K142 开始解说错后一手，落子顺序正常。"),
    ask(95, "翻成英文给维护者。", "After a full import, comments from K142 onward appear one move late. The moves are in order."),
    ask(95, "不要再发送截图，英文标题就够了。", "Imported comments drift by one move from K142"),
  ],
}, {
  name: "glaze-trials", kind: "switch", holdout: false,
  prompt: "Compare the three glaze test boards with the sample register. I’ve pinned the satin board for reference.",
  actions: ["Matte", "Satin", "Gloss"].flatMap(board => [
    shot("Kiln · " + board, 404, board === "Satin" ? "blue" : board === "Matte" ? "orange" : "green", "sample tiles by register number"),
    command(`python swatches.py compare --finish ${board}`, trace(271, n =>
      `finish=${board} tile=${n} registered=G${n} board_label=G${board === "Matte" && n === 191 ? 119 : n} batch=B4`)),
  ]),
  pinned: [2], answer: "Matte tile 191 is labelled G119 in the preview. The register says G191. Satin and gloss agree.",
  followups: [
    ask(32 * min, "What was the light on the pinned board?", "Blue.", { recall: 2 }),
    ask(32 * min, "Check the same corner on matte.", "Orange.", { recall: 1 }),
    ask(32 * min, "Now gloss, please.", "Green.", { recall: 3 }),
    ask(31 * min, "Double-check the pinned board against those two.", "The pinned board has a blue light, distinct from both.", { recall: 2 }),
    ask(15 * hour, "I’m going through the physical samples today. Which two labels should I compare?", "Compare G119 and G191 on the matte board, starting with tile 191.", { reconnect: true }),
  ],
}, {
  name: "plotter-pass", kind: "switch", holdout: false,
  prompt: "绘图仪预览里有段线条像是画了两遍。请对照四个图层的路径和预览，先别重新出图。",
  actions: ["网格", "轮廓", "标注", "图例"].flatMap((layer, i) => [
    shot("绘图·" + layer, 416, i === 1 ? "red" : "blue", "路径列表和线型"),
    command(`python pathcheck.py --layer ${i + 1}`, trace(238, n =>
      `layer=${layer} segment=${n} pen=${i + 1} expected_passes=1 actual_passes=${i === 1 && n === 203 ? 2 : 1} length_mm=${10 + n % 29}`)),
  ]),
  drops: ["s2", "t4"], answer: "轮廓层第 203 段走了两遍，其他路径都只走一次。",
  followups: [
    ask(5 * min + 36, "多走了多长？", "第 203 段长 10 毫米，多走了一遍就是 10 毫米。"),
    ask(5 * min + 35, "用的是哪支笔？", "轮廓层用 2 号笔。"),
    ask(5 * min + 36, "给工作室写个返工单。", "请核对轮廓层第 203 段，2 号笔重复绘制了 10 毫米。"),
    ask(27 * min, "补充下，我换过图纸，先只查路径。", "先检查轮廓层 203 段的重复指令，暂不重新出图。", { change: "after" }),
    ask(27 * min, "不要再发送截图。保留图层、笔号、段号三项。", "轮廓层，2 号笔，第 203 段。"),
  ],
}];

const reserved: Job[] = [{
  name: "agility-finals", kind: "switch", holdout: true,
  prompt: "Audit the practice agility results before we post the club standings. Are any penalties missing from the displayed times?",
  actions: ["Novice", "Open", "Masters"].flatMap(group => [
    shot("Course · " + group, 368, group === "Open" ? "red" : "green", "timing slips by run"),
    command(`node score.mjs --group ${group}`, trace(221, n => {
      const ms = 32100 + 11 * n, penalty = n % 17 ? 0 : 5000;
      return `class=${group} run=${n} raw_ms=${ms} penalty_ms=${penalty} displayed_ms=${ms + (group === "Open" && n === 136 ? 0 : penalty)}`;
    })),
  ]),
  answer: "Open run 136 is missing 5 seconds. Its raw time is 33.596 s, so the adjusted time should be 38.596 s.",
  followups: [
    ask(14 * min, "Give the timekeeper one line to check.", "Please check the 5-second penalty on Open run 136 against the timing slip."),
    ask(14 * min, "The slip just came in. Penalty confirmed. Write the correction.", "Adjust Open run 136 from 33.596 s to 38.596 s."),
    ask(14 * min, "What was the status light in the Open preview?", "Red.", { recall: 2 }),
    ask(14 * min, "Check Masters too.", "Green.", { recall: 3 }),
    ask(52 * min, "Do not send screenshots. Just the corrected result for the club board.", "Open run 136 — 38.596 s including the 5-second penalty.", { reconnect: true }),
  ],
}, {
  name: "dictionary-index", kind: "switch", holdout: true,
  prompt: "帮我复核双语词典的分栏预览和索引记录，长词条有没有跑出边界？",
  actions: [
    shot("词典·单栏释义", 352, "green", "释义条目"), layout(".definition", 249),
    shot("词典·双栏词头", 352, "orange", "双栏词头索引"), layout(".headword", 249, 16),
    shot("词典·双栏例句", 352, "blue", "例句索引"), layout(".example", 249),
    command("node terms.js --longest-per-row", trace(249, n => `row=${n} term_id=T${500 + n} glyph_count=${n === 125 ? 31 : 12 + n % 6} wrap=disabled`)),
  ],
  drops: ["s3"], answer: "双栏词头第 125 行的 T625 超出 16 像素。该词条有 31 个字符，未启用换行。",
  followups: [
    ask(42, "先写给排版的人。", "请处理双栏索引的 T625，第 125 行右边溢出 16 像素。"),
    ask(42, "加上预览的宽度。", "352 像素宽的双栏索引中，T625 向右溢出 16 像素。"),
    ask(42, "编辑刚确认不能拆词，换个调整建议。", "可以增加词头栏宽度，并复查例句栏是否受影响。"),
    ask(41, "还要留一份英文意见。", "Widen the headword column for T625 without splitting the word, then recheck the examples."),
    ask(8 * min, "告诉我单栏和例句栏查过没有。", "都查过，这两组各 249 条记录没有横向溢出。", { change: "tools" }),
    ask(8 * min, "把已通过和待修复分开写。", "已通过：单栏释义、双栏例句。待修复：双栏词头 T625。"),
  ],
}, {
  name: "radio-chapters", kind: "switch", holdout: true,
  prompt: "Compare the audio guide’s chapter lists with the export manifest. A listener says one chapter jumps back to the opening.",
  actions: [
    shot("Radio walk · Master", 432, "blue", "master list of chapter markers"),
    command("node chapters.js inspect --format master", trace(301, n =>
      `format=master chapter=${n} title=Stop-${n} expected_start_s=${48 * (n - 1)} seek_s=${48 * (n - 1)}`)),
    shot("Radio walk · Web", 284, "green", "browser chapter list"),
    shot("Radio walk · Download", 284, "orange", "downloaded chapter list"),
    ...["web", "download"].map(format => command(`node chapters.js inspect --format ${format}`, trace(301, n =>
      `format=${format} chapter=${n} title=Stop-${n} expected_start_s=${48 * (n - 1)} seek_s=${format === "download" && n === 181 ? 0 : 48 * (n - 1)}`))),
  ],
  answer: "In the download, chapter 181 seeks to zero. Both the web player and master file point to 8640 seconds.",
  followups: [
    ask(9 * min, "What time should that display?", "02:24:00."),
    ask(9 * min, "Put together a support response.", "Chapter 181 currently restarts the download. In the meantime, open chapter 181 in the web player."),
    ask(9 * min, "One listener is offline. Give them the manual seek time.", "In your downloaded copy, move the playhead to 02:24:00 for chapter 181."),
    ask(19 * hour, "Back on shift. Check the top-right indicator in the web view.", "Green.", { reconnect: true, recall: 2 }),
    ask(19 * hour, "And the download view?", "Orange.", { reconnect: true, recall: 3 }),
    ask(9 * min, "Would the same workaround apply to the web version?", "No workaround is needed there. Chapter 181 already seeks to the correct time."),
    ask(9 * min, "Do not send screenshots. One sentence for the offline help page.", "For chapter 181 in the download, seek manually to 02:24:00."),
  ],
}];

const controls: Job[] = [{
  name: "paper-size", kind: "short", holdout: false,
  prompt: "What page size does the zine template use?",
  actions: [command("rg '@page' zine.css", "@page { size: A5; margin: 12mm; }")],
  answer: "A5, with 12 mm margins.", followups: [],
}, {
  name: "metronome", kind: "short", holdout: false,
  prompt: "帮我看一下节拍器预览，顶栏的灯现在是什么颜色？",
  actions: [shot("节拍器·练习模式", 264, "blue", "练习列表上方有指示灯")],
  answer: "蓝色。", followups: [],
}, {
  name: "parcel-scale", kind: "short", holdout: true,
  prompt: "Compare the scale’s idle and weighing screens. Does the indicator move?",
  actions: [shot("Scale · Idle", 320, "green", "empty scale history"), shot("Scale · Weighing", 320, "orange", "recent weight entries")],
  answer: "The indicator stays in the upper-right corner.",
  followups: [
    ask(28, "What colour is it while weighing?", "Orange.", { recall: 2 }),
    ask(28, "Can you check idle once more?", "Green.", { recall: 1 }),
  ],
}];

export const feedbackScenes: IdleScene[] = [...batches, ...reserved, ...controls]
  .map(job => ({ ...script(job), followups: job.followups }));
