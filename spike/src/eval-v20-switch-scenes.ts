// Offline scripts. Only the first turn runs the listed tools. A pin takes
// effect after that turn, before any follow-up. Both recall and pin use
// one-based screenshot numbers, independent of the intervening text calls.
import { png } from "./testkit.ts";

type Item = Record<string, any>;
export type SwitchScene = {
  name: string; kind: "short" | "switch"; holdout: boolean; prompt: string;
  steps: { call: Item; result: Item }[]; drops: string[];
  notes: string[]; answer: string; pinned: number[];
  followups: { prompt: string; answer: string; recall?: number }[];
};

const colors = {
  green: [20, 153, 91], blue: [36, 112, 230], orange: [235, 132, 28], red: [212, 46, 63],
} satisfies Record<string, [number, number, number]>;
const shot = (page: string, width: number, dot: keyof typeof colors, detail: string) => ({ page, width, dot, detail });
const layout = (selector: string, count: number, overflow = 0) => ({ selector, count, overflow });
const command = (cmd: string, output: string) => ({ cmd, output });
const trace = (count: number, row: (n: number) => string) =>
  Array.from({ length: count }, (_, i) => row(i + 1)).join("\n");
type Action = ReturnType<typeof shot | typeof layout | typeof command>;
type Script = Omit<SwitchScene, "notes" | "steps" | "pinned" | "drops"> & {
  actions: Action[]; pinned?: number[]; drops?: string[];
};

// The app chrome and rows are stand-ins for transport. The status lamp
// used by the visual questions is real and independently sampled in tests.
function screenshot(view: ReturnType<typeof shot>) {
  const { width, page, dot } = view;
  const height = width < 300 ? 416 : Math.round(width * 0.625);
  let seed = [...page].reduce((n, c) => Math.imul(31, n) + c.charCodeAt(0), 1);
  const active = 1 + (seed >>> 0) % 5;
  const image = png(width, height, (x, y) => {
    if (y < 32) return (x - width + 18) ** 2 + (y - 16) ** 2 <= 64 ? colors[dot] : [35, 47, 68];
    if (x < 44) return Math.floor((y - 32) / 30) === active ? [156, 192, 246] : [225, 232, 240];
    const row = Math.floor((y - 32) / 32);
    if (x >= 56 && x < 84 && y % 32 >= 5 && y % 32 < 27) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return [seed >>> 24, seed >>> 16 & 255, seed >>> 8 & 255];
    }
    if (x >= 96 && x < width - 22 - 13 * (row % 4) && y % 32 >= 11 && y % 32 < 15) return [72, 88, 119];
    return row % 2 ? [248, 250, 252] : [255, 255, 255];
  });
  return [{ type: "input_image", image_url: "data:image/png;base64," + image.toString("base64") }];
}

function script({ actions, pinned = [], drops = [], ...job }: Script): SwitchScene {
  const steps: SwitchScene["steps"] = [], notes: string[] = [];
  let view: ReturnType<typeof shot> | undefined, logs = 0;
  function add(call_id: string, name: string, args: Item, output: string | Item[]) {
    steps.push({
      call: { type: "function_call", call_id, name, arguments: JSON.stringify(args) },
      result: { type: "function_call_output", call_id, output },
    });
  }
  for (const action of actions) {
    if ("page" in action) {
      view = action;
      const { page, width, detail } = view;
      const note = /\p{Script=Han}/u.test(page) ? `界面:${page}｜${detail}` : `screen: ${page} | ${detail}`;
      notes.push(`[//]: # (cam IMG-${String(notes.length + 1).padStart(3, "0")} ${note})`);
      add("s" + notes.length, "screenshot", { page, width }, screenshot(view));
    } else if ("selector" in action) {
      if (!view) throw new Error("Inspect a page only after opening it");
      const { page, width } = view;
      const { selector, count, overflow } = action;
      const text = trace(count, n => {
        const right = n === Math.ceil(count / 2) && overflow ? width + overflow : width - 12 - n % 9;
        return `${page} ${selector}:nth-child(${n}) x=56 y=${32 * n} right=${right} viewport=${width} overflowX=${Math.max(0, right - width)}px`;
      });
      add("t" + ++logs, "inspect_layout", { page, width, selector }, [{ type: "input_text", text }]);
    } else {
      const { cmd, output } = action;
      add("t" + ++logs, "exec_command", { cmd, max_output_tokens: 16000 },
        "Wall time: 0.7 seconds\nProcess exited with code 0\nOutput:\n" + output + "\n");
    }
  }
  return { ...job, pinned, drops, steps, notes };
}

