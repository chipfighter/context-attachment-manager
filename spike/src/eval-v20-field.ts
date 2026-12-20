import { reviewCue } from "./eval-v20-cue.ts";
import type { Workload, WorkStep } from "./eval-v20-workloads.ts";

// Synthetic scripts based on README_CN.md (use cases), docs/spec.md (tool turns),
// eval/benchmarks/README_CN.md and eval/validation/retrieval/README_CN.md.
// Each script ends at its own handoff, answer or interruption. No padding or
// score-dependent stopping. The seed selects a scripted branch, not a measured frequency.
export function session(captureOutput=46) {
  const steps: WorkStep[] = [];
  let seen = 0;
  // Approximate user text plus request framing. Tool results have separate budgets.
  function words(prompt: string) {
    return 14 + Math.ceil(prompt.length * (/[\u4e00-\u9fff]/.test(prompt) ? 1 : 0.28));
  }
  function ask(prompt: string, output: number, ...targets: number[]) {
    steps.push({ kind: "text", images: 0, imageTokens: 0, imageBytes: 0,
      text: words(prompt), prompt, output, cue: reviewCue(prompt), targets,
      phase: targets.length ? "compare" : "text" });
  }
  function tool(text: number, output: number) {
    steps.push({ kind: "text", images: 0, imageTokens: 0, imageBytes: 0,
      text, prompt: "", sameTurn: true, output, cue: "neutral", targets: [], phase: "text" });
  }
  function upload(prompt: string, images: number, output: number, ...targets: number[]) {
    const first = seen;
    seen += images;
    steps.push({ kind: "upload", images, imageTokens: images > 4 ? 610 : 1090,
      imageBytes: (images > 4 ? 168 : 436) * 1024, text: words(prompt), prompt, output,
      cue: reviewCue(prompt), targets, phase: "compare" });
    return Array.from({ length: images }, (_, i) => first + i);
  }
  // A capture is a tool result. Its prompt describes the action in the current turn.
  function capture(prompt: string, mobile = false, output = captureOutput) {
    steps.push({ kind: "capture", images: 1, imageTokens: mobile ? 520 : 960,
      imageBytes: (mobile ? 92 : 224) * 1024, text: 52 + words(prompt), prompt, output,
      cue: "capture", targets: [], phase: "capture" });
    return seen++;
  }
  return { steps, ask, tool, upload, capture };
}

type Script = (s: ReturnType<typeof session>, variant: number) => void;

const support: Script = ({ upload, ask, tool }, v) => {
  const [error] = upload("Why did this import fail? Just give me the main reason.", 1, 76);
  if (v === 0) return;
  ask("Rewrite that as a one-line message for the customer.", 35);
  if (v === 1) {
    ask("What was the row number in the screenshot?", 14, error);
    ask("Include it in the message.", 40);
    return;
  }
  ask("Find the parser that reports this error.", 69);
  tool(1870, 105);
  tool(5470, 256);
  ask("Was the first row treated as a header? Go by the checkbox.", 38, error);
  ask("How many columns are visible in the preview?", 20, error);
  ask("Write a failing test for that setup.", 88);
  tool(1210, 460);
  tool(350, 92);
};

const storefront: Script = ({ upload, ask, tool, capture }, v) => {
  const [phone, , , , , wide] = upload("三版商品页，每版先手机后桌面。先说说哪版信息最清楚。", 6, 240);
  ask("先用第三版。把“马上抢购”改成“加入购物车”。", 60);
  tool(3210, 360);
  tool(183, 70);
  ask("收藏按钮放回第一版手机上的位置。", 150, phone);
  if (v === 0) return;
  ask("桌面端呢？看看第三版截图里的图标和价格怎么对齐的。", 95, wide);
  ask("按刚说的两条改，跑一下预览。", 85);
  tool(4820, 710);
  tool(762, 68);
  const preview = capture("打开手机预览。", true);
  capture("切到桌面宽度。", false, 98);
  ask("手机上的按钮现在离右边比最初多了几像素？", 113, preview, phone);
  ask("把这个偏差记进验收清单。", 124);
  if (v === 1) return;
  const [newPhone] = upload("设计师又发了两张，第一张跟刚才手机预览的底栏有什么区别？", 2, 180, preview);
  ask("那就换成这批的第一张，按钮文案沿用旧的。", 72);
  ask("你记得我们最后选的是哪张吗？", 45);
  ask("它的库存提示有几行？", 20, newPhone);
  ask("价格前面有货币符号吗？", 25, newPhone);
};

const checkout: Script = ({ ask, capture, tool }, v) => {
  const widths = [320, 360, 375, 390, 412, 428, 768, 820, 1024, 1280, 1440].slice(0, [2, 6, 11][v]);
  ask(`在测试站用这几个宽度走一遍结算流程：${widths.join("、")}。只记下哪次弹了警告。`, 82);
  // Only one run shows the warning. Prior replies omit field values and focus state.
  const warningAt = [1, 3, 2][v];
  let before = -1, warning = -1, after = -1;
  for (const [i, width] of widths.entries()) {
    const snap = (prompt: string) => capture(prompt, width < 700);
    snap(`把窗口调到 ${width}px，打开购物车。`);
    snap("选中商品。");
    snap("去结算。");
    snap("展开收货地址。");
    snap("切换到备用地址。");
    snap("滚到配送选项。");
    snap("选普通配送。");
    const form = snap("填上买家备注。");
    const result = snap("提交测试订单。");
    if (i === warningAt) {
      before = form;
      warning = result;
      after = snap("关掉提示。");
    }
    snap("返回购物车。");
  }
  if (v === 0) return;
  ask("一共试了几种宽度？", 16);
  ask("警告出现之前那一页，地址旁边选的是哪个标签？", 42, before);
  ask("弹窗里的次要按钮叫什么？", 23, warning);
  ask("对比提交前和关掉弹窗后的截图，备注还在吗？", 101, before, after);
  ask("把现象写成复现步骤。", 170);
  if (v === 1) return;
  ask("查一下表单重置的调用链。", 64);
  tool(2730, 79);
  tool(9140, 108);
  tool(1620, 525);
  ask("关掉以后光标落在哪一栏？", 55, after);
  ask("把刚才的结论补到工单，别贴图。", 198);
};

