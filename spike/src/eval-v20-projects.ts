import { session } from "./eval-v20-field.ts";
import type { Workload } from "./eval-v20-workloads.ts";

// Fictional projects with a common brief and three paths through feedback and delivery.
type Script = (run: ReturnType<typeof session>, variant: number) => void;

const handout: Script = ({ ask, tool, upload, capture }, variant) => {
  const [cover, , bars, , box] = upload("这五页是通勤时间那节课。按现有讲义模板拟个提纲，先别抄数据。", 5, 63);
  tool(1860, 325);
  ask("学生第一次学统计，箱线图放最后。", 126);
  ask("第三页横轴最左边两格分别写的什么？", 54, bars);
  ask("这两格的柱子一样高吗？", 48, bars);
  ask("用刚才的发现写个课堂提问，答案单独给。", 164);
  ask("题干再短一点，学生能口头回答就行。", 73);
  const [table, curve] = upload("这里还有原始频数表和累计曲线。表里的分组跟第三页一致吗？", 2, 168, bars);
  ask("曲线终点旁标的是人数还是百分比？", 36, curve);
  ask("把表录成 CSV，写个小脚本检查总人数。", 390, table);
  tool(260, 86);
  ask("用这个文件重画直方图，预览一下。", 102);
  tool(1250, 710);
  tool(580, 60);
  const redraw = capture("打开导出的直方图。", false, 114);
  ask("新旧两张图的柱子之间留的空隙有区别吗？", 93, bars, redraw);
  ask("讲义里只留新版。给绘图函数写两条测试。", 74);
  tool(1640, 426);
  tool(360, 95);
  ask("先把已定的题目和答案存到讲义目录。", 122);
  tool(215, 82);

  if (variant === 0) {
    upload("这是上次的随堂练习。照这个难度出两道读图题。", 1, 276);
    ask("第二题改成找错误，给老师留一句提示。", 148);
    ask("箱线图里中位数线偏向哪一侧？", 51, box);
    ask("那张图里有单独画出来的点吗？", 49, box);
    ask("把这两个观察写进教师版，学生版只留问题。", 303);
    tool(192, 65);
    ask("加上课后练习，答案从下一页开始。", 195);
    tool(487, 63);
    capture("检查练习页底部。");
    const answers = capture("翻到答案页。", false, 93);
    ask("答案页第一行的题号有没有被页眉挡住？", 60, answers);
    ask("给助教写个批改说明。", 257);
  } else if (variant === 1) {
    const [print] = upload("试印出来灰成一片。帮我找一下哪些地方需要加纹理。", 1, 210);
    ask("原来的累计曲线有哪些地方用了虚线？", 86, curve);
    ask("先只改图例和线型，导出灰度版。", 61);
    tool(2870, 610);
    tool(709, 52);
    const gray = capture("打开灰度预览。");
    capture("放大图例。", false, 99);
    ask("整页看，图例和试印那张比占的地方多了多少？", 61, gray, print);
    ask("给这幅图补一段替代文字，交代曲线形状和拐点。", 217, gray);
    ask("班里有同学用读屏软件。再给他一份纯文字版，数据用现成的 CSV。", 68);
    tool(936, 1270);
    tool(126, 67);
    ask("把里面的英文缩写都展开。", 188);
    tool(310, 85);
  } else {
    ask("下周课时缩成十五分钟了，先把箱线图拿掉。", 165);
    ask("开场白只讲一个大家每天都会碰到的问题。", 110);
    const [, vote] = upload("这是教室投屏和投票器界面。按照现场条件改成一次投票。", 2, 284);
    ask("投票器右下角是多选开关吗？", 52, vote);
    ask("按单选设计，用刚录的分组当选项。", 75);
    tool(480, 162);
    ask("我们排练一下。假设全班都选了第一项，老师怎么接话？", 181);
    ask("把这个分支放进备注。再做一页投屏用的题目。", 398);
    tool(620, 80);
    const preview = capture("全屏打开投票页。");
    capture("显示正确答案。", false, 98);
    ask("揭晓之前是不是已经有一个选项被加粗了？", 57, preview);
    ask("干脆删掉所有强调样式，用举手替代投票器，网络不一定通。", 237);
    tool(310, 68);
    ask("按现在的流程给我一张计时卡。", 239);
    ask("收尾再省半分钟。", 87);
  }

  ask("回到讲义，封面角落印的学期和课程号是什么？", 47, cover);
  ask("用这个课程号给文件命名，编译一份学生版。", 65);
  tool(1720, 167);
  tool(760, 63);
  const first = capture("打开学生版第一页。");
  const last = capture("跳到最后一页。", false, 90);
  ask("这两页的页码都靠右吗？", 58, first, last);
  ask("把发给学生的文件列一下，别把教师资料混进来。", 64);
  tool(616, 142);
  ask("照这份列表起草一条班级通知。", 161);
};

