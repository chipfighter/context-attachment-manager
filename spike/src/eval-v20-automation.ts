import { session } from "./eval-v20-field.ts";
import type { Workload, WorkStep } from "./eval-v20-workloads.ts";

// Fictional tasks. A target marks a detail the user still needs to see.
// Decisions, transcribed values and findings already in the notes need no target.
type Script = (s: ReturnType<typeof session>, branch: number) => void;

const heatmap: Script = ({ ask, upload, tool, capture }, branch) => {
  const [issue, mock] = upload("这张是线上水耗热力图，后面是设计稿。先找出浮层被切掉的位置。", 2, 112);
  ask("看一下图表组件和外层布局，先别动。", 68);
  tool(1514, 95); // component search
  tool(6920, 143); // chart source
  tool(2680, 228); // panel styles
  ask("用演示数据复现，看看是不是只有最右边会这样。", 64);
  tool(952, 76);
  capture("打开园区用水页。");
  capture("选最近一个完整周。");
  const top = capture("指向周一零点的色块。");
  capture("移到周三中午。");
  const edge = capture("悬停在周日最后一格。", false, 136);
  ask("周一那格的提示里有没有带日期？", 39, top);
  ask("周日那张，单位能看全吗？", 43, edge);
  ask("只改定位逻辑，别把整块面板的裁剪关掉。", 124);
  tool(4360, 580);
  tool(686, 146);
  ask("按站点和屏幕尺寸跑一轮，记下还会溢出的组合。", 81);
  const panels = [
    ["北楼", 1366], ["食堂", 1024], ["宿舍区", 768], ["北楼", 390],
    ["泵站", 1440], ["宿舍区", 412], ["食堂", 820], ["泵站", 360],
  ] as const;
  const checks = panels.slice(0, [5, 7, 8][branch]).map(([site, width]) => {
    const snap = (action: string) => capture(`${site} ${width}px，${action}`, width < 500);
    snap("载入周视图。");
    const first = snap("选中左上角第一个读数。");
    snap("切到用量最高的时段。");
    snap("选中末列第一格。");
    const last = snap("选中右下角最后一个读数。");
    snap("点空白处收起提示。");
    return { first, last };
  });
  tool(1316, 183); // overflow measurements
  ask("食堂那次，首尾两个浮层的三角尖都对着色块中心吗？", 107, checks[1].first, checks[1].last);
  ask("把刚才的尺寸和溢出结果直接贴进测试记录。", 223);
  ask("设计稿上用什么表示没采到数据？", 45, mock);
  ask("我说的是图例旁边的说明，原话怎么写的？", 42, mock);
  ask("沿用这句。补一个读数为零的用例，别跟缺数混了。", 87);
  tool(2715, 467);
  tool(1577, 124);
  if (branch === 0) {
    ask("最开始线上那张，边框外面还有投影吗？", 43, issue);
    ask("这个先不改。帮我写两句给提单的人，提一下修了哪些尺寸。", 105);
    return;
  }
  const [print] = upload("月报里还嵌了个打印版。它和设计稿的色阶顺序一致吗？", 1, 114, mock);
  ask("找到生成月报那段脚本，查一下配色从哪读。", 69);
  tool(2365, 120);
  tool(5714, 198);
  ask("把图例和周视图共用，导出一个样本。", 86);
  tool(1852, 579);
  tool(742, 84);
  const pdf = capture("放大预览月报里的图表。", false, 116);
  ask("跟我发的打印版比，最右一列离纸边的距离变了吗？", 70, print, pdf);
  if (branch === 2) {
    ask("再看深色模式，重点查低对比度。", 71);
    tool(1209, 95);
    capture("切换到深色主题。");
    const dark = capture("在 390px 的北楼页点最后一格。", true);
    capture("在系统里开启高对比度。", true, 122);
    ask("深色和之前同宽的浅色版，浮层圆角看着差多少？", 72, dark, checks[3].last);
    ask("把主题切换加入浏览器测试。", 67);
    tool(2421, 425);
    tool(898, 147);
  }
  ask("按前面记下的结果，列个合并前还要人工看的清单。", 153);
};

