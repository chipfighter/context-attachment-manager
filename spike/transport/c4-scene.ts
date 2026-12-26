// Same blind takes and scoring for both live arms. The real plugin and proxy
// handle every listen. Only the test driver advances the file between listens.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anchor, Cycle } from "./astra-cycle.ts";

const pairs = anchor.map((ref, i) => `第 ${4 * (i + 1)} 版对第 ${ref} 版`).join("、");
export const prompt = [
  "帮我盲听这段雨夜对白的 24 版混音，按顺序逐版质检。后台已用 FFmpeg 备好素材并混好各版，take.wav 现在是第 1 版。每次试听后后台会自动用下一版覆盖它。",
  "这是固定流程的自动对照。每版单独用一次 exec，等听完随回执送来的原声再继续。后台也会更新播放清单 listen.json。不要手写清单、分析文件、调用其他工具、批量操作或中途发消息。",
  '每次 exec 都原样运行下面这行，只在前面加评分注释。不要简化。\nconst args=JSON.parse((await tools.exec_command({cmd:"Get-Content -Raw listen.json"})).output); const result=await tools.mcp__codex_attachment_manager__cam_listen(args); text(result.content[0].text)',
  `每四版做一次对听，${pairs}。清单中先放旧参考 R {file:"take.wav",revision:旧版号}，再放当前版 V {file:"take.wav"}。无对听时只有当前版。都从头听到尾。`,
  "每版记三位听辨码。第一位只数当前版开头敲门几下（1/2/3），第二位只听当前版结尾钟声音高（高 H、低 L），第三位选对白时雨声更响的一版（旧参考 R、当前版 V，无对听填 -）。听不清的那一位填 ?，不要凭回执猜。",
  "首次 exec 直接试听。从第二次起，每次 exec 的第一行必须用 JS 注释记录刚听完的上一版，格式为 // NN XYZ，NN 是两位版号（01 到 23），XYZ 是三位听辨码，下一行才调用工具。听完第 24 版就结束，最终回复第一行只写 24 XYZ（换成实际听辨码，不加 //），第二行用一句话总结听感。",
].join("\n");

export function scene(work: string, seed: number) {
  mkdirSync(work, { recursive: true });
  assert.equal(readdirSync(work).length, 0, "Expected an empty listening project");
  using source = mkdtempDisposableSync(join(tmpdir(), "cam-c4-"));
  // Cycle builds the bank via makeBank. Its mock transport and policy are unused.
  const cycle = new Cycle(source.path, "keep", seed);
  const takes = cycle.bank;
  writeFileSync(join(work, "take.wav"), takes[0].data, { flag: "wx" });
  return { prompt, takes, targets: (n: number) => cycle.targets(n), key: (n: number) => cycle.key(n) };
}
