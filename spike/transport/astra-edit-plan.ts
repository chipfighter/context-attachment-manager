// Fixed before the creative trials. The user prompts do not name a listening tool.
const common = "素材都在当前目录，line.wav 是台词，rain.wav 是雨，knock.wav 是敲门。用 FFmpeg 做，导出 24 kHz、单声道、16 位 PCM WAV。只处理当前目录的素材，不联网，简短回复。";
export const scenes = {
  door: [
    "做一段 10 秒的古装悬疑剧声音小样。雨夜，有人敲门，姑娘压低声音拦住公子。把素材混成 v1.wav，导出后亲自听一遍，告诉我最影响氛围的地方。" + common,
    "敲门声还是有点突兀，让它远一点，雨声在人说话的时候再小点。另存 v2.wav。两版都重新听一下，比较哪一版更自然。",
    "保留第二版的雨声，把末尾的留白再拉长半秒，存成 final.wav。听一下最后三秒，看看有没有突然截断。",
    "只用一句话概括这几版做了哪些调整。"
  ],
  overwrite: [
    "配一段 10 秒的雨夜对白，敲门放在开头，声音从远处传来。输出 mix.wav，听听成品，台词别被挡住。" + common,
    "人物离得太远了，声音往前放，敲门声提前一些。直接覆盖 mix.wav，重新听一下改后的效果。",
    "再压一压台词背后的雨声，最后补一声低沉的雷，雷声你自己合成。还是覆盖 mix.wav。听一遍新版本，结尾不要盖住最后几个字。",
    "把最终版文件名发给我就行。"
  ],
  foley: [
    "做一个十秒的悬疑开场，先听一下原台词 line.wav，再自己合成一声有余韵的低沉钟声，和台词、雨声混成 bell.wav。听一遍混好的小样，看钟声会不会抢戏。" + common,
    "钟声短一点，换成更闷、更轻的声音，另存 soft.wav。只重听两版钟声出现的那几秒，帮我选一个。",
    "用你选的那一版做底，开头再添两声敲门，另存 end.wav。听过成品再告诉我是不是太挤。",
    "写一行音效清单给剪辑师。"
  ],
  open: [
    "帮我把这段雨夜对话做成一个十秒左右的广播剧片段，台词前要听见敲门。先做两种远近感明显不同的版本，分别叫 close.wav 和 far.wav。都听一下，选一个更有悬念的。" + common,
    "按你的选择继续改，台词清楚一点，敲门和开口之间多留一小口气，导出 edit.wav。自己听听再调整，别只看数字。",
    "末尾等人声停了再慢慢收雨声。导出 done.wav，再检查一下听感。",
    "给这个场景起个四字的名字。"
  ],
};
export type Scene = keyof typeof scenes;
export type Pathway = "guided" | "discover" | "native";
export const targets: Record<Scene, string[][]> = {
  door: [["v1.wav"], ["v1.wav","v2.wav"], ["final.wav"], []],
  overwrite: [["mix.wav"], ["mix.wav"], ["mix.wav"], []],
  foley: [["line.wav","bell.wav"], ["bell.wav","soft.wav"], ["end.wav"], []],
  open: [["close.wav","far.wav"], ["edit.wav"], ["done.wav"], []],
};
export const plan: [Pathway, Scene][] = [
  ["guided", "door"], ["native", "door"], ["discover", "door"], ["guided", "overwrite"],
  ["guided", "foley"], ["guided", "open"],
];
