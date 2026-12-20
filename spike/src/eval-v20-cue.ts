// Offline experiment only. Abstain on ambiguous requests and avoid truncating a later qualifier.
const visual = /截图|图片|照片|图像|画面|图表|[张看原附此该这那]图|图[里中上]|\b(?:screenshots?|images?|photos?|pictures?|diagrams?|charts?)\b/i;
const inspect = /看|对比|比较|比对|核对|检查|辨认|识别|读出|描述|区别|差异|不同|一致|什么|几[个张]|多少|哪[个里边]|\b(?:compare|check|inspect|review|look at|read|describe|identify|verify|match|differences?|what|which|where|how many)\b/i;
const metadata = /路径|文件名|后缀|哈希|大小|格式|链接|引用|代码|\b(?:paths?|files?|filenames?|sizes?|hash(?:es)?|urls?|links?|references?|formats?|code)\b/i;
const edit = /润色|翻译|改写|校对|纠错|精简|缩写|改短|扩写|总结|概括|\b(?:rewrite|rephrase|proofread|translate|summari[sz]e|paraphrase|shorten)\b/i;
const change = /改|修|写|编[辑写]|调整|\b(?:edit|fix|revise|update|write|polish|correct|change)\b/i;
const prose = /文字|文本|文案|错别字|措辞|标题|段落|段话|句子|说明|邮件|语法|\b(?:text|copy|wording|typos?|grammar|spelling|captions?|titles?|paragraphs?|sentences?|emails?|prose)\b/i;
const textOnly = /只(?:处理|用|看|讨论|关注)?(?:文字|文本|文案)|\b(?:text[ -]only|only the text)\b/i;
const negative = /不[要用必看需]|无需|别(?=[再看对比查检改写翻润])|禁止|\b(?:no|not|never|without|skip|don['’]t)\b/i;

export function reviewCue(text: string): "compare" | "edit" | "neutral" {
  if (text.length > 4096) return "neutral";
  const request = text
    .replace(/^[ \t]*>.*$/gm, "")
    .replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|"[^"\n]*"|\B'[^'\n]*'|“[^”]*”|「[^」]*」/g, " ")
    .replace(/https?:\/\/\S+|(?<![\w.\p{L}-])[\w.\p{L}-]+\.(?:png|jpe?g|webp|gif|svg)\b|\b\w+\([^()]*\)/giu, " ");
  let compare = false, editing = false, hasVisual = false;
  for (const clause of request.split(/[，。！？；,.;!?\n]|(?<=图|片)(?=只)/)) {
    if (negative.test(clause)) continue;
    if (visual.test(clause) && !metadata.test(clause)) {
      hasVisual = true;
      if (inspect.test(clause)) compare = true;
    }
    if (textOnly.test(clause) || edit.test(clause) || (change.test(clause) && prose.test(clause))) editing = true;
  }
  if (editing) return hasVisual ? "neutral" : "edit";
  return compare ? "compare" : "neutral";
}

// An isolated question about visible detail is a weak signal only when a
// previous action already established a visual subject. Do not infer IDs.
export function followUp(prompt?:string) {
  if(!prompt || prompt.length>180 || /[\x60“”"「」]|https?:|^\s*>/i.test(prompt)) return "unknown";
  if(negative.test(prompt) || metadata.test(prompt) || edit.test(prompt) || textOnly.test(prompt) ||
    /(?:只回|回复|复述|记录|记得|之前选|定稿|按刚才|生成|运行|写入|执行|提交)|\b(?:recap|remember|decided|list|run|submit|write|generate)\b/i.test(prompt)) return "work";
  if(!/[?？]|几[个张行列处次]|有没有|多少|能否|\b(?:is|are|does|which|what|where|how)\b/i.test(prompt))
    return "unknown";
  if(/颜色|位置|间距|对齐|像素|边缘|背景|文字|字体|按钮|图标|尺寸|几[个行列]|哪[边侧]|是否|有没有|一致|区别|一样|\b(?:colou?r|position|align\w*|spacing|width|height|edge|inside|under|above|below|same|visible|different|background|how many)\b/i.test(prompt))
    return "detail";
  return prompt.length<=72?"brief":"unknown";
}

// Offline only. A possible pointer back to one previously omitted screen.
// Without an unambiguous local source the caller must abstain.
export function revisit(prompt?: string) {
  const hint = followUp(prompt);
  if (!prompt || (hint !== "detail" && hint !== "brief") || reviewCue(prompt) === "edit") return false;
  const past = /刚才|当时|原来|之前|回到|回头|\b(?:was|were|did|going back|earlier|originally)\b/i;
  const place = /左|右|上方|下面|角落|边上|顶[端部]|底[端部]|位置|图标|\b(?:side|edge|under|above|below|left|right|top|bottom|visible|line|corner)\b/i;
  return (visual.test(prompt) || place.test(prompt)) && (past.test(prompt) || hint === "detail");
}
