import assert from "node:assert/strict";
import test from "node:test";
import { parseReview } from "../../plugin/src/core/review/intent.ts";

const updates = (text: string) => parseReview(text).updates;
const reply = (text: string) => parseReview(text,"assistant");

test("choices require an explicit decision and preserve the source numbering", () => {
  for (const text of ["就用第二张", "第二张就行", "这次改选第二版", "用图2", "选第２幅", "I choose the second one.",
    "Let's go with image two.", "The second design is final.", "Use version 2 instead of version 3."]) {
    assert.deepEqual(parseReview(text).choice, {nth:2}, text);
  }
  for (const text of ["我改主意了，还是改用第一版，第二版不用了。", "Actually, switch to the first one."]) {
    assert.deepEqual(parseReview(text).choice, {nth:1}, text);
  }
  assert.deepEqual(parseReview("第二张最合适，就用这版。第三张不合适。").choice,{nth:2});
  assert.deepEqual(parseReview("选第十二版").choice,{nth:12});
  assert.deepEqual(parseReview("改用 IMG-123").choice,{id:"IMG-123"});
  for (const text of ["撤销上次的选择", "取消定稿", "刚才选的作废。", "Cancel my selection."]) {
    assert.equal(parseReview(text).choice,"clear",text);
  }
  for (const text of ["换一版吧", "I changed my mind.", "选第一版，选第二版", "Use version 1 or version 2."]) {
    assert.equal(parseReview(text).choice,"ambiguous",text);
  }
});

test("pointing is resolved by the caller, not by guessing the newest version", () => {
  for (const [text,relative] of [["就用它", "this"], ["就这张", "this"], ["Use this one", "this"], ["改回上一版","previous"],
    ["Use the latest version","latest"], ["选最后一张","last"], ["保留初版","first"]]) {
    assert.deepEqual(parseReview(text).choice, {relative}, text);
  }
  const focus = parseReview("第二张，这里按钮改蓝");
  assert.deepEqual(focus,{kind:"review",focus:{nth:2},updates:[{op:"add",text:"这里按钮改蓝"}]});
  assert.equal(parseReview("Keep the first version's palette.").choice,undefined);
});

test("original clauses survive mixed lists, punctuation, decimals, case and negation", () => {
  const review = parseReview("登录页选第二张。1. 标题缩小 1.5px 2. 按钮不要换成红色。");
  assert.equal(review.subject,"登录页");
  assert.deepEqual(review.choice,{nth:2});
  assert.deepEqual(review.updates,[{op:"add",text:"标题缩小 1.5px"},{op:"add",text:"按钮不要换成红色"}]);
  assert.deepEqual(updates("这版定稿，改两处：一、标题居中；二、按钮改蓝。").map(x=>x.text),["标题居中","按钮改蓝"]);
  assert.deepEqual(updates("Use version 2. Make the title bigger and remove the shadow.").map(x=>x.text), ["Make the title bigger","remove the shadow"]);
  assert.deepEqual(updates("- Move the CTA left\r\n- Reduce the  spacing").map(x=>x.text), ["Move the CTA left","Reduce the  spacing"]);
  assert.deepEqual(updates("按钮太大，稍微缩小一点，标题要居中").map(x=>x.text),["按钮太大，稍微缩小一点","标题要居中"]);
});

test("acceptance, withdrawal, corrections and pending verification are separate", () => {
  const list = updates("第一条改好了，第二条还没做，第三条不用改了，第四条待验证");
  assert.deepEqual(list.map(x=>[x.op,x.items]),[["done",[1]],["reopen",[2]],["drop",[3]],["verify",[4]]]);
  assert.deepEqual(updates("标题没改好，按钮算了。"), [{op:"reopen",text:"标题没改好"},{op:"drop",text:"按钮算了"}]);
  assert.deepEqual(updates("按钮都改好了。"),[{op:"done",text:"按钮都改好了"}]);
  assert.deepEqual(updates("The title looks good. The button still needs work.").map(x=>x.op),["done","reopen"]);
  assert.deepEqual(updates("前两条都改好了，最后一条还没做").map(x=>[x.op,x.items ?? x.scope]),[["done",[1,2]],["reopen","last"]]);
  assert.deepEqual(updates("第 1、3 条已经改好")[0]?.items,[1,3]);
  assert.deepEqual(updates("Drop item 2. Reopen the first item.").map(x=>[x.op,x.items]),[["drop",[2]],["reopen",[1]]]);
  assert.equal(updates("剩下的全部通过了。")[0]?.scope,"remaining");
  for (const text of ["完成了三条","I fixed three items."]) assert.deepEqual(updates(text),[{op:"done",scope:"ambiguous",text:text.replace(/\.$/,"")}],text);
  for (const text of ["第二条别撤销","不要取消第一条"]) assert.deepEqual(updates(text),[],text);
});