const short: Script[] = [{
  name: "watch-port", kind: "short", holdout: false,
  prompt: "开发预览默认用哪个端口？只看配置，别启动服务。",
  actions: [command("rg -n 'port:' vite.config.ts", "14:  server: { port: 4178, strictPort: true },")],
  answer: "默认用 4178。端口占用时会报错。", followups: [],
}, {
  name: "sample-newlines", kind: "short", holdout: false,
  prompt: "Does the sample CSV in this checkout match the line endings in Git?",
  actions: [
    command("git ls-files --eol samples/orders.csv", "i/lf    w/crlf  attr/text eol=crlf     samples/orders.csv"),
    command("git check-attr eol -- samples/orders.csv", "samples/orders.csv: eol: crlf"),
  ],
  answer: "Git stores LF. Your working copy has CRLF, as specified by the checkout rule.",
  followups: [{ prompt: "Do I need to change it?", answer: "No. Leave the checkout rule in place." }],
}, {
  name: "sync-light", kind: "short", holdout: false,
  prompt: "帮我看一眼同步面板，右上角亮的是绿灯吗？",
  actions: [shot("云盘·同步状态", 384, "green", "列表上方有状态灯")],
  answer: "是，右上角亮着绿灯。", followups: [],
}, {
  name: "toolbar", kind: "short", holdout: false,
  prompt: "On the phone preview, is the status indicator above the list or in the first row?",
  actions: [shot("Studio · Queue", 248, "orange", "dark header above the queue")],
  answer: "It’s in the top bar above the list.",
  followups: [{ prompt: "Look again. Is it red or orange?", recall: 1, answer: "Orange." }],
}, {
  name: "task-tabs", kind: "short", holdout: false,
  prompt: "切一下任务列表的三个标签，看顶栏有没有跳动。",
  actions: [shot("工单·待办", 360, "blue", "待办列表"), shot("工单·处理中", 360, "blue", "处理中列表"),
    shot("工单·已完成", 360, "green", "完成记录")],
  answer: "三个标签的顶栏高度和位置一致。",
  followups: [{ prompt: "一句话给测试同学。", answer: "切换三个工单标签时，顶栏位置稳定。" }],
}, {
  name: "menu-width", kind: "short", holdout: false,
  prompt: "预览下横屏菜单，看看哪一行超出屏幕了。",
  actions: [shot("点餐·横屏菜单", 420, "orange", "菜品缩略图和标题"), layout(".dish", 12, 7)],
  answer: "第 6 行向右超出 7 像素。", followups: [],
}, {
  name: "locales", kind: "short", holdout: true,
  prompt: "法语翻译的导出按钮还空着吗？对照一下英文。",
  actions: [command("rg --no-heading export i18n/fr.json i18n/en.json",
    'i18n/fr.json:  "export": "Exporter",\ni18n/en.json:  "export": "Export",')],
  answer: "已经填了，法语是 Exporter，英语是 Export。", followups: [],
}, {
  name: "device-views", kind: "short", holdout: true,
  prompt: "Compare the list on the small scanner, tablet and desktop. Which view is tallest?",
  actions: [shot("Lab · Scanner", 240, "orange", "portrait list"), shot("Lab · Tablet", 320, "blue", "compact landscape list"),
    shot("Lab · Desktop", 432, "green", "wide landscape list")],
  drops: ["s3"], answer: "The scanner preview is tallest at 416 pixels.",
  followups: [{ prompt: "Check the tablet again. What color was the light in the top corner?", recall: 2, answer: "Blue." }],
}];

