import assert from "node:assert/strict";
import test from "node:test";
import { reviewCue } from "./eval-v20-cue.ts";

test("visual inspection and questions about pictured details", () => {
  for (const text of [
    "帮我对比一下这两张截图", "请看图核对按钮的位置", "照片里有几个人？", "两张图有什么区别？",
    "Check the screenshot for clipping.", "What colour is the sign in the photo?",
    "Do the two images match?", "Read the label on this diagram.",
  ]) assert.equal(reviewCue(text), "compare", text);
});

test("explicit text work, including requests to skip visual review", () => {
  for (const text of [
    "把这段话改短一点", "不用看图，只润色一下文案", "把“检查截图”翻译成英文。", "别看图只改错别字",
    "Just fix the typos.", "Don't check the photo, rewrite the caption.",
    "Proofread the email.", "Summarize this paragraph in Chinese.", "只处理文字", "Text only, please.",
  ]) assert.equal(reviewCue(text), "edit", text);
});

test("file operations, quotations and code are weak evidence", () => {
  for (const text of [
    "", "继续", "对比一下这两段代码", "看一下图片路径", "核对截图文件名", "之前上传了一张照片。",
    "Check screenshot.png", "Compare image sizes", "Check the image URL", "Compare image hashes.",
    "她说“帮我看看这张图”", 'He said "check the screenshot".', "  > Compare the photos", "检查截图.png",
    "`check the image`", "```ts\n// 查看截图\ncompare(images)\n```", "compare(images)",
  ]) assert.equal(reviewCue(text), "neutral", text);
});

test("abstain on negated, mixed and excessively long instructions", () => {
  for (const text of [
    "不需要对比照片", "别改文案", "先看一下截图，然后改写说明。", "不看图", "不要只看图",
    "Do not compare the images.", "No need to rewrite the text.",
    "Inspect the screenshot and edit the paragraph.", "Translate the text in the picture.",
    "Compare these images. " + "x".repeat(100_000) + " Rewrite the text.",
  ]) assert.equal(reviewCue(text), "neutral", text);
});
