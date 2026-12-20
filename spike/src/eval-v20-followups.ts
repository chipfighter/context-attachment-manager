import { session } from "./eval-v20-field.ts";
import type { Workload } from "./eval-v20-workloads.ts";

type Script = (s: ReturnType<typeof session>) => void;

// Each script describes a separate task. A target names a detail the user
// still needs to see, even if the assistant has answered an earlier question.
const scripts: Record<string, Script[]> = {
  direct: [
    ({ ask, capture }) => {
      ask("打开手机上的乘车码页面，告诉我码能不能正常加载。", 39);
      const pass = capture("进入乘车码页面", true, 27);
      ask("底下默认扣的是哪张卡？", 22, pass);
    },
    ({ ask, capture }) => {
      ask("Bring up the mixer and check whether the vocal track is muted.", 40);
      const mixer = capture("Open the mixer panel", false, 28);
      ask("Where's the pan knob pointing on that channel?", 32, mixer);
      ask("And which bus is it going to?", 19, mixer);
    },
    ({ ask, capture }) => {
      ask("帮我进到羽毛球订场那页，看看周五晚上还有没有空场。", 52);
      const grid = capture("切换到周五", true, 50);
      ask("灰色那几格是什么意思？右下角应该有说明。", 34, grid);
      ask("六号场最晚能订到几点？", 25, grid);
    },
    ({ ask, capture }) => {
      ask("Can you open the lesson player and see if the subtitles came on?", 41);
      const player = capture("Play the first lesson", false, 25);
      ask("Are they covering any of the equation on the bottom line?", 43, player);
    },
    ({ ask, capture }) => {
      ask("调出这个月用电量的柱状图，先报一下总数。", 45);
      const chart = capture("打开月用电报告", false, 24);
      ask("最高的那根对应几号？", 16, chart);
      ask("它上面有个小标记，能看出来是什么吗？", 47, chart);
    },
  ],
  tools: [
    ({ ask, capture, tool }) => {
      ask("Open the trail map, then check the GPX file for the total distance.", 49);
      const map = capture("Fit the route to the map");
      tool(182, 53);
      ask("Did the dashed line go over the bridge or stop short of it?", 38, map);
    },
    ({ ask, capture, tool }) => {
      ask("看下相册首页能不能打开，顺便从构建记录里查一下这版打包花了多久。", 51);
      const album = capture("打开手机相册首页", true);
      tool(1480, 58);
      tool(8620, 95);
      ask("第一排最右边那张缩略图有圆角吗？", 29, album);
      ask("它跟旁边那张之间有白缝吗？", 32, album);
    },
    ({ ask, capture, tool }) => {
      ask("Show me the invoice preview and save a PDF in the draft folder.", 54);
      const invoice = capture("Open preview at actual size");
      tool(47, 32);
      ask("Was the logo lined up with the address or a little farther left?", 40, invoice);
    },
    ({ ask, capture, tool }) => {
      ask("跑一下选课页面，等列表加载完再导出网络请求，查查哪个接口最慢。", 56);
      const list = capture("等待课程卡片出现");
      tool(392, 64);
      tool(12480, 126);
      tool(716, 164);
      ask("刚才屏幕里能完整看到几门课？露半截的不算。", 32, list);
    },
    ({ ask, capture, tool }) => {
      ask("Pull up the forecast on the phone emulator and tell me which build is installed.", 50);
      const forecast = capture("Launch the weather app", true);
      tool(2250, 47);
      ask("What time does the first little umbrella show up?", 25, forecast);
      ask("Does that row scroll? Can you see a bit of the next hour on the right?", 46, forecast);
    },
  ],
  work: [
    ({ ask, capture, tool }) => {
      ask("打开预约表单，看看手机号那栏在哪。", 38);
      const form = capture("进入预约表单", true, 41);
      ask("照着页面上写的格式，在示例数据里补一条带区号的号码。", 79, form);
      tool(1320, 174);
      tool(223, 52);
      ask("原来区号左边是国旗还是地球图标？", 36, form);
    },
    ({ ask, capture, tool }) => {
      ask("Open the seating plan and check that the balcony is enabled.", 41);
      const seats = capture("Load the venue editor", false, 35);
      ask("Run the seat allocation tests for that venue.", 60);
      tool(4310, 93);
      tool(10254, 225);
      ask("Going back to the plan, which side of the aisle does row G start on?", 45, seats);
    },
    ({ ask, capture, tool }) => {
      ask("帮我点开导出音频的窗口，看看支不支持无损格式。", 49);
      const dialog = capture("展开格式选项", false, 61);
      ask("按这个菜单的顺序把格式列到使用说明里。", 75, dialog);
      tool(2024, 229);
      tool(142, 46);
      ask("再把文档里的旧链接都换掉，跑一遍链接检查。", 66);
      tool(3270, 356);
      tool(84, 52);
      tool(5476, 112);
      ask("当时打勾的是哪一种？我想在说明里标一下默认值。", 43, dialog);
    },
    ({ ask, capture, tool }) => {
      ask("Check whether the cart drawer opens on a narrow screen.", 44);
      const cart = capture("Add one item and open the cart", true, 26);
      ask("Find the component that renders the subtotal and add a test for free items.", 61);
      tool(923, 74);
      tool(3618, 346);
      tool(115, 52);
      tool(1812, 106);
      ask("Run the rest of the cart tests too, including the mobile ones.", 58);
      tool(424, 54);
      tool(6740, 130);
      tool(856, 82);
      ask("Was the currency symbol on the same line as the amount when you opened it?", 32, cart);
      ask("And could you see the whole checkout button without scrolling?", 35, cart);
    },
    ({ ask, capture, tool }) => {
      ask("把昨天那段视频停在片尾，我想确认字幕有没有结束。", 53);
      const credits = capture("定位到片尾最后两秒", false, 36);
      ask("行，把工程另存一份叫周五版。", 45);
      tool(58, 30);
      ask("先别关，刚才角落里的台标还在吗？", 32, credits);
    },
  ],
  return: [
    ({ ask, capture }) => {
      ask("Open the room booking page and see if the studio is available on Saturday.", 57);
      const calendar = capture("Select Saturday", false, 46);
      ask("Draft a note inviting the band to rehearse that day.", 137);
      ask("Make it sound more like a group text. I'll sort out the time.", 63);
      ask("Hang on, what time zone did the calendar show?", 21, calendar);
    },
    ({ ask, capture, tool }) => {
      ask("看一下招募页的手机预览，报名按钮能看见吗？", 45);
      const page = capture("打开志愿者招募预览", true, 40);
      ask("想几个不那么正式的活动标题，主题是周末清理河滩。", 168);
      ask("用第二个，写一段社群通知，提醒大家带手套。", 226);
      ask("把通知存到活动文件夹，标题也用作文件名。", 56);
      tool(106, 35);
      ask("对了，那页顶部的照片里有小朋友吗？", 31, page);
    },
    ({ ask, capture }) => {
      ask("Bring up the podcast dashboard and tell me how many plays we got this week.", 49);
      const dashboard = capture("Switch to weekly stats", false, 31);
      ask("Write a quick thank-you for our listeners using that number.", 123);
      ask("Give me three subject lines for the newsletter too.", 84);
      ask("What was the exact date range under the chart?", 29, dashboard);
      ask("Were weekends shaded differently?", 26, dashboard);
    },
    ({ ask, capture }) => {
      ask("帮忙打开这本书的详情页，看电子版上架没。", 41);
      const book = capture("查看图书详情", true, 37);
      ask("给读书会写个提醒，周三晚聊第三章。", 107);
      ask("再简短一点，地点写老地方。", 52);
      ask("顺便给我两个开场问题，围绕不可靠叙述者。", 185);
      ask("我找书的时候怕认错，刚才封面那只鸟是朝哪边的？", 25, book);
    },
    ({ ask, capture, tool }) => {
      ask("Check whether the gallery landing page loads in French.", 48);
      const gallery = capture("Open the French edition", false, 38);
      ask("Draft an email asking the translator to review the artist bios.", 221);
      ask("Mention that the deadline is Tuesday and add a French version.", 375);
      ask("Save both versions in one Markdown file.", 79);
      tool(215, 42);
      ask("One last thing about the page. Was the language switcher a flag or a word?", 39, gallery);
    },
  ],
  control: [
    ({ ask, capture }) => {
      ask("看下这张优惠券现在能不能用，只说有效期。", 46);
      capture("打开优惠券详情", true, 43);
      ask("就用你刚说的日期写条到期提醒，别附截图。", 61);
      ask("缩到二十个字以内。", 28);
    },
    ({ ask, capture, tool }) => {
      ask("Open the photo editor and make sure the crop tool launches.", 49);
      capture("Select Crop", false, 33);
      ask("Let's skip the screenshot in the guide. Add a section heading called Cropping.", 71);
      tool(637, 126);
      tool(93, 36);
    },
    ({ ask, capture, tool }) => {
      ask("进一下仪表盘，确认折线图能加载。", 46);
      capture("打开数据概览", false, 38);
      ask("把截图留给设计师看。你先查一下图表库是哪个版本。", 52);
      tool(1743, 49);
      ask("把版本号填进交接表。", 60);
      tool(548, 173);
      tool(63, 30);
    },
    ({ ask, capture }) => {
      ask("Check that the museum's floor plan opens on mobile.", 44);
      capture("Open visitor map", true, 41);
      ask("For the image credits, how do I say 'Courtesy of the museum' in Spanish?", 34);
    },
    ({ ask, capture }) => {
      ask("打开计时器页面，读一下当前剩余时间。", 40);
      capture("查看倒计时", true, 22);
      ask("刚才你报的时间换成秒是多少？", 32);
      ask("下一次我想截屏记录成绩，安卓手机一般怎么截？", 95);
    },
  ],
  replace: [
    ({ ask, capture }) => {
      ask("Open the recipe on desktop, then narrow the window to phone width.", 52);
      const desktop = capture("Open the recipe at full width");
      capture("Resize to phone width", true, 48);
      ask("On the wide one, was the serving size above the ingredients or beside them?", 42, desktop);
    },
    ({ ask, capture, upload }) => {
      ask("把公交线路页打开，看看站点列表能不能展开。", 46);
      const route = capture("展开沿途站点", true, 37);
      upload("这是我手绘的换乘示意，帮我把站名按箭头顺序列出来。", 1, 136);
      ask("回到公交软件里，哪一站旁边有轮椅标志？", 35, route);
    },
    ({ ask, capture, tool }) => {
      ask("Walk through the three onboarding screens and tell me where it asks for a nickname.", 58);
      const welcome = capture("Launch onboarding", true);
      tool(76, 35);
      capture("Advance to profile setup", true);
      const finish = capture("Continue to the final step", true, 49);
      ask("Did the app logo move between the first and last screens?", 51, welcome, finish);
    },
    ({ ask, capture, upload }) => {
      ask("打开排班页面，先帮我找找筛选入口。", 42);
      const shifts = capture("进入本周排班", false, 61);
      upload("我拿到两份设计稿，哪一份的周末底色跟你刚打开的页面更接近？", 2, 86, shifts);
      ask("把你的结论整理成一句评审意见。", 67);
    },
    ({ ask, capture }) => {
      ask("Show me how the waveform looks before and after turning on noise reduction.", 55);
      capture("Display the unprocessed waveform");
      const filtered = capture("Enable noise reduction", false, 96);
      ask("Open the export dialog. Can it write a WAV file?", 40);
      capture("Open export settings", false, 34);
      ask("Right after the filter kicked in, did any of the peaks touch the top edge?", 46, filtered);
    },
  ],
};

export function followups(): Workload[] {
  return Object.entries(scripts).flatMap(([family, cases]) => cases.map((script, i) => {
    const s = session(48);
    script(s);
    const seed = i + 1;
    return { name: `followups-${family}-${seed}`, family, seed, steps: s.steps };
  }));
}