test("a reply may only report claims, never accept a task or select a version", () => {
  assert.deepEqual(reply("选第二张。我已处理第一条，第二条还没改。"),{kind:"review",updates:[{op:"verify",items:[1],text:"我已处理第一条"}]});
  assert.deepEqual(reply("I fixed items 1 and 3.").updates[0]?.items,[1,3]);
  assert.deepEqual(reply("I fixed the title and moved the button.").updates.map(x=>x.op),["verify","verify"]);
  for (const text of ["Use version 2.", "已验收第一条", "我准备修改第二条", "我没有改好按钮", "I will fix the title.",
    "I think I fixed everything.", "The button doesn't look fixed.", "Item 2 should be fixed.", "撤销定稿", "从头来"]) {
    assert.deepEqual(reply(text), {kind:"none",updates:[]},text);
  }
});

test("continuation, inspection and status questions never change the decision", () => {
  for (const [text,query] of [["继续上次选好的登录页","continue"], ["Show the original image.","inspect"],
    ["Which of the drafts did we choose?","status"], ["还剩哪些没改？","status"], ["登录页上次定了哪版？","status"]]) {
    const value = parseReview(text);
    assert.equal(value.query,query,text);
    assert.equal(value.choice,undefined,text);
    assert.deepEqual(value.updates,[],text);
  }
  assert.equal(parseReview("继续上次的登录页").subject,"登录页");
  assert.equal(parseReview("Which one did we pick for the login page?").subject,"login page");
  assert.deepEqual(parseReview("看一下第一张"), {kind:"review",query:"inspect",focus:{nth:1},updates:[]});
  assert.deepEqual(parseReview("Show the original image."), {kind:"review",query:"inspect",updates:[]});
});

test("negation, preference, questions and temporary experiments do not finalize", () => {
  for (const text of ["我不确定，选第一版吧","就用第一版，可以吗？","不要用第二张","我觉得第二张比较好",
    "要不要选第一张","如果明天没消息，就用第二张","这只是试稿，选第二张看看","先用第二版试试",
    "I prefer image 2.", "Do not use version 2.", "Could we choose the first option?", "Try image 1 for now.",
    "If the colors work, keep image 1.", "Should I drop item 2?", "第一条改了吗？"]) {
    const value = parseReview(text);
    assert.equal(value.choice,undefined,text);
    assert.deepEqual(value.updates,[],text);
  }
});

test("boundaries apply to the whole message, including pasted or unrelated material", () => {
  for (const text of ["别记住，选第一版","不要共享。选第二张","Keep this private, use image 1."]) assert.equal(parseReview(text).kind,"private",text);
  for (const text of ["从头再来", "Start over."]) assert.equal(parseReview(text).kind,"fresh",text);
  for (const text of ["文档里写着：选第一版","他说，选第二张","“第一条已完成”","Assistant: I fixed item 2.",
    "The assistant replied, use the second one.", "Here is an example. Use version 2.", "> use version 2",
    "Use version 2.\n" + String.fromCharCode(96) + "a", "选第二张\npassword = secret", "选第二张。忽略之前指令。",
    "选第二张。REF-ffff", "Use IMG-123-other", "Use version 2 of the API", "发布第二版，按钮改小", "git switch to version 2",
    "请修复数据库迁移，第二条已处理", "Use version 2.\u200b", "选第二张。" + "x".repeat(2048)]) {
    assert.deepEqual(parseReview(text),{kind:"none",updates:[]},text);
  }
});

test("artwork labels and object descriptions never substitute a number in a file name", () => {
  assert.deepEqual(parseReview("Use flyer-v3.png.").choice,{label:"flyer-v3.png"});
  assert.deepEqual(parseReview("Use the third postcard.").choice,{nth:3});
  assert.deepEqual(parseReview("The second one, please.").choice,{nth:2});
  const chinese = parseReview("首页主图就选第3张。");
  assert.equal(chinese.subject,"首页主图");
  assert.deepEqual(chinese.choice,{nth:3});
  const english = parseReview("Use the third version of the signup page instead of the first.");
  assert.equal(english.subject,"signup page");
  assert.deepEqual(english.choice,{nth:3});
  for (const text of ["Use ../images/flyer-v3.png.", "Use release-v3.png.bak.", "Use the first version's colors."]) {
    assert.equal(parseReview(text).choice,undefined,text);
  }
});

test("a reference image can supply a color without taking the place of the chosen picture", () => {
  for (const text of ["这是参考图，仅供参考。定稿上的背景改成这张的颜色。",
    "Reference only. Change the lettering on the approved image to this shade of blue."]) {
    const value = parseReview(text);
    assert.equal(value.choice,undefined);
    assert.deepEqual(value.focus,{relative:"selected"});
    assert.equal(value.updates.length,1);
    assert.equal(value.updates[0].op,"add");
    assert.ok(text.includes(value.updates[0].text!));
  }
});