const furnishing: Script = ({ ask, tool, upload, capture }, variant) => {
  const [plan, window, door] = upload("小房间想兼作书房和客房。这是户型图、靠窗一面和门口的照片，先列要量的地方。", 3, 284);
  ask("门是往哪边开的？看图上的弧线。", 73, plan);
  ask("门口那张能看到踢脚线吗？", 48, door);
  ask("我只想量一次，把要填的数字整理成表格。", 362);
  const [survey] = upload("量完了，按这张手稿更新项目里的尺寸表，问号先留空。", 1, 81);
  tool(1020, 431);
  tool(232, 78);
  ask("手稿上窗台高度那个数最后一位是几？", 49, survey);
  ask("我确认过了，是 86 厘米。统一换成毫米。", 111);
  tool(184, 62);
  ask("先画两个俯视草图。A 靠窗放桌子，B 沿长墙放。", 76);
  tool(2130, 1120);
  tool(342, 67);
  const a = capture("打开 A 方案。");
  const b = capture("切换到 B 方案。", false, 135);
  ask("哪张把椅子画到开门范围里了？", 91, a, b);
  ask("把冲突记下来，先别改图。", 81);
  ask("靠窗那面墙上，插座在窗户左边还是右边？", 62, window);
  ask("把这个位置也写进尺寸表的备注。", 94);
  tool(161, 55);

  if (variant === 0) {
    const [sofa, bed] = upload("这两款沙发床，帮我读一下展开尺寸，和房间的净宽算算还剩多少。", 2, 68);
    tool(517, 216);
    ask("第一款的扶手算在标注宽度里吗？看看尺寸线画到哪儿。", 86, sofa);
    ask("第二款背面那张小图画的是拉带还是把手？", 52, bed);
    ask("就用第二款，平时收起来，偶尔来人才展开。给 B 画两种状态。", 68);
    tool(3430, 607);
    const folded = capture("显示日常布局。");
    const open = capture("展开沙发床。", false, 143);
    ask("两个状态里，边几的位置变了吗？", 93, folded, open);
    ask("边几不买了。分开列采购和安装两张清单。", 316);
    ask("沙发床到货要约人帮忙，把这项单列。", 78);
    ask("给我一条问商家包装尺寸的消息。", 103);
  } else if (variant === 1) {
    ask("家里决定不留宿了。改成两个人同时办公，现有桌子要保留。", 169);
    const [desk, back] = upload("老桌子的正反面。看看能不能贴墙放，后面要走线。", 2, 210);
    ask("背面靠左那块是横撑吗？", 63, back);
    ask("再看正面，抽屉在哪一侧？", 48, desk);
    ask("照这个朝向放到 A 方案里，再加一张 1200 × 600 的桌子。", 116);
    tool(2550, 483);
    const pair = capture("预览双人方案。", false, 118);
    ask("跟原来的 A 比，谁坐到了窗户正下方？", 104, pair, a);
    ask("我们俩经常同时开会，列两种不挪桌子的处理办法。", 236);
    upload("我找到一款夹式隔板。把商品页列的三种规格录进备选表。", 1, 212);
    tool(220, 75);
    ask("先不选规格，列一下下单前要确认的尺寸。", 166);
    ask("把已有家具和待采购的分开，组装顺序也写一下。", 302);
    ask("顺序换一下，旧桌子先搬进来。", 93);
  } else {
    const [closet, detail] = upload("房东说这个柜子不能搬。看一下柜门和把手，哪边需要留位置？", 2, 218);
    ask("柜子全景里一共有几扇门？", 41, closet);
    ask("特写里把手下面是不是还有锁孔？", 48, detail);
    ask("重新画 A 和 B，柜子就按原户型图里的位置，补上开门范围。", 134, plan);
    tool(4630, 864);
    tool(910, 73);
    const newA = capture("打开带柜子的 A。");
    const newB = capture("打开带柜子的 B。");
    capture("放大 B 的柜子附近。", false, 121);
    ask("看两张新全图，柜门弧线分别和哪些家具重叠？", 138, newA, newB);
    ask("先按 B 报价，桌子缩到一米。", 160);
    const [quote] = upload("店里回了报价单，帮我把单价和数量录进去，核一下总价。", 1, 62);
    tool(1540, 439);
    tool(152, 92);
    ask("运费那行是不是被划掉了？", 41, quote);
    ask("运费待确认，单独列。做一张给房东过目的家具清单。", 241);
  }

  ask("门口照片里开关上方还有个盒子，能看清上面的标记吗？", 73, door);
  ask("这个留给现场确认。把待办按上门前、上门当天、验收分组。", 326);
  ask("把清单做成可打印的表格，每项留个勾选框。", 83);
  tool(1800, 642);
  tool(321, 75);
  const sheet = capture("打开打印预览。", false, 116);
  ask("最右边那列的框完整吗？", 62, sheet);
  ask("另存一份手机上能看的纯文本。", 335);
  tool(153, 61);
  ask("再写个简短的预约短信，日期先空着。", 96);
};

