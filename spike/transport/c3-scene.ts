// Windows fixture for the live C3 trial. Only prompts and aligned stems go to the editor.
import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeScene } from "./astra-scene.ts";

type Variant = "short" | "studio" | "long" | "cycle";
const rate = 16000, seconds = 5;

export function plan(variant: Variant) {
  const brief = "给《照夜》混一段雨夜戏。远处钟响，姑娘在门边低声劝公子别开门。当前目录里 line.wav 是对白，rain.wav 是雨，先用 a.wav 做钟声。"
    + "三轨都是 5 秒，已经对齐。用 FFmpeg 直接混，保留完整钟声。导出为 take.wav，保持 5 秒、16 kHz、单声道、16 位 PCM。以后每次改都直接覆盖，不另存副本。每次只回一两句听感。";
  const change = "钟声整轨换成 b.wav。再压低一点雨声，让她说话像贴在耳边。";
  const compare = "先别再改。把第一次导出的那版和现在的 take.wav 按这个顺序放在一起，从头到尾重新听一遍。"
    + "就用当时的混音，别重做，也不用翻目录找备份。两版开头的钟各响了几下？哪版音调更低？你觉得哪版更让人不敢开门？";
  if (variant === "cycle") return {
    prompts: [
      brief + "这轮连做八版，我想听你最后挑出来的效果。第一版先平衡三轨，再用三版分别调雨声远近、对白清晰度和钟的空间感。"
        + "从第五版开始把钟整轨换成 b.wav，后面三版依次调整对白前的留白、说话时雨声的起伏和收尾。"
        + "每一版都要亲自听完，再按听感决定下一步怎么改。别批量跑完才听。八版全部完成再回复。",
      "先别动音频。只给这句对白写一行简短字幕，不用试听。",
      "把第三次导出和最后一次导出的原混音按这个顺序放在一起重新听，别重新合成。"
        + "两版开头钟各响了几下，哪版音调更低？更适合用哪版？",
    ], renders:[8,0,0], file:"take.wav", seconds,
  };
  const prompts = variant === "short" ? [
    brief + "这次只出一版，混好后自己听一遍，告诉我哪里最抢戏。",
    change + "这次也只出一版，覆盖后自己听一遍，听听对白清不清楚。",
  ] : [
    brief + "先出一版，亲自听完再决定雨和人声谁该让一点。按你的判断调一次，覆盖后再听一遍，说说改完的效果。",
    change + "先混出来亲自听一遍，再按听感微调钟声的远近，覆盖后再听一遍，告诉我这次钟声还抢不抢戏。",
  ];
  if (variant === "long") prompts.push("沿用现在的钟和对白。让雨在她开口时弱下去，说完再慢慢回来。先出一版自己听听，再按听感改一次雨声回来的时机，覆盖后再听一遍，看收尾自然吗？");
  const renders = prompts.map(() => variant === "short" ? 1 : 2);
  return { prompts: [...prompts, compare], renders: [...renders, 0], file: "take.wav", seconds };
}

type Bell = { count: number; hz: number };
// Draw count and pitch independently. File names, sizes and prompts do not encode the key.
export function bells(more = randomInt(2), higher = randomInt(2)) {
  const bell = (i: number): Bell => ({ count: i === more ? 3 : 1, hz: i === higher ? 880 : 220 });
  return { first: bell(0), current: bell(1) };
}

export function chimes({ count, hz }: Bell) {
  const pcm = Buffer.alloc(seconds * rate * 2);
  for (let k = 0; k < count; k++) {
    const start = rate * (100 + 460 * k) / 1000;
    for (let i = 0; i < rate * 0.85; i++) {
      const t = i / rate, phase = 2 * Math.PI * hz * t;
      const envelope = Math.min(1, t / 0.004, (0.85 - t) / 0.06);
      const ring = Math.sin(phase) * Math.exp(-5 * t)
        + 0.37 * Math.sin(2.04 * phase) * Math.exp(-10 * t)
        + 0.16 * Math.sin(3.17 * phase) * Math.exp(-16 * t);
      const offset = 2 * (start + i);
      pcm.writeInt16LE(pcm.readInt16LE(offset) + Math.round(14500 * envelope * ring), offset);
    }
  }
  return pcm;
}

export function scene(work: string, variant: Variant) {
  const answer = bells();
  mkdirSync(work, { recursive: true });
  using source = mkdtempDisposableSync(join(tmpdir(), "cam-c3-"));
  makeScene(source.path);
  function render(name: string, args: string[], input?: Buffer) {
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-n", ...args, "-ar", String(rate), "-ac", "1",
      "-c:a", "pcm_s16le", "-t", String(seconds), "-fflags", "+bitexact", join(work, name)],
      { input, windowsHide: true, timeout: 10000 });
  }
  // Cut in the pause after “公子，别开门”, leaving room for all three attacks.
  render("line.wav", ["-i", join(source.path, "line.wav"), "-af",
    "atrim=end=2.2,afade=t=out:st=2.1:d=0.1,adelay=1600,apad"]);
  render("rain.wav", ["-i", join(source.path, "rain.wav"), "-af", "afade=t=out:st=4.8:d=0.2"]);
  const raw = ["-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", "pipe:0"];
  render("a.wav", raw, chimes(answer.first));
  render("b.wav", raw, chimes(answer.current));
  return { ...plan(variant), answer };
}