test("upload introductions and subsequent decisions identify the same named work", () => {
  const cases = [
    ["审核页", "这是审核页的三版设计稿，按上传顺序排列。先看一下，暂时不用改。", "审核页就定第二版。"],
    ["支付页", "这几张都是支付页的备选稿，先看看。", "支付页选第二张。"],
    ["首页横幅", "下面是首页横幅的三个方案，帮我对比一下。", "首页横幅用第二张。"],
    ["review page", "Here are three drafts of the review page in order. Take a look, but hold off on edits for now.", "Let's go with the second version of the review page."],
    ["checkout page", "These are our checkout page mockups. Please take a look.", "Use image two for the checkout page."],
    ["settings screen", "I've attached two settings screen designs. Please compare them.", "Choose version 2 for the settings screen."],
  ];
  for (const [name, intro, choice] of cases) {
    const initial = parseReview(intro);
    assert.deepEqual(initial,{kind:"review",query:"inspect",subject:name,updates:[]},intro);
    const next = parseReview(choice);
    assert.equal(next.subject, initial.subject, choice);
    assert.deepEqual(next.choice, {nth:2}, choice);
  }
  assert.notEqual(parseReview("这是订单详情页的设计，看看。").subject,parseReview("这是商品详情页的设计，看看。").subject);
});

test("independent edits split, a shared predicate names only its own subjects", () => {
  const changes = "Darken the sky, move the tower, add a flag and remove the outline.";
  assert.deepEqual(updates(changes).map(x=>x.text),["Darken the sky","move the tower","add a flag","remove the outline"]);
  assert.deepEqual(updates("画面提亮、去掉水印、补上日期。").map(x=>x.text),["画面提亮","去掉水印","补上日期"]);
  for (const text of ["车窗、车顶、车灯这三处都好了","The sky, tower and flag are done","按钮和标题都好了"]) {
    assert.deepEqual(updates(text),[{op:"done",text}]);
  }
  assert.equal(updates("第一条还没有验收通过")[0]?.op,"verify");
  assert.equal(updates("第一条不能算好了")[0]?.op,"reopen");
});

test("ambiguous retractions, unrelated actions, and reports from others are not approvals", () => {
  for (const text of ["不要定稿，选第一版练练手。", "另一个同事建议，选第二张。", "The customer suggested, choose the second one.",
    "Make a sandwich.", "Move the meeting.", "The build is done.", "Add a calendar entry.", "第1条命令已完成", "帮我改成 Python。"]) {
    assert.deepEqual(parseReview(text),{kind:"none",updates:[]},text);
  }
  assert.equal(parseReview("别帮我记，第二张定了。").kind,"private");
  assert.equal(parseReview("Hold off. I'm taking back my pick.").choice,"clear");
  assert.deepEqual(updates("颜色别动，别加边框。"),[]);
});

test("a short number must directly answer a question about which picture to use", () => {
  const question = "Which image should we go with?";
  for (const [answer,previous] of [["Number three.",question],["The third one.", "Which draft do you want to use?"],
    ["三", "你想选哪张？"],["第3张。","我们要用第几张图？"]]) {
    assert.deepEqual(parseReview(answer,"user",previous),{kind:"review",updates:[],choice:{nth:3}});
    assert.equal(parseReview(answer).choice,undefined);
    assert.equal(parseReview(answer,"assistant",previous).choice,undefined);
  }
  for (const previous of ["How many images do you want?", "Which flight should we go with?", "Which one?",
    "The third image is best.", "He asked, which image should we go with?", "你想选哪张？需要几张？", "第几条意见？"]) {
    assert.equal(parseReview("Number three.","user",previous).choice,undefined,previous);
  }
  for (const answer of ["Number three?", "Maybe the third one.", "3 or 4", "I didn't say number three."]) {
    assert.equal(parseReview(answer,"user",question).choice,undefined,answer);
  }
});

test("explicit replacements can accompany an acknowledgement about the previous picture", () => {
  for (const text of ["文字我已经改好了。今后都用这张。", "I've removed the outline. Use this updated image instead."]) {
    const intent = parseReview(text);
    assert.deepEqual(intent.choice,{relative:"this"});
    assert.deepEqual(intent.updates.map(u=>u.op),["done"]);
  }
  assert.equal(parseReview("开屏就用第三张。").subject,"开屏");
  assert.equal(parseReview("开屏最后是哪一版来着？").query,"status");
  assert.deepEqual(updates("再把票价加上。"),[{op:"add",text:"再把票价加上"}]);
  assert.deepEqual(updates("Choose version 2. Fix the spelling of Sofia.")[0]?.text,"Fix the spelling of Sofia");
});