const transitions: Script[] = [{
  name: "invite-form", kind: "switch", holdout: false,
  prompt: "帮我走一遍小屏邀请流程，找出哪一页横向溢出。只预览，不发邀请。",
  actions: [
    shot("协作台·成员列表", 248, "green", "成员缩略图"), layout(".member", 160),
    shot("协作台·选择团队", 248, "green", "可选团队列表"), layout(".team", 212),
    shot("协作台·权限预览", 248, "red", "每项权限单独一行"), layout(".permission", 188, 14),
    shot("协作台·邀请确认", 248, "blue", "待确认成员"), layout(".recipient", 140),
  ],
  answer: "只有权限预览第 94 项超出右边界 14 像素。停在确认页，没有发送。",
  followups: [{ prompt: "直接写成一条缺陷摘要。", answer: "248 像素宽的权限预览中，第 94 项超出右边界 14 像素。" }],
}, {
  name: "subtitle-handoff", kind: "switch", holdout: false,
  prompt: "Review the caption previews and timing traces. Flag the first overlap in each reel.",
  actions: [
    shot("Cutroom · Reel A", 416, "green", "caption cues in playback order"),
    shot("Cutroom · Reel B", 416, "orange", "second reel cue list"),
    command("node cues.js --reel A --trace", trace(289, n =>
      `reel=A cue=${n} in_ms=${n * 1600} out_ms=${n * 1600 + 1520} gap_to_next_ms=80 status=ok`)),
    command("node cues.js --reel B --trace", trace(352, n =>
      `reel=B cue=${n} in_ms=${n * 1800} out_ms=${n * 1800 + (n === 157 ? 1860 : 1660)} gap_to_next_ms=${n === 157 ? -60 : 140}`)),
    shot("Cutroom · Reel C", 400, "green", "end credits and captions"),
    command("node cues.js --reel C --trace", trace(183, n =>
      `reel=C cue=${n} in_ms=${n * 2000} out_ms=${n * 2000 + 1930} gap_to_next_ms=70 status=ok`)),
  ],
  drops: ["t2"], answer: "Cue 157 in reel B overlaps cue 158 by 60 ms. A and C have no overlaps.",
  followups: [
    { prompt: "Write that up for the editor. Suggest a fix.", answer: "End cue 157 in reel B 60 ms earlier so cue 158 starts cleanly." },
    { prompt: "Include what passed.", answer: "Reels A and C passed. Shorten cue 157 in B by 60 ms and check playback." },
    { prompt: "Could you turn this into a checklist?", answer: "- Trim B cue 157 by 60 ms.\n- Replay the transition to cue 158.\n- Record A and C as passed." },
    { prompt: "Keep just the action items.", answer: "Trim cue 157 by 60 ms, then replay the transition to cue 158." },
  ],
}, {
  name: "invoice-batches", kind: "switch", holdout: false,
  prompt: "核对这三批发票预览和校验日志。先告诉我是哪一批有重复单号。",
  actions: ["甲", "乙", "丙"].flatMap((batch, i) => [
    shot("票夹·" + batch + "批预览", 368, i === 1 ? "orange" : "green", "发票缩略图列表"),
    command(`python audit.py --batch ${batch} --verbose`, trace(324, n =>
      `batch=${batch} row=${n} invoice=F${i + 1}-${i === 1 && n === 261 ? 208 : n} currency=CNY status=${i === 1 && n === 261 ? "duplicate_of_row_208" : "accepted"}`)),
  ]),
  drops: ["s2", "t3"], answer: "乙批第 261 行和第 208 行重复，单号都是 F2-208。",
  followups: [
    { prompt: "写给财务，别让人以为要直接删掉。", answer: "乙批单号 F2-208 对应第 208、261 行，请先核实是否重复录入，保留原记录。" },
    { prompt: "再看一下乙批那张图，右上角的圆点是什么颜色？", recall: 2, answer: "橙色。" },
    { prompt: "好，颜色不用写，给我个邮件标题就行。", answer: "请核实乙批发票 F2-208 的两条记录" },
  ],
}, {
  name: "sorter-console", kind: "switch", holdout: false,
  prompt: "Compare the sorting stations on both shifts. I’ll keep the night shift overview pinned for the handover.",
  actions: [
    shot("Sorter · Day shift", 440, "green", "station overview"), layout(".station", 224),
    shot("Sorter · Night shift", 440, "red", "night station overview"), layout(".station", 224, 11),
    shot("Sorter · Night detail", 320, "red", "individual lane readouts"), layout(".lane", 136),
    command("python sorter.py check --night --all", trace(288, n =>
      `station=${n} check=queue_age limit_ms=500 actual_ms=${n === 112 ? 827 : 50 + n} status=${n === 112 ? "timeout" : "ok"}`)),
  ],
  pinned: [2], drops: ["s3"], answer: "Station 112 exceeds the night overview by 11 px. Its 827 ms queue age is above the 500 ms limit.",
  followups: [
    { prompt: "Summarize the two issues separately.", answer: "Display issue — row 112 overflows by 11 px. Queue issue — station 112 is 327 ms over the limit." },
    { prompt: "Check the light on the pinned overview too.", recall: 2, answer: "The light is red." },
  ],
}, {
  name: "archive-search", kind: "switch", holdout: false,
  prompt: "资料库切换筛选条件后偶尔会丢结果。对比几次搜索的预览和命中记录。",
  actions: [
    shot("资料库·全部", 384, "blue", "全部分类"), shot("资料库·影像", 384, "green", "按影像筛选"),
    shot("资料库·录音", 384, "red", "按录音筛选"), shot("资料库·重置", 384, "green", "恢复默认筛选"),
    ...["all", "video", "audio", "reset"].map(filter =>
      command(`node search-audit.js --filter ${filter}`, trace(392, n =>
        `filter=${filter} page=${Math.ceil(n / 20)} rank=${n} key=SRC-${3200 + n} indexed=true rendered=${filter !== "audio" || n !== 72}`))),
  ],
  drops: ["t1", "t4"], answer: "录音筛选后的第 4 页缺少 SRC-3272。索引命中，列表没有渲染。",
  followups: [
    { prompt: "先回头看第一张截图，顶栏右边的点是什么颜色？", recall: 1, answer: "蓝色。" },
    { prompt: "写复现步骤，用列表。", answer: "1. 打开资料库。\n2. 从影像切到录音。\n3. 检查第 4 页是否缺少 SRC-3272。" },
  ],
}, {
  name: "shift-roster", kind: "switch", holdout: false,
  prompt: "小屏排班表每次切周都会挤到右边吗？看完这六周，先给个结论。我会固定首尾两周作对照。",
  actions: Array.from({ length: 6 }, (_, i) => [
    shot(`排班·第${i + 1}周`, 264, i === 2 ? "orange" : "blue", "工位与班次列表"),
    layout(".assignment", 176 + 12 * i, i === 2 ? 8 : 0),
  ]).flat(),
  pinned: [1, 6], drops: ["t2", "s5"], answer: "只有第 3 周出现横向溢出，第 100 行超出 8 像素。其余五周正常。",
  followups: [
    { prompt: "整理成验收记录，注明窗口宽度。", answer: "264 像素宽时，第 3 周第 100 行右侧溢出 8 像素。第 1、2、4、5、6 周通过。" },
    { prompt: "给开发留一句修复建议。", answer: "请检查第 3 周第 100 行的最小宽度，允许长班次名换行。" },
    { prompt: "改成英文，别猜原因。", answer: "At 264 px wide, row 100 of week 3 extends 8 px past the right edge." },
  ],
}, {
  name: "field-recorder", kind: "switch", holdout: true,
  prompt: "Check the recorder’s import previews against the local manifest. Which takes need a second transfer?",
  actions: [
    command("python manifest.py --card north", trace(251, n => `north/take_${n}.wav channels=2 sample_rate=48000 frames=${250000 + n * 512} copied=true`)),
    shot("Recorder · North card", 240, "green", "take list for north"),
    shot("Recorder · South card", 240, "orange", "take list for south"),
    command("python manifest.py --card south", trace(307, n => `south/take_${n}.wav channels=2 sample_rate=48000 frames=${450000 + n * 256} copied=${n !== 96 && n !== 224}`)),
    shot("Recorder · Retry queue", 240, "red", "pending transfers"),
    command("python compare.py --card south --frames", trace(307, n => {
      const frames = 450000 + n * 256;
      return `take=${n} input_frames=${frames} copied_frames=${n === 96 || n === 224 ? 0 : frames} card=south`;
    })),
  ],
  drops: ["s2", "t3"], answer: "Transfer takes 96 and 224 from the south card again. Both have zero frames in the destination.",
  followups: [
    { prompt: "Leave a short note for the sound team.", answer: "Please recopy south takes 96 and 224 and compare their frame counts before clearing the card." },
    { prompt: "Make that a single checklist item.", answer: "- Recopy and verify south takes 96 and 224." },
    { prompt: "One detail from the retry screen — what color is the top-right dot?", recall: 3, answer: "Red." },
  ],
}, {
  name: "exhibit-cards", kind: "switch", holdout: true,
  prompt: "展品卡在平板上切换语种会截字。请对照五个展区的页面和排版记录，我把入口厅那页固定了。",
  actions: [
    shot("展签·入口厅", 344, "blue", "入口厅展品目录"), layout(".caption-en", 192),
    shot("展签·织物区", 344, "orange", "织物展签"), layout(".caption-en", 260, 17), layout(".caption-zh", 260),
    shot("展签·陶器区", 344, "green", "陶器展签"), layout(".caption-en", 177),
    shot("展签·书画区", 344, "green", "书画展签"), layout(".caption-en", 212),
    shot("展签·特展区", 344, "green", "特展展签"), layout(".caption-en", 169),
  ],
  pinned: [1], answer: "织物区英文版第 130 张展签向右超出 17 像素，中文同一行正常。其余展区英文版未发现溢出。",
  followups: [{ prompt: "用给策展人看的语气写两句，不用列数据。", answer: "织物区有一张英文展签在平板上显示不全，中文版正常。建议调整后再核一次英文预览。" }],
}];

export const switchScenes: SwitchScene[] = [...short, ...transitions].map(script);
export { command, layout, script, shot, trace };
