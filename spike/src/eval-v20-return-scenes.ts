// Held-out scripts. Only the opening task supplies tools, screenshots and notes.
// The later prompts, pauses and expected answers are fixed independently of any replay.
import type { IdleScene } from "./eval-v20-idle-scenes.ts";
import { command, layout, script, shot, trace } from "./eval-v20-switch-scenes.ts";

type Story = Pick<IdleScene, "name" | "prompt" | "answer" | "followups"> &
  Pick<Parameters<typeof script>[0], "actions" | "drops" | "pinned">;
const minutes = (n: number) => n * 60_000;

function story({ followups, ...opening }: Story): IdleScene {
  const first = script({ ...opening, kind: "switch", holdout: true, followups: [] });
  return { ...first, kind: "switch", holdout: true, followups };
}

export const returnScenes: IdleScene[] = [
  story({
    name: "bookmobile-crates",
    prompt: "明天流动图书车要跑两条线。看下两边的配书单和装箱记录，告诉我出车前还差哪些书，先别改数量。",
    actions: [
      shot("书车·东线配书", 376, "blue", "按停靠点分组的书目"),
      command("node crates.js --route east --check", trace(236, n =>
        `route=east title=E${n} crate=${Math.ceil(n / 20)} requested=8 packed=${n === 74 ? 6 : 8} unit=copy`)),
      shot("书车·西线配书", 376, "orange", "西线站点及配书条目"),
      command("node crates.js --route west --check", trace(201, n =>
        `route=west title=W${n} crate=${Math.ceil(n / 20)} requested=5 packed=5 unit=copy`)),
      shot("书车·装车预览", 248, "green", "手持机上的周转箱列表"),
      command("node crates.js --print-loading-list", trace(437, n => {
        const title = n <= 236 ? "E" + n : "W" + (n - 236);
        return `loading_line=${n} title=${title} packing_slip=${title}.pdf checked_out=${n === 74 ? 6 : n <= 236 ? 8 : 5} destination=mobile_library`;
      })),
    ],
    drops: ["s2"],
    answer: "东线第 4 箱的 E74 还差 2 本，已装 6 本，计划 8 本。西线已装齐。",
    followups: [
      { pauseMs: 47_000, prompt: "给库房留个便签，写清楚去哪个箱子找。", answer: "请给东线第 4 箱补 2 本 E74，补完再点一次。" },
      { pauseMs: minutes(6), reconnect: true, prompt: "我在车上了。再看下装车预览那张，右上角亮的是什么颜色？", recall: 3, answer: "绿灯。" },
      { pauseMs: minutes(14), prompt: "东线配书那一页呢？我想确认顶栏的点。", recall: 1, answer: "东线配书页是蓝色。" },
      { pauseMs: minutes(3), prompt: "把还没确认的那件事写进交接本，别说已经补好了。", answer: "待核实东线第 4 箱是否已补齐 E74 两本。" },
    ],
  }),
  story({
    name: "kiln-catalogue",
    prompt: "Check the pottery catalogue on the small ordering screen. Which collection has a label running off the edge? Give me the row so I can find it.",
    actions: [
      shot("Kiln · Cups", 256, "red", "cup listings"), layout(".piece-name", 184),
      shot("Kiln · Bowls", 256, "green", "bowl listings"), layout(".piece-name", 251, 19),
      shot("Kiln · Plates", 256, "green", "plate listings"), layout(".piece-name", 207),
      shot("Kiln · Serving sets", 256, "blue", "serving pieces"), layout(".piece-name", 156),
    ],
    answer: "Row 126 in Bowls extends 19 px past the right edge at 256 px. The other three collections fit.",
    followups: [
      { pauseMs: minutes(4), change: "tools", prompt: "I’m switching over to our issue tracker. Give me a title.",
        answer: "Bowl label clipped on the 256 px ordering screen" },
      { pauseMs: minutes(17), prompt: "Add steps to reproduce and what we expect to see.",
        answer: "Set the preview to 256 px wide. Open Bowls and scroll to row 126. The whole label should fit without horizontal scrolling." },
      { pauseMs: minutes(8), change: "instructions", prompt: "Now draft a one-line update for the potter. Do not send screenshots.",
        answer: "One bowl label needs more room on the small screen. The other collections fit." },
    ],
  }),
  story({
    name: "wildlife-card-clocks",
    prompt: "I need to line up the trail camera clips before cutting a time lapse. Check the four card previews and clock reports. Which camera drifts? I’m keeping Fern Bank pinned.",
    actions: ["Fern Bank", "Ridge", "Spring", "Footbridge"].flatMap((site, i) => [
      shot("Field · " + site, 416, (["orange", "blue", "red", "green"] as const)[i], "clip contact sheet"),
      command(`python compare_clocks.py --card ${i + 1}`, trace(241, n =>
        `card=${i + 1} clip=${n} reference_ms=${n * 30000} device_ms=${n * 30000 + (i === 1 ? (n - 1) * 5 : 0)}`)),
    ]),
    pinned: [1], drops: ["t2", "s4"],
    answer: "Ridge gains 5 ms per clip interval. By clip 241 it’s 1.2 seconds ahead. The other three match the reference.",
    followups: [
      { pauseMs: minutes(3), prompt: "Look at the Ridge preview again. What color is the little circle in the top right?", recall: 2, answer: "Blue." },
      { pauseMs: minutes(11), change: "tools", prompt: "I’ve opened the editing workspace. What color is the light on the pinned Fern Bank shot?", recall: 1, answer: "Orange." },
      { pauseMs: 86_000, prompt: "And the one on Footbridge?", recall: 4, answer: "The Footbridge light is green." },
      { pauseMs: minutes(25), reconnect: true, prompt: "I’m back at the desk. Check the top-right light on Spring as well.", recall: 3, answer: "Red." },
      { pauseMs: minutes(4), prompt: "What should I ask the editor to check after syncing?",
        answer: "Compare the start and end of Ridge against a reference camera. Check clip 241 for the original 1.2-second lead." },
    ],
  }),
  story({
    name: "rehearsal-room-handover",
    prompt: "排练室最近总有人撞时间。帮我核对周六的预约和门口屏幕预览，先找出同一个房间里重叠的两场。",
    actions: [
      shot("剧场·周六总表", 440, "green", "按开始时间排序"),
      shot("剧场·一号厅", 268, "red", "门口屏幕上的场次"), layout(".booking", 12),
      shot("剧场·二号厅", 268, "blue", "门口屏幕上的场次"), layout(".booking", 12),
      command("node slots.js --saturday --minutes-from-midnight", trace(216, n => {
        const slot = (n - 1) % 12, start = 540 + slot * 45;
        return `room=${Math.ceil(n / 12)} booking=R${n} start=${start} end=${start + (n === 17 ? 60 : 45)}`;
      })),
      shot("剧场·冲突清单", 368, "orange", "按场次列出的时间交叉"),
      command("node slots.js --saturday --compare-neighbours", trace(198, n => {
        const room = Math.ceil(n / 11), booking = n + room - 1;
        return `day=saturday room=${room} prior=R${booking} following=R${booking + 1} gap_minutes=${booking === 17 ? -15 : 0} calendar=public_rehearsals timezone=local`;
      })),
      command("node slots.js --saturday --check-displays", trace(216, n =>
        `booking=R${n} room=${Math.ceil(n / 12)} target=door_display start_matches_calendar=true end_matches_calendar=true sync=complete`)),
    ],
    drops: ["t3"],
    answer: "二号厅的 R17 到 13:00 才结束，R18 在 12:45 开始，重叠 15 分钟。",
    followups: [
      { pauseMs: minutes(2), prompt: "写一句话问后面那组能不能晚点开场，别替他们做决定。",
        answer: "周六二号厅前一场要到 13:00 结束，R18 组方便把开场推迟 15 分钟吗？" },
      { pauseMs: minutes(13), change: "model", prompt: "先不发。回看二号厅门口屏幕，右上方圆点是什么颜色？", recall: 3, answer: "蓝色。" },
      { pauseMs: minutes(5), prompt: "冲突清单上的那个点也看一下。", recall: 4, answer: "冲突清单上是橙色。" },
      { pauseMs: minutes(22), prompt: "如果后面整场顺延 15 分钟，还会碰上谁？", answer: "会碰到 R19。R18 顺延后到 13:45，R19 在 13:30 开始。" },
      { pauseMs: 33_000, change: "after", prompt: "把这点加进给协调员的备注。", answer: "二号厅 R17 与 R18 重叠 15 分钟。若 R18 整场顺延，还会与 R19 重叠 15 分钟，请一起协调。" },
      { pauseMs: minutes(7), prompt: "我只要一行标题，不要再发截图。", answer: "周六二号厅 R17 至 R19 时间协调" },
    ],
  }),
  story({
    name: "seed-library-labels",
    prompt: "We’re printing seed packets for the swap. Compare the harvest year on each label proof with the inventory export. Keep the herb proof handy.",
    actions: [
      shot("Packets · Herbs", 352, "green", "herb packet label proofs"),
      layout(".lot-year", 171),
      shot("Packets · Beans", 352, "red", "bean packet label proofs"),
      layout(".lot-year", 171),
      shot("Packets · Flowers", 352, "blue", "flower packet label proofs"),
      command("python proof_years.py --export lots.csv", trace(513, n =>
        `lot=L${n} section=${n <= 171 ? "herbs" : n <= 342 ? "beans" : "flowers"} harvest_year=2025 proof_year=${n === 408 ? 2024 : 2025}`)),
    ],
    pinned: [1],
    answer: "Flower lot L408 says 2024 on the proof. The inventory says 2025. The other 512 labels match.",
    followups: [
      { pauseMs: minutes(27), reconnect: true, prompt: "I’ve got the printer back. Which packet should I hold aside?", answer: "Set aside flower lot L408 until the year is corrected." },
      { pauseMs: minutes(4), prompt: "Please draft a replacement label with just the lot and year.", answer: "L408 · Harvested 2025" },
      { pauseMs: 52_000, prompt: "What’s a good file name for that correction?", answer: "L408-harvest-2025.pdf" },
      { pauseMs: minutes(16), reconnect: true, prompt: "One last check on the Flowers proof. What color is the dot above the list on the right?", recall: 3, answer: "Blue." },
    ],
  }),
  story({
    name: "bike-share-docks",
    prompt: "看一下共享单车站点的几版地图预览。对照同一时刻的车桩清单，看看哪里把维修中的车桩也算成空位了。",
    actions: [
      shot("车桩·全市概览", 472, "orange", "站点列表"),
      ...["河堤", "南门", "书院", "码头"].flatMap((area, i) => [
        shot("车桩·" + area, 260, (["blue", "orange", "green", "red"] as const)[i], "分站点空位列表"),
        command(`node dock-count.js --zone ${i + 1} --snapshot 0830`, trace(143, n =>
          `zone=${area} station=${n} total=28 occupied=17 repair=2 displayed_free=${i === 2 && n === 52 ? 11 : 9}`)),
      ]),
      shot("车桩·站点详情", 260, "blue", "书院 52 号站明细"),
      command("node dock-count.js --zone 3 --compare-map --snapshot 0830", trace(143, n =>
        `snapshot=0830 station=${n} map_free=${n === 52 ? 11 : 9} detail_free=9 detail_source=dock_inventory`)),
    ],
    drops: ["s3", "t3"],
    answer: "书院 52 号站有 28 个桩，17 个已占、2 个维修，可用空位应为 9 个，地图显示 11 个。",
    followups: [
      { pauseMs: 29_000, prompt: "先给值班同事一句话，让他现场数一下。", answer: "麻烦核对书院 52 号站，早上 8:30 地图显示的空位比清单多 2 个。" },
      { pauseMs: minutes(5), change: "metadata", prompt: "回头看书院那张列表，右上角的小圆点是什么颜色？", recall: 4, answer: "绿色。" },
      { pauseMs: minutes(12), prompt: "再看站点详情页右上角，我怕认错页面。", recall: 6, answer: "详情页是蓝色。" },
      { pauseMs: minutes(3), prompt: "给我写个空位计算公式。", answer: "可用空位 = 总桩数 − 已占用桩数 − 维修中桩数。" },
      { pauseMs: minutes(18), change: "instructions", prompt: "顺便查一下码头分区那张图的顶栏，最右边的点呢？", recall: 5, answer: "是红色。" },
      { pauseMs: minutes(2), prompt: "这能说明码头的空位也算错了吗？", answer: "不能。码头各站显示的 9 个空位都与清单相符。" },
      { pauseMs: minutes(9), prompt: "留个简短的复测标准，别猜灯的含义。", answer: "对同一时刻的清单复算，书院 52 号站应显示 9 个可用空位，其余站点仍与清单一致。" },
    ],
  }),
  story({
    name: "bindery-folds",
    prompt: "Check the fold guides in our sample booklet against the print specs. I need to know which sheets are outside the 2 mm tolerance before I write to the bindery.",
    actions: [
      shot("Bindery · Covers", 448, "orange", "covers in sheet order"),
      command("python fold.py --part cover", trace(128, n =>
        `part=cover sheet=${n} target_mm=148 measured_mm=${147 + n % 3} tolerance_mm=2`)),
      shot("Bindery · Inserts", 448, "green", "insert proofs"),
      command("python fold.py --part insert", trace(336, n =>
        `part=insert sheet=${n} target_mm=148 measured_mm=${n === 93 ? 151 : n === 282 ? 144 : 146 + n % 5} tolerance_mm=2`)),
      shot("Bindery · Fold report", 384, "red", "measured positions by sheet"),
      layout(".measurement", 464),
    ],
    drops: ["t1", "t2"],
    answer: "Insert 93 is 3 mm over the target and insert 282 is 4 mm under. The covers are within tolerance.",
    followups: [
      { pauseMs: minutes(8), prompt: "Turn that into a short email asking for revised proofs.", answer: "Could you send revised proofs for inserts 93 and 282? Their folds measured 151 mm and 144 mm against the 148 mm target." },
      { pauseMs: minutes(24), change: "metadata", prompt: "The supplier asked for an acceptable range. Can I say 146–150 mm inclusive?", answer: "Yes. Both endpoints are exactly 2 mm from the target." },
      { pauseMs: minutes(2), prompt: "Add that to the draft and keep the sheet numbers.", answer: "Please send revised proofs for inserts 93 and 282 with the fold between 146 and 150 mm inclusive." },
      { pauseMs: minutes(5), prompt: "Give me a subject line too.", answer: "Revised fold proofs for inserts 93 and 282" },
      { pauseMs: minutes(12), change: "model", prompt: "Shorten the email to one sentence in French.", answer: "Pourriez-vous renvoyer les épreuves des encarts 93 et 282 avec un pli entre 146 et 150 mm inclus ?" },
    ],
  }),
  story({
    name: "courtyard-film-vote",
    prompt: "露天电影投票刚结束，麻烦比对四个院子的计票预览和签到表，找找有没有票数超过签到人数的场次。",
    actions: [
      ...["槐树院", "石桥院", "水井院", "钟楼院"].flatMap((place, i) => [
        shot("放映队·" + place, 336, (["red", "blue", "orange", "green"] as const)[i], "场次和计票结果"),
        command(`node attendance.js --yard ${i + 1}`, trace(112, n =>
          `yard=${place} session=${n} signed_in=${30 + n % 7} ballots=${30 + n % 7 + (i === 0 && n === 63 ? 2 : -1)}`)),
      ]),
      command("node attendance.js --all --compare", trace(448, n =>
        `venue=${Math.ceil(n / 112)} session=${1 + (n - 1) % 112} votes_minus_attendees=${n === 63 ? 2 : -1} source=screening_attendance.csv`)),
    ],
    answer: "槐树院第 63 场有 30 人签到，收到了 32 张票。其余场次没有超出签到人数。",
    followups: [
      { pauseMs: minutes(19), prompt: "回看槐树院那张图，右上角的圆点是什么颜色？", recall: 1, answer: "红色。" },
      { pauseMs: minutes(3), prompt: "换到石桥院那张呢？", recall: 2, answer: "蓝色。" },
      { pauseMs: minutes(6), prompt: "拟一句问主办方的话，先别下结论。", answer: "槐树院第 63 场的票数比签到人数多 2 张，能帮忙核对签到和计票记录吗？" },
    ],
  }),
];