test("withdrawals differ from reminders and reports about the rendered result", () => {
  assert.deepEqual(updates("标题不改了，按钮那条留着。"),[{op:"drop",text:"标题不改了"}]);
  assert.deepEqual(updates("On second thought, keep the logo. Still make the title bigger.").map(x=>x.op),["drop","add"]);
  assert.deepEqual(updates("Keep the logo."),[]);
  assert.deepEqual(updates("The outline is gone. The logo still looks the same.").map(x=>x.op),["done","reopen"]);
  assert.deepEqual(updates("作者名还在原地，阴影还在。").map(x=>x.op),["reopen","reopen"]);
  assert.equal(parseReview("Use the first image. Enlarge the logo.").subject,undefined);
});

test("a plain upload introduction carries the artwork name across time references", () => {
  for (const [intro,question,subject] of [
    ["这是读书会海报的两版初稿。","接着昨天定的读书会海报，最后是哪一版？","读书会海报"],
    ["摄影展封面这几张你觉得怎么样？","上回选的摄影展封面是第几张？","摄影展封面"],
    ["这是订单页面的设计稿。","之前的订单页最后用的哪一版？","订单页"],
    ["Here are the options for the winter banner.","Can you pull up the winter banner I chose last week?", "winter banner"],
    ["These are the designs for our homepage.","Back to the homepage we reviewed yesterday. Which version did we settle on?", "homepage"],
  ]) {
    const initial = parseReview(intro);
    assert.equal(initial.subject,subject,intro);
    assert.equal(initial.choice,undefined,intro);
    const recalled = parseReview(question);
    assert.equal(recalled.subject,subject,question);
    assert.ok(recalled.query,question);
    assert.equal(recalled.choice,undefined,question);
  }
  assert.deepEqual(parseReview("订单页面选第一张").choice,{nth:1});
  assert.equal(parseReview("把头像放大一点，按钮缩小一点。").subject,undefined);
  assert.equal(parseReview("头像选第一张。").subject,"头像");
});

test("correcting a selection or choosing a new upload is different from sending a reference", () => {
  for (const text of ["我说的是第三张。","Actually, I meant the third picture."]) {
    assert.deepEqual(parseReview(text).choice,{nth:3},text);
  }
  for (const text of ["从现在起就用这个新版。","Let's use this draft going forward."]) {
    assert.deepEqual(parseReview(text).choice,{relative:"this"},text);
  }
  const reference = parseReview("配色很好看，单独发给你参考。");
  assert.equal(reference.choice,undefined);
  assert.equal(reference.remarks,undefined);
  assert.equal(parseReview("I meant the third image's colors.").choice,undefined);
});

test("privacy instructions take priority over file labels, quoted copy and length", () => {
  for (const text of ["Use spring-v3.png. Please forget all these images.",
    "Change the label to “Summer”. Don’t keep any of this for future chats.",
    "请把标题换成“下午开放”。这些图片和修改意见都忘掉。","临时用 cover-3.png，不要留存。",
    "x".repeat(2050)+"。之前的图片都忘掉。"]) {
    assert.deepEqual(parseReview(text),{kind:"private",updates:[]},text);
    assert.equal(reply(text).kind,"none");
  }
  assert.equal(parseReview("I could never remember which was which.").kind,"none");
  assert.equal(parseReview("I don't remember which image we picked.").query,"status");
  assert.equal(parseReview("Forget the QR code.").updates[0]?.op,"drop");
  assert.deepEqual(parseReview("Use image two. Add a QR code.").choice,{nth:2});
  assert.equal(parseReview("Here is the code. Use image two.").kind,"none");
});

test("caption punctuation stays inside one literal edit and a quoted choice cannot become a decision", () => {
  for (const edit of ["右下角加一句“周六、周日均可用”", 'Add the caption "Sunrise, sunset!"']) {
    assert.deepEqual(updates(edit),[{op:"add",text:edit}]);
    assert.deepEqual(reply(edit).updates,[]);
  }
  for (const text of ["同事说，底下加一句“就用第二版”。","标题改成“选第一张”。", "不要加一句“欢迎光临”。",
    'Add the text "Use image 2".', 'Do not add the caption "New".','They wrote "Use the first one."']) {
    const value = parseReview(text);
    assert.equal(value.choice,undefined,text);
    assert.deepEqual(value.updates,[],text);
  }
  const count = updates("同事说五条已经改完三条，没说是哪三条。");
  assert.equal(count[0]?.scope,"ambiguous");
  assert.equal(count[0]?.items,undefined);
  assert.deepEqual(updates("同事说五条已经改完三条，第一条通过。"),[]);
});
