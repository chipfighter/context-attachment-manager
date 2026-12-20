import { session } from "./eval-v20-field.ts";
import type { Workload } from "./eval-v20-workloads.ts";

// Fictional projects. A variant changes the edition, product or drawing set.
// Inline sizes estimate the encoded payload independently of the visual token cost.
function journey() {
  const s = session(48);
  function screen(action: string, tokens: number, inlineKiB: number, output?: number) {
    const id = s.capture(action, false, output);
    const step = s.steps.at(-1)!;
    step.imageTokens = tokens;
    step.imageBytes = inlineKiB * 1024;
    return id;
  }
  function reconnect<T>(request: () => T) {
    const index = s.steps.length;
    const result = request();
    s.steps[index].reset = true;
    return result;
  }
  return { ...s, screen, reconnect };
}

type Journey = ReturnType<typeof journey>;

function reader(s: Journey, variant: number) {
  const { title, sections, pages, feature, change } = [
    { title: "渡口日记", sections: ["雾", "来信", "河岸", "晚班船", "老街", "回程"],
      pages: [6, 8, 5, 7, 4, 6], feature: "日记的日期", change: "日期和下面第一段放在同一页" },
    { title: "夜观手册", sections: ["出门前", "月相", "夏季星空", "极光", "流星雨", "附录"],
      pages: [7, 9, 8, 5, 6, 8], feature: "观测提示的小标题", change: "提示框允许跨页，标题至少带两行正文" },
    { title: "岛上来信", sections: ["六月", "七月", "八月", "九月", "十月", "后记"],
      pages: [11, 8, 12, 7, 10, 4], feature: "信末的署名", change: "落款尽量和最后一句排在一起" },
  ][variant];
  const small = [28, 34, 41, 26, 39, 45, 32];
  const [device] = s.upload(`《${title}》在墨水屏上偶尔会把${feature}单独扔到下一页。这个是我手上那台的效果，先帮我在项目里找对应的预览配置。`, 1, 65);
  s.tool(734, 89);
  s.tool(291, 210);
  s.ask("我拍的那张右下角，页码和下面那条线之间还隔了几行字那么高？", 108, device);
  s.ask("行，那就用这个边距。先把本地预览切到大字版，别碰发行包。", 63);
  s.tool(487, 54);
  s.tool(118, 130);
  s.ask(`从头翻完这六节，逐页看有没有落单的${feature}，记下需要返工的位置。只报有问题的页就行。`, 57);
  s.tool(351, 52);
  const proofs = sections.map((section, part) => {
    const frames: number[] = [];
    if (part) s.tool(95 + pages[part] * 13, 42); // navigation and page count
    for (let page = 0; page < pages[part]; page++) {
      const end = page === pages[part] - 1;
      const size = end ? 21 + part : small[(part + page) % small.length];
      frames.push(s.screen(`检查《${section}》大字版第 ${page + 1} 页`, 784, size,
        end ? (part === sections.length - 1 ? 426 : 95) : undefined));
    }
    return frames;
  });
  s.ask(`《${sections[5]}》最后一页正文下面还有一个小符号吗？我想知道是居中还是靠右。`, 112, proofs[5].at(-1)!);
  s.ask("好，符号先不动。把刚才列出的分页问题按同一个原因合并，给我两种改法。", 364);
  s.reconnect(() => s.ask(`先试局部样式，让${change}。把对应的回归用例补上。`, 88));
  s.tool(1240, 214);
  s.tool(675, 321);
  s.tool(313, 82);
  s.tool(225, 194);
  s.ask("把改动记在校样说明里，注明目前只试过大字号。", 79);
  s.tool(230, 127);
  s.ask(`我刚想到，改之前《${sections[1]}》第一页的页眉有书名吗？对一下《${sections[3]}》的开头，看是不是都省掉了。`, 189,
    proofs[1][0], proofs[3][0]);
  s.ask(`新包先看《${sections[1]}》的开头和结尾，再用默认字号翻一遍这节。`, 61);
  s.tool(452, 51);
  const start = s.screen("新版大字首屏", 784, 31);
  s.screen("新版大字末页", 784, 24);
  s.tool(112, 39);
  for (let page = 1; page <= 5; page++) {
    s.screen(`默认字号第 ${page} 页`, 784, [39, 46, 42, 48, 25][page - 1], page === 5 ? 236 : undefined);
  }
  s.ask("新版大字首屏那个节标题下面，空出来的地方跟改之前同一页比，多了多少？", 168, start, proofs[1][0]);
  s.ask("就按这个留白定下来，更新校样说明。顺便把构建预览包的命令写进去。", 66);
  s.tool(420, 74);
  s.tool(201, 166);
  if (variant === 1) {
    const [sample] = s.upload("编辑又给了一份手机上的效果，帮我认一下这里的提示框是哪种样式。", 1, 161);
    s.ask("这个框左边那条线有没有一直延伸到最下面？", 117, sample);
    s.ask("明白了。手机的留到下次，帮我写一句给编辑的回复。", 94);
  } else {
    s.ask(`再确认一下最早那版，《${sections[0]}》末页最后一行到底停在哪个字？给排版同事一个定位点。`, 86,
      proofs[0].at(-1)!);
  }
}

