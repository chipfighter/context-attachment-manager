// Fixed before scoring. A step is one complete tool result (one or two PNGs,
// or a text log). The extra screenshot in a pair has a different geometry.
import { png } from "./testkit.ts";

type View = [width: number, height: number, noisyPercent: number];
export type Scene = {
  name: string; prompt: string; pages: string[]; seed: number; features: boolean;
  count: number; views: View[]; pairs: number[]; logs: Record<number, number>;
  drops: string[]; limitsKiB: number[];
};
const editor: Scene = {
  name: "editor", prompt: "排查合并后的编辑器布局回归。切换主题和分栏，检查光标位置并保存诊断记录。",
  pages: ["浅色单栏", "深色双栏", "折叠侧栏", "还原工作区"], seed: 30017, features: false,
  count: 21, views: [[288, 180, 10], [272, 160, 14], [320, 200, 12]], pairs: [],
  logs: { 2: 340, 6: 450, 9: 290, 13: 380, 17: 420, 20: 300 },
  drops: ["s4", "log6", "s7", "s14", "s16", "log17", "log20", "s21"], limitsKiB: [256, 2048],
};
export const scenes: Scene[] = [{
  name: "booking", prompt: "检查手机预约流程，切换日期、选择场次和座位，核对订单。停在提交前。",
  pages: ["选择日期", "切换场次", "核对座位", "订单预览"], seed: 7121, features: true,
  count: 19, views: [[168, 320, 25], [192, 336, 29], [176, 352, 24]], pairs: [4, 12],
  logs: { 3: 120, 7: 210, 11: 180, 16: 130 },
  drops: ["s4", "s5", "log7", "s9", "s12", "s14", "log16", "s19"], limitsKiB: [320, 2048],
}, {
  name: "slides", prompt: "检查演示文稿放映效果。逐页核对图片裁切和页码，比较修改前后版式并记录问题。",
  pages: ["封面", "目录", "图文页", "详情放大", "演示预览"], seed: 9011, features: true,
  count: 16, views: [[300, 180, 34], [320, 200, 30], [360, 225, 36], [420, 256, 39]], pairs: [6, 10],
  logs: { 4: 160, 8: 230, 13: 150 },
  drops: ["s3", "s6", "log8", "s10", "s11", "log13", "s16"], limitsKiB: [368, 2048],
}, editor, { ...editor, name: "editor-continuous", drops: [] }];

export const laptop: Scene = {
  name: "laptop", prompt: "逐项检查笔记本上的视频剪辑器。从素材库拖入片段，核对预览、字幕和导出设置。",
  pages: ["素材库", "时间线", "字幕预览", "导出设置"], seed: 18343, features: true,
  count: 8, views: [[1440, 900, 18], [1366, 768, 23], [1440, 900, 25]], pairs: [7],
  logs: { 1: 260, 4: 380, 6: 270 }, drops: ["s3", "log4", "s6", "log6", "s7", "s8"], limitsKiB: [3072],
};
// Independent workflow reserved for validation. Do not fold into the above.
export const holdout: Scene = {
  name: "floorplan", prompt: "检查房间平面图，分区放大，比较家具移动前后的通道宽度，生成问题清单。",
  pages: ["全屋", "卧室", "玄关", "客厅", "厨房"], seed: 48817, features: false,
  count: 23, views: [[360, 240, 32], [320, 240, 26], [448, 252, 28]], pairs: [3, 11, 17],
  logs: { 1: 210, 5: 140, 10: 260, 14: 180, 19: 220 },
  drops: ["s3", "log5", "s8", "s11", "s12", "s15", "s17", "log19", "s22"], limitsKiB: [448],
};

// A compressible chrome/sidebar, content panel with variable entropy and
// changing rows. The script measures transport only, not visual answers.
function screenshot(scene: Scene, n: number, detail: boolean) {
  const [w, h, percent] = scene.views[(n - 1) % scene.views.length];
  const width = detail ? Math.floor(w * 0.7) : w, height = detail ? Math.floor(h * 0.7) : h;
  let state = scene.seed + 2 * n + Number(detail);
  return png(width, height, (x, y) => {
    if (y < height / 12) return [27, 43, 63];
    if (x < width / 6) return Math.floor(16 * y / height) === 2 + n % 12 ? [75, 99, 180] : [225, 231, 239];
    if (y < height * (1 / 12 + 1.2 * percent / 100)) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return [state >>> 24, state >>> 16 & 255, state >>> 8 & 255];
    }
    if (y % 15 < 3 && x % 61 < 49 && x < width * 0.78) return [88, 97, 112];
    return [249, 249, 250];
  });
}

type Json = Record<string, any>;
export type Step = { call: Json; result: Json; reply: string; notes: string[] };
export function script(scene: Scene): Step[] {
  const steps: Step[] = [];
  let image = 0;
  for (let n = 1; n <= scene.count; n++) {
    const page = scene.pages[Math.floor((n - 1) * scene.pages.length / scene.count)];
    const call = { type: "function_call", call_id: "s" + n, name: "screenshot", arguments: JSON.stringify({ page, n }) };
    const notes: string[] = [];
    const output = (scene.pairs.includes(n) ? [false, true] : [false]).map(detail => {
      const id = "IMG-" + String(++image).padStart(3, "0");
      if (scene.features) notes.push("[//]: # (cam " + id + " 界面:" + page + "｜第 " + n + " 步" + (detail ? "局部" : "全图") + ")");
      return { type: "input_image", image_url: "data:image/png;base64," + screenshot(scene, n, detail).toString("base64") };
    });
    steps.push({ call, result: { type: "function_call_output", call_id: call.call_id, output },
      reply: "已核对「" + page + "」第 " + n + " 步，继续检查" + (scene.logs[n] ? "布局记录。" : "后续状态。"), notes });
    if (scene.logs[n]) {
      const log = { type: "function_call", call_id: "log" + n, name: "inspect_layout", arguments: call.arguments };
      const text = Array.from({ length: scene.logs[n] }, (_, i) => JSON.stringify({
        page, selector: "#viewport > div:nth-child(" + (i + 1) + ")", top: i * 28 - n * 57, visible: i % 17 === 0, width: 640,
      })).join("\n");
      steps.push({ call: log, result: { type: "function_call_output", call_id: log.call_id, output: text },
        reply: "已记录「" + page + "」的 " + scene.logs[n] + " 条布局数据。", notes: [] });
    }
  }
  return steps;
}
