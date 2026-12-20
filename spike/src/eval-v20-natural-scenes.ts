// Held-out first turns. A drop names the incoming result, including logN
// when the layout inspection runs immediately after screenshot action sN.
type Work = (typeof import("./eval-v20-late-notes.ts").work)[number];

export const naturalScenes: Work[] = [{
  name: "museum-kiosk", prompt: "检查博物馆自助导览机的楼层切换。展开无障碍路线，确认底部图例没有挡住电梯标记。",
  pages: ["楼层总览", "二楼展厅", "无障碍路线"], seed: 46601, count: 3,
  views: [[336, 208, 30], [352, 216, 28]], pairs: [], logs: { 1: 45, 3: 310 },
  drops: ["log1"], kib: 176,
}, {
  name: "parcel-locker", prompt: "在测试机上走一遍寄件流程，核对小屏下柜格选择、尺寸提示和价格明细，停在确认寄件之前。",
  pages: ["寄件入口", "柜格选择", "尺寸说明", "价格明细", "寄件预览"], seed: 52981, count: 8,
  views: [[208, 364, 24], [216, 384, 30], [224, 380, 26]], pairs: [4],
  logs: { 2: 95, 4: 135, 7: 83 }, drops: ["s3", "s4", "log4", "s5", "s8"], kib: 240,
}, {
  name: "exam-preview", prompt: "用学生视角预览练习卷。检查长题干和表格换页，再看打印版最后一页的答题区有没有被截掉。",
  pages: ["试卷说明", "长题干", "跨页表格", "答题区", "打印预览"], seed: 73133, count: 7,
  views: [[240, 336, 17], [248, 352, 20], [272, 368, 18]], pairs: [],
  logs: { 2: 170, 3: 240, 5: 185, 7: 540 }, drops: ["log7"], kib: 288,
}, {
  name: "train-board", prompt: "对比候车大厅横屏和站台竖屏上的车次列表。切换中英文，逐屏检查晚点提示和末班车的检票口。",
  pages: ["大厅中文", "大厅英文", "站台中文", "站台英文", "晚点通知", "末班车"], seed: 58043, count: 12,
  views: [[368, 208, 22], [352, 200, 24], [208, 352, 23], [216, 360, 24]], pairs: [5, 10],
  logs: { 1: 44, 4: 86, 5: 130, 8: 142, 10: 210, 12: 76 },
  drops: ["s2", "log4", "s6", "log8", "s9", "s10", "log10", "s12"], kib: 288,
}, {
  name: "recipe-scale", prompt: "检查菜谱的人数换算。把四人份改成十二人份，确认配料表和步骤中的用量都能完整显示。",
  pages: ["四人份", "人数选择", "配料清单", "制作步骤"], seed: 32957, count: 5,
  views: [[196, 348, 30], [204, 360, 32]], pairs: [], logs: { 3: 70, 4: 110 },
  drops: [], kib: 192,
}, {
  name: "warehouse-pick", prompt: "用手持终端预览拣货单，检查批次筛选、长货位号和缺货行。最后导出列表布局记录。",
  pages: ["任务清单", "批次筛选", "货位详情", "缺货提示", "拣货列表"], seed: 29297, count: 9,
  views: [[184, 312, 21], [192, 320, 26], [208, 340, 24]], pairs: [9],
  logs: { 1: 110, 6: 190, 8: 160, 9: 780 }, drops: ["s7", "log9"], kib: 304,
}, {
  name: "caption-safe-area", prompt: "逐段核对竖屏短片的双语字幕，切换预览比例，标出遮住人物姓名条的位置。",
  pages: ["片头字幕", "对话一", "对话二", "人物姓名条", "片尾字幕"], seed: 91873, count: 10,
  views: [[240, 400, 33], [256, 416, 32], [224, 384, 38]], pairs: [],
  logs: { 2: 64, 5: 188, 8: 96 }, drops: ["log2", "s8"], kib: 272,
}, {
  name: "chart-export", prompt: "Review the weekly sales dashboard at tablet width. Compare the chart legend and axis labels with the exported preview.",
  pages: ["Weekly sales", "Region filter", "Chart legend", "Export preview"], seed: 84011, count: 6,
  views: [[384, 240, 27], [360, 232, 29]], pairs: [3],
  logs: { 2: 185, 3: 255, 6: 405 }, drops: [], kib: 320,
}];
