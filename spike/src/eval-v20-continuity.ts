import { session } from "./eval-v20-field.ts";
import type { Workload } from "./eval-v20-workloads.ts";

// Synthetic scripts. A variant selects a brief and a handoff, independent of
// playback. Image numbers are local to one conversation and only label answers.
type Run = ReturnType<typeof session>;
type Script = (run: Run, variant: number) => void;

// One uninterrupted user request drives the entire planetarium rehearsal.
// The first pass records only whether constellation names flicker.
const dome: Script = ({ ask, capture, steps, tool }, v) => {
  const route = [
    ["月球", "木星", "火星", "土星", "金星", "太阳"],
    ["北斗七星", "北极星", "仙后座", "仙女座", "昴星团", "猎户座", "天狼星"],
    ["织女星", "天津四", "牛郎星", "天鹅座", "天琴座", "天鹰座", "天蝎座", "人马座"],
  ][v];
  ask(`在球幕模拟器里按节目单走一遍${route.join("、")}。每站都试一下开关星座线和拉近拉远，先只报哪几站的星座名闪了。`, 67);
  tool(1680, 63);
  const stops = route.map((star, i) => {
    capture(`从节目单切到「${star}」。`);
    const wide = capture("等镜头停稳。");
    const lines = capture("打开星座连线。");
    capture("推到特写。");
    const close = capture("等星表的细节加载完。");
    // One deep zoom stalls on the remote projector.
    if (i === [1, 4, 2][v]) steps.at(-1)!.reset = true;
    capture("关掉连线。");
    capture("拉回全景，等下一站。", false, i === route.length - 1 ? 163 : 48);
    return { wide, lines, close };
  });
  const [first, second, third] = stops;
  ask("前三站刚停稳的时候，地平线上的时间分别是多少？", 65, first.wide, second.wide, third.wide);
  ask("按这三个时间给开场写一段串词。", 185);
  ask("把具体时间拿掉，留一处停顿给主持人。", 141);
  ask("第二站开了连线以后，哪两个字被线穿过去了？", 36, second.lines);
  ask("拉近以后还是这样吗？", 39, second.close);
  ask("调出这场的字幕轨和镜头关键帧，找个挪字幕的时机。", 74);
  tool(8450, 125);
  tool(2380, 296);
  if (v === 0) {
    ask("整理成彩排记录，最后加一句下次再看什么。", 247);
    return;
  }
  ask("后半场也看看。倒数三站开连线时，右下角的图例各有几行？按播放顺序报。", 56,
    ...stops.slice(-3).map(stop => stop.lines));
  ask("把行数写进场记，再起草一版收尾。", 179);
  ask("先在副本里试试第二站挪字幕的方案，给我看预演效果。", 60);
  tool(1030, 112);
  capture("跳回第二站。");
  const corrected = capture("按原节奏打开连线。", false, 133);
  if (v === 1) {
    ask("把调整前后字幕离底边的距离也比一下。", 65, second.lines, corrected);
    ask("用一句话说说刚才改了什么。", 58);
    return;
  }
  ask("还是原来的位置好。只把原先那一站的字缩小，跑一次片头。", 84);
  tool(425, 71);
  const opening = capture("播放到第一站停稳。");
  capture("切入第二站。");
  const smaller = capture("打开连线看小字版。");
  ask("把原版、挪过位置的和缩小的放在一起看，哪一版的字幕挡星星最少？", 165,
    second.lines, corrected, smaller);
  ask("第一站没跟着缩小吧？看看两次停稳时的字号。", 73, first.wide, opening);
  ask("把结论放在彩排记录最上面。", 106);
};