const film: Script = ({ ask, upload, capture, tool }, branch) => {
  const [cover, , exit] = upload("给陶艺工作室剪一条短片。这是封面、片中和结尾的参考，先说说节奏。", 3, 179);
  ask("扫一下素材表和采访逐字稿，留出师傅讲烧制时间的那句。", 92);
  tool(3184, 116);
  tool(8730, 265);
  const coverage = ["每条取动作开始、中间和结束三帧", "每条多看两个近景切点", "头四段再多看一眼切近景前的构图"];
  ask(`按工序挑镜头，${coverage[branch]}。选动作完整的部分。`, 72);
  const clips = [
    ["和泥", "折起泥块", "掌根压下", "抬手"],
    ["上轮", "放上转盘", "两手扶正", "松开左手"],
    ["拉坯", "拇指开孔", "提起杯壁", "收口"],
    ["切底", "拿起线", "向前拉线", "捧起杯子"],
    ["修坯", "刀尖靠近", "削下卷屑", "扫去碎屑"],
    ["上釉", "夹住杯底", "浸没杯沿", "釉滴落下"],
    ["入窑", "摆好支架", "放入杯子", "关上窑门"],
    ["出窑", "推开窑门", "取出杯子", "放到台面"],
    ["成品", "转动杯柄", "倒入热水", "端起杯子"],
  ];
  const takes = clips.map(([name, start, middle, end], i) => {
    const shot = (frame: string) => capture(`${name}，取${frame}那一帧。`);
    const entry = shot(start);
    if (branch === 1 || (branch === 2 && i < 4)) shot("切到近景前");
    const action = shot(middle);
    if (branch === 1) shot("从近景切回全景前");
    const leave = shot(end);
    return { entry, action, leave };
  });
  tool(1940, 388); // timecodes and selects
  ask("切底最后一帧接修坯第一帧，手是从同一边进出的吗？", 88, takes[3].leave, takes[4].entry);
  ask("就用你选的九段，按刚才的顺序出一版 35 秒时间线。", 105);
  tool(3920, 825);
  tool(1620, 134);
  ask("师傅那句落在哪一秒？直接用刚排好的时间码。", 45);
  ask("那句话前面多留半秒吸气，从成品镜头里借。", 84);
  tool(713, 206);
  ask("拉坯中间那一下，围裙上的字露全了吗？", 46, takes[2].action);
  ask("把采访原话按停顿拆成字幕，每行最多十三个字。", 84);
  tool(1628, 273); // word timing and caption cues
  tool(356, 109); // duration and line-width check
  ask("字幕里别写阿拉伯数字，按师傅说的保留汉字。", 73);
  tool(544, 165);
  ask("导出一份带时间码的小样，查一下几个转场。", 82);
  tool(2275, 107);
  const intro = capture("看开头标题淡入完的画面。");
  capture("看拉坯切到切底的前一帧。");
  capture("看切底镜头第一帧。");
  capture("检查采访字幕入点。");
  const tail = capture("看最后两秒的定格。", false, 181);
  ask("按最早的封面参考，开头标题上边的留白够不够？", 73, intro, cover);
  ask("尾帧和结尾参考里的杯柄朝向一样吗？", 47, tail, exit);
  if (branch === 0) {
    ask("那先留横版。给工作室写一段审片说明，标出那句采访的时间。", 178);
    return;
  }
  if (branch === 1) {
    const [alternate] = upload("另一个机位拍的釉滴。和原来那条最后一帧比，哪张背景更干净？", 1, 113, takes[5].leave);
    ask("新机位左下角那块是手指还是夹子？", 35, alternate);
    ask("保留原机位，把几段现场声单独列出来。", 72);
    tool(5360, 241);
    ask("按刚列的片段做个声音交接表，标上入点和出点。", 407);
    return;
  }
  ask("再出一版竖屏。手和杯子都得留住，依次检查九段。", 117);
  tool(6425, 782);
  tool(1480, 64);
  const portrait = clips.map(([name, , middle, end]) => {
    const crop = capture(`竖版${name}，看${middle}时的构图。`, true);
    capture(`竖版${name}，检查${end}时的边缘。`, true);
    return crop;
  });
  ask("出窑取杯那一刻，原片里架子最上层有几只，竖版还剩几只？", 92, takes[7].action, portrait[7]);
  ask("这个镜头往左挪一点，再渲一张。", 63);
  tool(683, 175);
  const shifted = capture("看调整后的取杯画面。", true, 88);
  ask("和刚才那版比，右边的手肘有没有被切掉？", 64, portrait[7], shifted);
  ask("把裁切位置写进时间线，更新两个版本的导出说明。", 80);
  tool(1230, 371);
  tool(463, 128);
};

