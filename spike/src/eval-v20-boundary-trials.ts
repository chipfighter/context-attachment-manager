import { session } from "./eval-v20-field.ts";
import type { Workload } from "./eval-v20-workloads.ts";

// Synthetic cases. Each pair shares a workflow, with different source material
// and follow-up requests. Tool budgets include e.g. browser traces and test logs.
type Session = ReturnType<typeof session>;

function audit({ upload, tool, capture, ask }: Session, zoom: boolean) {
  const states = zoom ? ["选场次", "选座", "票价明细", "确认订单"] : ["登录", "忘记密码", "邮箱验证", "重设密码"];
  const [start, end] = upload(zoom
    ? "这是订票首尾两屏。帮我把整条流程放大到 200% 跑一遍，看看哪里被挡住了。"
    : "登录和改密页在这。只用键盘走一遍找回密码，查下焦点顺序。", 2, 70);
  tool(4210, 85);
  tool(7350, 130);
  tool(2890, 61);
  const before = states.map((state, i) => {
    tool(1160 + i * 450, 64);
    const image = capture(state + (zoom ? "放大后滚到底部" : "按 Tab 到主按钮"));
    tool(2850 - i * 310, i === states.length - 1 ? 420 : 82);
    return image;
  });
  ask(zoom ? "首屏比原图少了哪些时段？" : "登录按钮的焦点框和我发的样式差在哪？", 120, start, before[0]);
  ask(zoom ? "最后一屏的费用说明还能看全吗？" : "最后一屏呢？和我那张对一下。", 90, end, before[3]);
  ask(zoom ? "只改底部操作区，再走一遍。" : "把跳过输入框的问题修掉，再测一遍。", 75);
  tool(5140, 860);
  tool(940, 92);
  tool(3620, 110);
  const after = states.map((state, i) => {
    tool(730 + i * 160, 54);
    const image = capture(state + "修复后复测");
    tool(1680 + i * 270, i === states.length - 1 ? 310 : 65);
    return image;
  });
  ask(zoom ? "选座和明细改前改后并排看，还有遮挡吗？" : "中间两页的焦点框改前改后都在哪？",
    230, before[1], after[1], before[2], after[2]);
  ask(zoom ? "再查正常缩放下的布局。" : "反向 Tab 也跑一下。", 63);
  tool(820, 47);
  tool(3850, 167);
  ask("补条回归测试。", 420);
  tool(2160, 92);
  ask("给测试同事留一份复测步骤。", 280);
}

function dashboard({ upload, tool, capture, ask }: Session, dates: boolean) {
  const filters = dates ? ["昨天", "近七天", "本月"] : ["全部门店", "直营店", "加盟店", "已停业"];
  const refs = upload(dates
    ? "这三张是昨天、近七天和本月的留存。和导出表对不上，先在本地复现。"
    : "全店、直营、加盟、停业各一张。切换筛选后销售额没变，帮我查查。", filters.length, 84);
  tool(5620, 160);
  tool(3390, 102);
  tool(4480, 58);
  const local = filters.map((filter, i) => {
    tool(740 + 170 * i, 49);
    return capture("本地切换到" + filter, !dates, i + 1 === filters.length ? 340 : 48);
  });
  const checked = filters.map((filter, i) => {
    ask(`${filter}这张，原图和本地的表头、合计都一样吗？`, 165, refs[i], local[i]);
    ask(dates ? "把这段时间的起止日期和导出参数都打出来。" : "查下这个选项实际传的门店编号。", 70);
    tool(1960 + 330 * i, 119);
    tool(6470 - 510 * i, 320);
    tool(980, 86);
    const image = capture(filter + "清缓存后刷新", !dates, 155);
    ask(dates ? "和最初那张对一下横轴两端。" : "刷新前后选中的标签是什么？", 73,
      dates ? refs[i] : local[i], image);
    ask("把这个例子也记到排查表里。", 110);
    return image;
  });
  ask(dates ? "统一按报表时区算，跑一下导出测试。" : "把筛选项加进缓存键，连切几次试试。", 66);
  tool(3540, 640);
  tool(2010, 243);
  tool(4880, 174);
  const fixed = capture("修复后回到" + filters[0], !dates, 176);
  ask(`和第一次刷新后的“${filters[0]}”比，哪些数变了？`, 138, checked[0], fixed);
  ask("把刚才排查表里的例子变成测试用例。", 560);
  tool(2900, 140);
  ask("写个简短的修复说明，标清影响范围。", 220);
}

function guide({ upload, tool, capture, ask }: Session, phone: boolean) {
  const sections = phone ? ["扫码", "配对", "同步", "解绑"] : ["导入", "裁剪", "标注", "导出"];
  const refs = upload(phone
    ? "设备入门手册的八张图。扫码、配对、同步、解绑各两张，先找下对应章节。"
    : "导入、裁剪、标注和导出，每步各一张操作图和结果图。先看看旧教程写到哪了。", 8, 69);
  tool(3840, 88);
  tool(5860, 107);
  tool(1390, 210);
  const pages = sections.map((section, i) => {
    const [action, result] = refs.slice(2 * i, 2 * i + 2);
    ask(`把${section}那一对图里的提示语逐字抄出来。`, 125, action, result);
    ask(phone ? "第二张状态栏下面那行小字呢？" : "第一张按钮旁的快捷键是什么？", 30, phone ? result : action);
    ask("按刚才的原文写这节，配两条图注。", 380);
    tool(680, 60);
    tool(2090, 62);
    const page = capture(section + "章节预览", phone, 85);
    ask("对照两张原图，标号都指对了吗？", 146, action, result, page);
    return page;
  });
  const [replacement] = upload(phone ? "配对成功页换成这张。只更新变动的字。" : "这是新导出窗口。只改选项名称。",
    1, 195, phone ? refs[3] : refs[6]);
  tool(1220, 96);
  tool(3120, 81);
  const revision = capture("修订版章节预览", phone, 107);
  ask("对一下新图、旧稿和新版，列出改动。", 172, replacement, pages[phone ? 1 : 3], revision);
  ask("把四节的小标题统一成动词开头。", 145);
  tool(1350, 112);
  ask("跑一遍链接检查和构建。", 54);
  tool(2490, 69);
  tool(3830, 151);
  ask("给我一段可以直接放在目录上方的导语。", 128);
}

export function boundaryTrials(): Workload[] {
  const cases = [
    ["a11y", audit, ["keyboard-reset", "zoom-booking"]],
    ["dashboard", dashboard, ["store-filter", "retention-export"]],
    ["guide", guide, ["editor-tutorial", "device-setup"]],
  ] as const;
  return cases.flatMap(([family, build, names]) => names.map((name, seed) => {
    const s = session(48);
    build(s, seed === 1);
    return { family: `boundary-${family}`, name: `boundary-${name}`, seed, steps: s.steps };
  }));
}