const localization: Script = ({ ask, tool, upload, capture }, variant) => {
  const [list, edit, confirm] = upload("These are the French calendar screens from QA. Find the strings for the event editor.", 3, 85);
  tool(2680, 143);
  tool(5240, 285);
  ask("Which labels wrap in the editor?", 86, edit);
  ask("What's the exact wording on the red button in the last shot?", 32, confirm);
  ask("Give me two shorter options with the same meaning.", 109);
  ask("Use the first one. Keep the existing keys and run the locale checks.", 72);
  tool(1760, 284);
  tool(453, 116);
  ask("Walk through deleting a test event on a small phone. Stop before confirming.", 63);
  capture("Open the French calendar.", true);
  capture("Select the test event.", true);
  const editor = capture("Tap Edit.", true);
  const dialog = capture("Tap Delete.", true, 112);
  ask("Does the new label fit on one line?", 36, dialog);
  ask("How much space is left between the two buttons compared with QA's screenshot?", 102, dialog, confirm);
  ask("Add a regression test for the French translation.", 93);
  tool(3050, 497);
  tool(582, 95);
  ask("Can we reuse that test for other languages?", 173);
  ask("Parameterize it and include English.", 288);
  tool(371, 78);

  if (variant === 0) {
    upload("QA just sent a tablet screenshot. Check the sidebar and find the component that renders it.", 1, 91);
    tool(1790, 182);
    ask("Check the sidebar in both orientations with large text enabled.", 63);
    capture("Switch to the tablet simulator.");
    capture("Increase the system font size.");
    const tall = capture("Open the sidebar in portrait.");
    const wide = capture("Rotate to landscape.", false, 129);
    ask("Which orientation cuts off the month name?", 54, tall, wide);
    ask("Allow a second line there, then rerun the component tests.", 76);
    tool(2450, 430);
    tool(819, 94);
    ask("Show me the updated portrait view.", 42);
    const fixed = capture("Rotate back to portrait.", false, 86);
    ask("Did the first event move down compared with the previous portrait shot?", 95, tall, fixed);
  } else if (variant === 1) {
    const [fallback] = upload("Forget layout for a minute. A French Canadian user got this English alert. Trace the locale lookup.", 1, 76);
    tool(4710, 85);
    tool(2380, 317);
    ask("Was the title in English too?", 45, fallback);
    ask("Write a test for a missing fr-CA key with a valid fr translation.", 88);
    tool(1730, 382);
    tool(1450, 122);
    ask("Fix the lookup and cover an explicitly empty string as well.", 458);
    tool(290, 142);
    ask("Try that alert again in the simulator.", 53);
    capture("Choose Canadian French.", true);
    capture("Restart the app.", true);
    capture("Open an event.", true);
    const alert = capture("Trigger the alert.", true, 108);
    ask("Did the icon change along with the text?", 65, alert, fallback);
    ask("Summarize the fallback order for the translators.", 186);
    ask("Put that in the localization guide.", 91);
    tool(1120, 227);
    tool(214, 73);
  } else {
    const [deList, deEdit] = upload("German is in scope now. Are the same fields clipped in both editors?", 2, 184, editor);
    ask("What's the date format in the German list header?", 44, deList);
    ask("Does the German editor show a time zone next to the end time?", 43, deEdit);
    ask("Keep the existing date format. Check whether we can shorten the German labels without touching the shared component.", 87);
    tool(3220, 294);
    ask("Go ahead and preview the changes on both phone sizes.", 84);
    tool(1520, 336);
    capture("Set the language to German.", true);
    capture("Open an event on the small phone.", true);
    const small = capture("Open the small phone editor.", true);
    capture("Launch the app on the large phone.", true);
    capture("Select the same event.", true);
    const large = capture("Edit the event on the large phone.", true, 134);
    ask("Are the switches aligned with the start or the middle of each label on each phone?", 120, small, large);
    ask("Leave the layout alone for now. Add German to the test cases.", 295);
    tool(516, 97);
  }

  ask("Back to the first French list screenshot. Which day starts the week?", 34, list);
  ask("Record that as an observation. Don't change the calendar defaults.", 90);
  ask("Run the calendar suite and check the diff for unrelated string changes.", 81);
  tool(3810, 77);
  tool(2140, 196);
  ask("Give QA a short retest checklist.", 242);
  ask("Split it into things to verify on a device and things the tests cover.", 261);
  ask("Write a two-sentence release note using only the fixes we shipped in this patch.", 88);
};

export function projects(): Workload[] {
  return Object.entries({ handout, furnishing, localization }).flatMap(([family, script]) =>
    [1, 2, 3].map(seed => {
      const run = session(48);
      script(run, seed - 1);
      return { name: `project-${family}-${seed}`, family, seed, steps: run.steps };
    }));
}