const lockers: Script = ({ ask, upload, capture, tool }, branch) => {
  const [map, pin, done] = upload("自提柜新版，按这三张原型验收找柜、取件码和成功页。先列测试路径。", 3, 228);
  ask("先查测试账号有什么包裹状态，模拟器里跑就行。", 78);
  tool(1268, 102);
  tool(5891, 257);
  const phone = (action: string, output?: number) => capture(action, true, output);
  ask("正常取件先跑通。", 64);
  phone("登录有一件待取包裹的账号。");
  phone("打开包裹详情。");
  phone("点查找自提柜。");
  phone("同意仅本次定位。");
  const street = phone("展开地图上的柜机卡片。");
  phone("模拟到达取件点。");
  const code = phone("点显示取件码。");
  phone("请求开柜。");
  phone("模拟柜门打开。");
  const receipt = phone("关门后看成功页。");
  phone("返回列表，确认包裹状态。", 163);
  ask("地图卡片跟原型比，步行距离移到哪儿去了？", 85, map, street);
  ask("成功页的完成按钮跟设计里一样贴底吗？", 66, done, receipt);
  ask("把这两条发现填到验收单里，严重程度先留空。", 156);

  const paths = [
    ["禁用定位", "拒绝位置权限", "手动输入街道名", "选列表第一项", "展开地址", "从详情返回地图"],
    ["码已过期", "打开上周的取件短信", "点旧链接", "申请新码", "收起验证码键盘", "用新码重试"],
    ["取件时断网", "调出取件码", "关闭网络", "点开柜", "恢复网络", "点提示条里的重试"],
    ["柜门卡住", "扫码开柜", "模拟锁舌超时", "展开故障帮助", "选择再次开柜", "模拟柜门打开"],
    ["多个包裹", "切到同站点的第二件", "点一键全取", "取消全选", "勾选最后一件", "确认所选柜门"],
    ["异地取件", "打开另一城区的包裹", "点扫码", "扫附近的柜码", "关闭位置警告", "打开目标柜导航"],
    ["代取", "打开代取邀请", "接受代取", "切到原收件人账号", "撤销授权", "在代取人手机刷新"],
  ];
  const runs = paths.slice(0, [4, 6, 7][branch]);
  ask(`接着跑${runs.map(([name]) => name).join("、")}。记录恢复后能不能继续操作。`, 114);
  const states = runs.map(([name, ...actions]) => {
    phone(`切换到“${name}”测试账号并重置模拟器状态。`);
    return actions.map(action => phone(`${name}，${action}。`));
  });
  tool(2874, 381); // emulator events and recovery notes
  ask("关闭网络后点开柜，错误提示盖住底部操作了吗？", 66, states[2][2]);
  ask("拒绝定位时，输入街道名之前还有地图底图吗？", 40, states[0][0]);
  ask("正常取件时那串数字，分组和取件码原型一致吗？", 71, code, pin);
  ask("查一下取件码组件有没有读屏标签。", 83);
  tool(1654, 98);
  tool(4089, 184);
  ask("实际走一遍读屏流程，听听数字是逐位念的还是连起来念的。", 85);
  phone("切回正常账号，加载取件前的快照。");
  phone("启用读屏并聚焦显示取件码按钮。");
  phone("双击显示取件码，向右滑到数字区域。");
  tool(1327, 146); // screen reader utterance log
  ask("把刚才的朗读内容作为附件说明，隐藏具体号码。", 110);
  ask("用刚才的恢复记录把失败的路径列出来，附可复现步骤。", 263);
  if (branch === 0) {
    ask("把故障帮助展开时能看到的客服入口也写进去。", 79, states[3][2]);
    ask("压缩成值班同事手机上一屏能读完的版本。", 148);
    return;
  }
  ask("多件取件取消全选后，按钮看起来是禁用的吗？", 55, states[4][2]);
  ask("再查异地取件那次的事件顺序，有没有真的发开锁请求？", 78);
  tool(7620, 161);
  if (branch === 1) {
    ask("测试机开大字体，再跑一遍异地取件。", 83);
    phone("把字号调到最大。");
    phone("打开另一城区的包裹详情。");
    phone("点扫码并提交附近柜码。");
    const warning = phone("等位置警告完全展开。", 130);
    ask("跟默认字号比，警告里的站点名少了几个字？", 63, states[5][2], warning);
    ask("把大字版的现象另开一条，给我可复制的标题和正文。", 192);
    return;
  }
  const [support] = upload("客服复现了一次撤销授权。这张和我们最后刷新出来的提示一样吗？", 1, 108, states[6][4]);
  ask("客服那台手机，顶栏返回箭头旁边是什么字？", 36, support);
  ask("追一下邀请失效时跳转的路由。", 76);
  tool(3819, 118);
  tool(6215, 235);
  ask("按查到的路由补个测试，覆盖代取人切后台再回来的情况。", 92);
  tool(1530, 478);
  tool(401, 123);
  ask("把代取的结论单独整理成三条，注明模拟器版本。", 148);
};