// The pattern compiler emits stitch counts and row-by-row traces. The photos
// supply construction details that aren't part of the numerical test output.
const knitting: Script = ({ ask, upload, tool, steps }, v) => {
  const garment = ["cardigan", "hoodie", "pullover"][v];
  const [front, back, sleeve] = upload(`Here's the sample ${garment} from the front, back and sleeve side. Just identify the main stitch.`, 3, 43);
  const samples = upload("These are the six washed swatches in yarn order. List the yarn names only.", 6, 95);
  ask("Which is closer to the texture on the front, the second swatch or the last one?", 106,
    front, samples[1], samples[5]);
  ask("Go with the second yarn. Draft a short materials note without quantities.", 92);
  ask("Make that a bullet list. Put the care instructions first.", 94);
  ask("Run the size chart through the pattern compiler and explain the warnings.", 65);
  tool(3320, 118);
  tool(9730, 312);
  const sections = ["hem", "body", "underarm split", "shoulders", "neckline", "sleeve cap", "cuffs",
    ...[["button bands"], ["hood", "drawstring channel"], []][v]];
  for (const section of sections) {
    ask(`Check the ${section} math for every size. Fix rounding errors in the pattern source and rerun the counts.`, 71);
    tool(1340 + section.length * 82, 89); // pattern source
    tool(section === "body" || section === "sleeve cap" ? 11560 : 2260, 228); // row trace
    if (section === ["body", "sleeve cap", "shoulders"][v]) steps.at(-1)!.reset = true;
    tool(395, 62); // patch result
    tool(1730, 165); // counts by size
    if (section === "shoulders") {
      ask("What kind of seam can you see across the back of the sample?", 82, back);
      ask("Add a note about that seam for anyone knitting the largest size.", 124);
    }
  }
  ask("Sum up the changes for the test knitters. Skip the compiler details.", 211);
  ask("How many rows of ribbing are visible at the wrist?", 32, sleeve);
  ask("And how wide is each rib in stitches?", 35, sleeve);
  ask("Use those numbers in a note about matching the sample.", 91);
  ask("Read me the gauge labels on the first three swatches in yarn order.", 87,
    samples[0], samples[1], samples[2]);
  ask("Which of those three has the most stitches per inch?", 61);
  if (v === 2) {
    ask("Give me a plain text version of the release notes.", 206);
    return;
  }
  const [newFront, newSleeve] = upload("The tester sent a front view and a cuff detail. Does the new cuff flare more than the original?", 2, 95, sleeve);
  ask("What about the spacing of the increases on the two fronts?", 127, front, newFront);
  ask("Turn both observations into a friendly reply.", 172);
  if (v === 0) return;
  ask("Wait, is that a second strand running through the tester's cuff?", 41, newSleeve);
  ask("Ask about that first, then mention the fit.", 150);
  ask("Run a final check on the hood shaping and export the pattern.", 52);
  tool(5860, 147);
  tool(578, 95);
  ask("Include the export filename in the reply.", 163);
};

// A booth has one design board and two independent renders. Later questions
// distinguish the board, the initial model and the revised model.
const booths: Script = ({ ask, upload, capture, tool, steps }, v) => {
  const rooms = [
    ["插画", "版画", "装帧", "独立杂志"],
    ["唱片", "磁带", "耳机试听", "合成器", "现场录音"],
    ["木工", "藤编", "手织", "染布", "皮具", "灯具"],
  ][v];
  const [plan] = upload("这是快闪展的平面图，帮我列一下各展位编号。", 1, 99);
  ask("把模型里的展位按编号排好，先检查外链和缺失的材质。", 71);
  tool(7340, 140);
  tool(1740, 169);
  const previews = rooms.map((room, i) => {
    const [board, detail] = upload(`${room}区的正面效果图和展架详图。记下主色就好。`, 2, 45);
    ask(`在模型里单独显示${room}区，出一个正视图和一个入口视角。`, 55);
    tool(760, 72);
    const front = capture(`渲染${room}区正视图。`);
    const entry = capture("切到入口相机。");
    if (i === [2, 0, 4][v]) steps.at(-1)!.reset = true; // remote render completes after reconnect
    ask("正面看过去，模型里展架的高度跟效果图差多少？", 105, front, board);
    ask("按这个差值调回去，先别动灯。再从入口看一次。", 63);
    tool(1510, 116);
    tool(335, 72);
    const revised = capture("刷新入口视角。");
    ask("刚改完的和没改的比，后排的桌牌哪块露出来了？", 104, revised, entry);
    ask(`把刚说的变化记到${room}区的施工备注里。`, 87);
    return { detail, revised, entry };
  });
  const [a, b, c] = previews;
  ask("按前三个区的顺序报一下展架详图上的板厚。", 55, a.detail, b.detail, c.detail);
  ask("把三条合成一句给木工。", 82);
  if (v === 0) return;
  ask("最初平面图上，北边那条走道标的净宽是多少？", 33, plan);
  ask("从模型里导出展位尺寸，算算还剩多少余量。", 58);
  tool(9180, 237);
  if (v === 1) {
    ask("最后两个区改完以后的入口视角里，墙上的字哪个更容易读？", 130,
      previews.at(-2)!.revised, previews.at(-1)!.revised);
    ask("把原因也写进相应的施工备注。", 97);
    return;
  }
  ask("先恢复藤编区原来的高度，其他不动。从入口再渲一次。", 83);
  tool(1730, 70);
  const restored = capture("渲染恢复后的藤编区。");
  ask("和藤编区第一次的入口视角比，有没有哪盏灯的位置变了？", 102, b.entry, restored);
  ask("导出最终版展位表，标清哪一项撤回了。", 85);
  tool(1340, 170);
};