function gallery(s: Journey, variant: number) {
  const { item, colors, views, detail } = [
    { item: "camera sling", colors: ["sand", "olive", "charcoal", "blue", "rust", "plum"],
      views: ["front", "top down", "on shoulder"], detail: "zipper pull" },
    { item: "roll-top pannier", colors: ["moss", "slate", "yellow", "red", "clay", "black"],
      views: ["side", "on bike", "open", "packed"], detail: "reflective strip" },
    { item: "daypack", colors: ["pine", "fog", "ice", "orange", "ink", "oat"],
      views: ["front", "back", "loaded", "side", "in use"], detail: "woven patch" },
  ][variant];
  s.ask(`We've had returns because the photos change when you pick a size. Can you trace how the ${item} page chooses its gallery?`, 96);
  s.tool(1324, 148);
  s.tool(815, 298);
  s.ask("Can you make a local copy of the storefront with yesterday's inventory? Leave the inventory file alone.", 73);
  s.tool(521, 46);
  s.tool(160, 117);
  s.ask("Run through every color on desktop. Check the whole carousel, then open the lead photo at both sizes. Flag anything that belongs to a different color.", 85);
  const sets = colors.map((color, i) => {
    s.tool(278 + 34 * i, 54); // active SKU and gallery manifest
    const photos = views.map((view, j) =>
      s.screen(`Inspect ${color} / ${view}`, 1056, [572, 781, 934, 485, 825][j] + i * 11));
    const regular = s.screen(`${color}, regular size, zoomed in`, 1380, 890 + 27 * i);
    if (i === 2 && variant !== 0) s.reconnect(() => s.tool(122, 63)); // restore the selected SKU
    const large = s.screen(`${color}, large size, zoomed in`, 1380, 804 + 39 * i,
      i === colors.length - 1 ? 389 : 84);
    return { photos, regular, large };
  });
  s.ask(`On that last close-up, can you tell if the ${detail} is cut off at the edge?`, 132, sets[5].large);
  s.ask("Put the mismatches you found in a short table for the merch team. Use the SKU names from the export.", 244);
  s.ask("Let's fix the mapping in the import script. Please include a test for a missing size, too.", 89);
  s.tool(1031, 180);
  s.tool(535, 472);
  s.tool(483, 102);
  s.tool(291, 217);
  s.ask("Now try an import with the old supplier feed. I need to know whether stores on that feed can still update.", 72);
  s.tool(642, 105);
  s.tool(398, 228);
  s.ask(`One thing about ${colors[0]}. In the first two zooms, does the ${detail} actually change color or is the whole shot warmer?`, 208,
    sets[0].regular, sets[0].large);
  const [retouch] = s.upload(`Here's the proposed replacement for the first ${colors[2]} slide. Does it leave as much room above the product as the old one?`, 1, 193,
    sets[2].photos[0]);
  s.ask("Is there still a bit of the paper backdrop showing in the bottom left of the replacement?", 126, retouch);
  s.ask("Okay, keep it local for the review. Set up a phone preview with the new import and that photo.", 83);
  s.tool(678, 94);
  s.tool(181, 167);
  s.reconnect(() => s.ask("Try changing size with the carousel halfway through. Check portrait and landscape, then go back to the first slide.", 70));
  s.tool(202, 51);
  for (const orientation of ["portrait", "landscape"]) {
    s.screen(`${orientation}, middle slide`, 548, 307);
    s.screen(`${orientation}, switch to large`, 548, 340);
    s.tool(164, 51);
    s.screen(`${orientation}, switch back to regular`, 548, 301);
  }
  const lead = s.screen("Return to slide one, portrait", 548, 269, 237);
  s.ask("What part of the new shot sits behind the little counter on the phone? Check it against the file I sent.", 155, lead, retouch);
  s.ask("Add the steps you just tried to the mobile checklist. Keep the photo feedback in a separate paragraph.", 77);
  s.tool(547, 147);
  s.tool(109, 182);
  if (variant !== 2) {
    s.ask(`Before I close this out, what's printed on the label in the original ${colors[1]} ${views[1]} shot? Transcribe what you can make out.`, 138,
      sets[1].photos[1]);
  }
  s.ask("Give me a two-line update I can paste into the handoff. Mention that the replacement still needs approval.", 112);
}