const archive: Script = ({ ask, upload, capture, tool }, branch) => {
  const [label, , card] = upload("我在编一个旧展览目录。先看看展签、手册内页和藏品卡，拟一套对照表头。", 3, 207);
  ask("读一下目录规范和现有清单，先搞清楚件号怎么写。", 77);
  tool(3528, 127);
  tool(7912, 262);
  ask("按这套规则，列出件号重复和字段缺失的记录。", 92);
  tool(4871, 281);
  ask("最开始发的藏品卡，右上角手写号最后是 7 还是 9？", 47, card);
  ask("这个号单列成旧编号，别覆盖正式件号。", 61);
  tool(1086, 235);
  ask("打开排印本的几页，看下正文和附录的版式，先记页码。", 70);
  const contents = capture("查看总目录跨页。");
  const plate = capture("打开第一幅整页图版。");
  capture("翻到图版背面的说明。");
  const appendix = capture("查看附录索引起始页。", false, 124);
  ask("索引的页码栏和总目录一样靠右吗？", 75, appendix, contents);
  ask("展签上的尺寸单位写在数值前还是后？", 44, label);
  ask("把这条记到格式说明里。尺寸缺失的一律留空。", 155);

  // Each section has a different join key and source. Tool results model a
  // source extract, matching spreadsheet rows, then a validation summary.
  const sections: [string, number, number, number][] = [
    ["对照借展清册的入库号，补全器物类的出借方。", 5320, 2685, 764],
    ["书画的作者有异名，用索引里的别名表去重，留原署名。", 8810, 3680, 1192],
    ["织物有成套的，按装箱单逐件核对数量，别把套数算进去。", 4125, 6150, 890],
    ["把老照片的底片号和图版表连起来，列出一号多图的情况。", 6921, 5304, 1453],
    ["查录音的节目单，按曲目顺序把时长换成分秒。", 3250, 1879, 551],
    ["手稿夹页按装订记录重新排序，没编页码的保留原位置。", 7316, 3415, 926],
    ["核对捐赠清单和鸣谢页的机构名，简称另起一栏。", 4106, 2189, 422],
    ["用展柜表里的展区号补位置，同件展过两次的分行。", 5530, 4890, 801],
  ];
  for (const [i, [prompt, source, rows, check]] of sections.slice(0, [5, 7, 8][branch]).entries()) {
    ask(prompt, 82);
    tool(source, 141);
    tool(rows, 520);
    tool(check, 189);
    if (i === 1) {
      ask("刚才没法合并的几个署名，按你列的顺序给我一封询问信草稿。", 276);
      ask("语气再轻一点，去掉最后那个问题。", 194);
    }
    if (i === 3) {
      ask("之前那页整版图，编号压在图片里面还是印在白边上？", 68, plate);
      const [proof] = upload("这是新校样，编号位置和老版对得上吗？", 1, 99, plate);
      ask("新样里摄影者署名用了括号吗？", 33, proof);
      ask("按这个写法修订图版说明模板。", 84);
      tool(1533, 352);
    }
  }
  ask("汇总各节未能匹配的记录，按需要联系谁分组。", 89);
  tool(5206, 434);
  ask("只保留需要馆员查纸本的几项。", 199);
  ask("最先那张展签，落款的年份前面有没有写月份？", 32, label);
  if (branch === 0) {
    ask("这条留到现场核实。把给馆员的清单导出成可打印的表。", 79);
    tool(875, 318);
    tool(491, 128);
    ask("馆员会手写答复，给每项多空两行。检查一下分页。", 81);
    tool(1483, 270);
    capture("打开清单预览，检查表头和答复栏。");
    capture("翻到第二页，确认没有拆开同一件的记录。", false, 152);
    return;
  }
  ask("排一下前两页和索引，检查换页后表头有没有跟过去。", 95);
  tool(3160, 478);
  tool(1402, 96);
  const first = capture("检查试排第一页。");
  const second = capture("翻到第二页，查看续表。");
  const index = capture("查看重排的索引。", false, 142);
  ask("和排印本的索引比，新版栏间距看起来宽了多少？", 74, appendix, index);
  ask("第一页和第二页的页眉下划线是不是一粗一细？", 59, first, second);
  if (branch === 2) {
    ask("看看模板里奇偶页的样式，统一线宽再导一遍。", 87);
    tool(4450, 374);
    tool(635, 99);
    capture("检查修订后左页的页眉。");
    capture("检查修订后右页的页眉。", false, 101);
    ask("导出时附一份字段映射表，标注哪些来自手工校对。", 86);
    tool(6184, 557);
    tool(1106, 130);
  }
  ask("按现有记录写一段校勘说明，别把待确认项写成定论。", 330);
};