// Shared openings deliberately leave some details out of the answer. A later
// question can need the image, a recorded value, or neither.
function timer({ ask, capture }: Run) {
  ask("帮我打开计时器，只报还剩多少分钟。", 34);
  return capture("打开计时器。", true, 12);
}

function queue({ ask, capture }: Run) {
  ask("Open the print queue and tell me just the name of the first job.", 30);
  return capture("Show the queue.", false, 19);
}

const brief: Script[] = [
  s => { const clock = timer(s); s.ask("它在走还是停了？", 15, clock); },
  s => { timer(s); s.ask("刚才报的分钟数换成秒是多少？", 32); },
  s => {
    const clock = timer(s);
    s.ask("下面那行小字是什么？", 20, clock);
    s.ask("旁边那个铃铛是划掉的吗？", 18, clock);
  },
  s => { timer(s); s.ask("算了，给我一句提醒大家休息的话。", 36); },
  s => { const job = queue(s); s.ask("How many copies are they printing?", 17, job); },
  s => { queue(s); s.ask("Spell that filename out for me.", 32); },
  s => {
    const job = queue(s);
    s.ask("Which printer is that going to?", 23, job);
    s.ask("Is there anything else waiting behind it?", 27, job);
    s.ask("Put what you found into a message for the front desk.", 67);
  },
  s => {
    const job = queue(s);
    s.ask("Write a note asking them to cancel it.", 48);
    s.ask("Actually, hold off. Has it even started?", 24, job);
  },
  ({ ask, capture }) => {
    ask("看下收音机调到了哪个台，只要台名。", 39);
    const dial = capture("打开收音机面板。", true, 14);
    ask("多少兆赫？", 15, dial);
    ask("把台名和频率放一行。", 22);
  },
  ({ ask, capture, tool }) => {
    ask("看看同步完了没，再查日志里最后一次成功的时间。", 42);
    const status = capture("展开同步状态。");
    tool(3910, 61);
    ask("上面那个小圆点是黄的还是绿的？", 17, status);
    ask("日志里那个时间换成北京时间呢？", 37);
  },
  ({ ask, capture }) => {
    ask("Check whether shuffle is on. Just yes or no.", 30);
    const player = capture("Show the player.", true, 7);
    ask("What's the track called?", 24, player);
    ask("And who's it by?", 27, player);
    ask("Give me a search phrase with both.", 29);
    ask("Leave the artist out after all.", 17);
  },
  ({ ask, capture }) => {
    ask("打开本周日历，记下周五下午最后一场会的起止时间。", 44);
    capture("显示周视图。", false, 35);
    ask("就按刚记下的时间算，一共开多久？", 36);
    ask("改成小时表示。", 16);
  },
  ({ upload, ask }) => {
    const [menu] = upload("Just read me the soup of the day.", 1, 21);
    ask("Does it come with bread?", 28, menu);
  },
  ({ ask, capture }) => {
    ask("看看蓝牙开没开。", 29);
    capture("打开快速设置。", true, 11);
  },
  ({ ask }) => { ask("帮我把“午休期间请勿打扰”写得亲切些。", 35); },
  ({ ask, tool }) => {
    ask("Check the build log for the final bundle size.", 40);
    tool(5330, 37);
    ask("How does that compare with our 2 MB budget?", 57);
  },
];

export function continuity(): Workload[] {
  function run(family: string, script: Script, variant: number): Workload {
    const conversation = session(48);
    script(conversation, variant);
    const seed = variant + 1;
    return { name: `continuity-${family}-${seed}`, family, seed, steps: conversation.steps };
  }
  const long = Object.entries({ dome, knitting, booths }).flatMap(([family, script]) =>
    [0, 1, 2].map(v => run(family, script, v)));
  return [...long, ...brief.map((script, i) => run("quick-look", script, i))];
}