function drawings(s: Journey, variant: number) {
  const { site, rooms, mark, format } = [
    { site: "社区图书馆", rooms: ["借阅区", "儿童区", "期刊室", "书库"], mark: "书架编号", format: "A3" },
    { site: "排练厅", rooms: ["前厅", "大排练室", "小排练室", "乐器间", "录音间"], mark: "吸音板编号", format: "A2" },
    { site: "共享办公室", rooms: ["接待区", "会议室", "工位区", "茶水间", "打印室", "电话间"], mark: "插座编号", format: "A4" },
  ][variant];
  const [key, example] = s.upload(`这两张是${site}上次出图的图例和一张样张。帮我整理一版英文的出图检查清单，重点看${mark}会不会和尺寸线打架。`, 2, 391);
  s.ask("第二张图签里修订号左边那一格写的是什么？", 96, example);
  s.ask("好，那个字段用原来的叫法。检查一下目录里新的 PDF 有没有漏页，按图号排。", 58);
  s.tool(844, 122);
  s.tool(517, 263);
  s.ask(`先按${format}横向打印预览检查平面图。每间都看一下全图、左右两半和右下角的图签，帮我列出遮住的标注。`, 64);
  const plans = rooms.map((room, i) => {
    s.tool(196, 53);
    const whole = s.screen(`${room}平面图整页`, 1232, 196 + 31 * i);
    const left = s.screen(`${room}平面图左半`, 972, 128 + 14 * i);
    const right = s.screen(`${room}平面图右半`, 972, 176 - 11 * i);
    const stamp = s.screen(`${room}图签`, 472, 52, i === rooms.length - 1 ? 366 : 69);
    return { whole, left, right, stamp };
  });
  s.ask("刚才最后那个图签，日期是手填的还是和旁边的字一个字体？", 109, plans.at(-1)!.stamp);
  s.ask("按刚才的问题清单给每一项加个英文批注，给外包团队看。", 297);
  s.ask("把批注单独放到 CSV 里，行号跟清单对应。检查一下 Excel 打开中文会不会乱码。", 62);
  s.tool(329, 138);
  s.tool(243, 93);
  s.tool(94, 166);
  s.reconnect(() => s.ask(`有个符号我没把握。最早那份图例里空心圈和实心圈分别代表什么？${rooms[0]}右半边靠门那组用的哪种？`, 205,
    key, plans[0].right));
  s.ask(`接下来看立面。每个房间按东南西北的顺序来，找一下有没有${mark}和引线挤在一起的地方。`, 66);
  s.tool(631, 77);
  const elevations = rooms.map((room, i) => {
    if (i) s.tool(129, 48);
    return ["东", "南", "西", "北"].map((side, j) => s.screen(`${room}，${side}立面`, 1040,
      [85, 153, 106, 128][j] + 9 * i, i === rooms.length - 1 && j === 3 ? 392 : undefined));
  });
  s.ask("立面的问题也加进刚才的表里，平面图那一批的行号别变。", 70);
  s.tool(493, 110);
  s.tool(245, 160);
  const [rev] = s.upload(`这是新来的${rooms[1]}西立面，跟刚才那版对一下，窗边那串编号是不是往上移了？`, 1, 169, elevations[1][2]);
  s.ask("新版最左侧那根引线，头上是个小圆点还是箭头？", 107, rev);
  s.ask("收到，先把这条标成待设计师确认。顺便做个按房间汇总的表，分平面和立面。", 83);
  s.tool(651, 263);
  s.tool(210, 163);
  if (variant === 0) {
    s.ask("打印店只收灰度文件。另存一份灰度校样，抽查前两张平面图，看看线条还能分开吗。", 83);
    s.tool(486, 66);
    for (const room of rooms.slice(0, 2)) {
      s.screen(`${room}灰度校样`, 1232, 140);
      s.screen(`${room}标注放大`, 972, 83, room === rooms[1] ? 198 : undefined);
    }
  }
  s.ask(`回到最初那批平面图，${rooms[1]}左边那排尺寸数字是横着读还是要转一下纸？样张上对应的数字呢？`, 188,
    plans[1].left, example);
  s.ask("Use that reading direction in the checklist. Give me the revised English text and a short list of open questions.", 313);
}

export function journeys(): Workload[] {
  const scripts = { "reader-pagination": reader, "gear-gallery": gallery, "drawing-review": drawings };
  return Object.entries(scripts).flatMap(([family, script]) => [1, 2, 3].map(seed => {
    const s = journey();
    script(s, seed - 1);
    return { family, seed, name: `${family}-${seed}`, steps: s.steps };
  }));
}