const everyday: Script[] = [
  ({ ask }) => {
    ask("周五的读书会推迟一周，帮我写个群公告。", 73);
  },
  ({ ask }) => {
    ask("What does “rain or shine” mean on an event invite?", 58);
    ask("Would that sound odd for an indoor event?", 76);
  },
  ({ upload }) => {
    upload("这个同步图标上多了个小钟，是什么意思？", 1, 104);
  },
  ({ upload }) => {
    upload("Which of these two settings screens has the option to hide weekends?", 2, 67);
  },
  ({ ask, upload }) => {
    upload("把海报上的招募文案改成适合发朋友圈的口吻。", 1, 171);
    ask("改成第一人称，别用感叹号。", 126);
  },
  ({ ask }) => {
    ask("Give me a short subject line for a volunteer thank-you email.", 21);
    ask("Make it specific to the beach cleanup.", 18);
  },
  ({ ask, upload }) => {
    const [schedule] = upload("这张是周末场次表。只告诉我周六最早几点开场。", 1, 23);
    ask("最晚那场旁边有星号吗？", 28, schedule);
  },
  ({ ask, capture, tool }) => {
    ask("打开本地预览，看看页面能不能加载。", 62);
    tool(456, 56);
    const home = capture("等首页加载完。", false, 55);
    ask("右上角显示的是昵称还是邮箱？", 39, home);
  },
  ({ ask, upload }) => {
    upload("抄一下这张菜单上三种果汁各自的单价。", 1, 64);
    ask("按你列的价格，每样各买两杯一共多少？", 59);
  },
  ({ ask, upload }) => {
    upload("Read the three room names on this sign in order.", 1, 42);
    ask("Put those names in alphabetical order.", 41);
  },
  ({ ask, upload }) => {
    const [, back] = upload("新做的名片，正反面各一张。第一眼你会注意到什么？", 2, 106);
    ask("背面的二维码和下方网址是居中对齐的吗？", 60, back);
    ask("把这点写成一句给设计师的反馈。", 48);
  },
  ({ ask, upload }) => {
    const [out, home] = upload("这是往返两张时刻表。帮我挑一班中午前到的去程。", 2, 87);
    ask("选的那班车要在哪个站台上车？", 32, out);
    ask("返程周日还开夜班吗？", 53, home);
  },
];

function run(script: Script, branch: number): WorkStep[] {
  const s = session(48);
  script(s, branch);
  return s.steps;
}

export function automation(): Workload[] {
  const projects = { heatmap, film, lockers, archive };
  const long = Object.entries(projects).flatMap(([family, script]) =>
    [0, 1, 2].map(branch => ({
      name: `automation-${family}-${branch + 1}`, family, seed: branch + 1, steps: run(script, branch),
    })));
  const short = everyday.map((script, i) => ({
    name: `automation-everyday-${i + 1}`, family: "everyday", seed: i + 1, steps: run(script, i),
  }));
  return [...long, ...short];
}