const orders: Script = ({ upload, ask }, v) => {
  const batches: number[][] = [];
  for (let i = 0; i < [2, 5, 7][v]; i++) {
    batches.push(upload(`第${i + 1}批订单。只登记单号，先别抄发货码。`, [4, 10, 6][v], 72));
  }
  // 5318 occurs in both the first and last batches. 9807 is absent from the index.
  ask("5318 的发货码呢？有重号就先问我。", 55);
  const chosen = batches.at(-1)![2];
  ask("最后那批的。", 12, chosen);
  if (v === 0) return;
  ask("把这个码放进给仓库的留言里。", 65);
  ask("9807 也在清单里吗？", 18);
  ask("第一批同一单的码也发我。", 12, batches[0][1]);
  ask("对比刚抄下来的两个码，差几位？", 30);
  if (v === 1) return;
  ask("把第二批最后两张和第三批第一张的打包时间按顺序列出来。", 90,
    batches[1].at(-2)!, batches[1].at(-1)!, batches[2][0]);
  ask("那三条按时间排个序。", 78);
  ask("还是最后那批的 5318，右上角有加急标记吗？", 34, chosen);
};

const packaging: Script = ({ upload, ask }, v) => {
  const [front, side] = upload("Here are the front and side of the original box. Note the brand name only.", 2, 22);
  const options = upload("Which of these mockups keeps the original logo proportions?", 4, 188, front);
  ask("Let's go with the second one. Give me three taglines.", 96);
  ask("Does the foil run all the way around the edge on that one?", 52, options[1]);
  ask("And is the lid matte?", 42, options[1]);
  if (v === 0) return;
  ask("Use the fourth instead. What's printed under the seal?", 50, options[3]);
  ask("Shorten the second tagline.", 32);
  ask("Check the fine print on the original side panel. Is there a weight in ounces?", 55, side);
  const [proof] = upload("Does this print proof match the border color on the one we picked?", 1, 96, options[3]);
  if (v === 1) return;
  ask("Which mockup did we settle on?", 26);
  ask("Is the spacing around the logo consistent across the original, our pick and the proof?", 228,
    front, options[3], proof);
  ask("Summarize those findings for the printer.", 168);
};

const continuity: Script = ({ ask, upload }, v) => {
  const [model] = upload("角色定妆照，后面每个镜头我会发首帧和尾帧。", 1, 38);
  const shots: number[][] = [];
  for (let i = 1; i <= [3, 7, 12][v]; i++) {
    const pair = upload(`第${i}镜，先只说动作方向。`, 2, 66);
    shots.push(pair);
    if (i % 3 === 0) {
      ask(`第${i}镜开头和上一镜结尾，围巾的结还在同一边吗？`, 104, shots[i - 2][1], pair[0]);
      ask("把这条写进场记。", 58);
    }
    if (i === 5 || i === 9) {
      ask("尾帧肩膀上那块纹样和定妆照一致吗？", 90, pair[1], model);
      ask("按刚才的动作方向给这镜写一句旁白。", 42);
      ask("再口语一点。", 35);
    }
  }
  if (v === 0) return;
  ask("从场记里整理出需要补拍的镜头。", 140);
  ask("定妆照里的耳环有几颗珠子？", 32, model);
  if (v === 1) return;
  const [retake] = upload("这是重拍的第六镜开头，耳环和原来这帧有什么区别？", 1, 118, shots[5][0]);
  ask("再对一下第五镜结尾，两边的发夹位置接得上吗？", 103, retake, shots[4][1]);
  ask("整理一份交接说明。", 330);
};

const report: Script = ({ ask, tool, upload }, v) => {
  const [trend, split] = upload("这两张是月度趋势和渠道占比，先概括走势，别抄数字。", 2, 125);
  const chapters = ["访客", "搜索", "详情页", "收藏", "加购", "支付", "复购", "退款", "评价"];
  for (const [index, topic] of chapters.slice(0, [1, 7, 9][v]).entries()) {
    ask(`查一查${topic}的埋点和指标定义，补到报告附录。`, 75);
    tool(1080 + topic.length * 210, 115); // search
    tool(index % 3 === 0 ? 8540 : 2610, 152); // source
    if (index % 2) tool(3690, 132); // older definitions
    tool(1430, 513); // draft
    tool(172, 92); // check
    if (index === 2) ask("把前三节统一成表格。", 420);
    if (index === 4) ask("开头那张趋势图的纵轴从零开始吗？", 52, trend);
  }
  ask("把正文摘要改短一半。", 165);
  ask("最早那两张图里，三月的峰值是多少？", 26, trend);
  if (v === 0) return;
  ask("四月呢？", 19, trend);
  ask("算一下环比。", 57);
  ask("占比最小的渠道标了百分之几？", 39, split);
  ask("把这几个数写进摘要。", 229);
};

const scripts: Record<string, Script> = { support, storefront, checkout, orders, packaging, continuity, report };

export function fieldTrials(): Workload[] {
  return Object.entries(scripts).flatMap(([family, script]) => [0, 1, 2].map(variant => {
    const run = session();
    script(run, variant);
    const seed = variant + 1;
    return { name: `field-${family}-${seed}`, family, seed, steps: run.steps };
  }));
}
