// Synthetic transcripts only. No command is executed. Lookup keys and disconnect
// points are fixed up front and never sent as part of the original task.
import { png } from "./testkit.ts";

type Item = Record<string, any>;
export type LogScene = {
  name: string; holdout: boolean; prompt: string; kib: number;
  steps: { call: Item; result: Item }[];
  drops: string[];
  lookup?: { callId: string; line: number; expected: string };
};

const rows = (count: number, row: (n: number) => string) =>
  Array.from({ length: count }, (_, i) => row(i + 1)).join("\n");
const content = (text: string) => [{ type: "input_text", text }];

function transcript(scene: Omit<LogScene, "steps">) {
  const steps: LogScene["steps"] = [];
  function add(call_id: string, name: string, args: object, output: string | Item[]) {
    steps.push({
      call: { type: "function_call", name, call_id, arguments: JSON.stringify(args) },
      result: { type: "function_call_output", call_id, output },
    });
  }
  function shell(id: string, command: string, body: string, code = 0) {
    add(id, "shell_command", { command }, `Exit code: ${code}\nWall time: 0.4 seconds\nOutput:\n${body}\n`);
  }
  function exec(id: string, cmd: string, body: string, code = 0) {
    add(id, "exec_command", { cmd, max_output_tokens: 12000 },
      `Wall time: 1.2 seconds\nProcess exited with code ${code}\nOutput:\n${body}\n`);
  }
  function custom(call_id: string, cmd: string, body: string) {
    const input = `text((await tools.exec_command(${JSON.stringify({ cmd })})).output)`;
    steps.push({
      call: { type: "custom_tool_call", name: "exec", namespace: "functions", call_id, input },
      result: { type: "custom_tool_call_output", call_id, output: content(body) },
    });
  }
  // Small table view or print preview with variable thumbnail pixels. Only
  // transport uses these PNGs. Diagnostics come from the separate text traces.
  function shot(id: string, page: string, width: number, issue: boolean, print = false) {
    let seed = width * 117 + steps.length;
    const bytes = png(print ? 152 : 240, print ? 216 : 144, (x, y) => {
      if (y < 15) return [28, 48, 77];
      if (print && (x < 14 || x > 138)) return [194, 204, 218];
      if (x >= 18 && x < 38 && y % 22 > 5) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return [seed >>> 24, seed >>> 16 & 255, seed >>> 8 & 255];
      }
      if (issue && (print ? y > 199 : x > 200)) return [221, 112, 77];
      if (x > 44 && x % 55 < 42 && y % 22 < 3) return [93, 106, 128];
      return [250, 250, 250];
    });
    add(id, "screenshot", { page, width }, [{ type: "input_image", image_url: "data:image/png;base64," + bytes.toString("base64") }]);
  }
  return { scene: { ...scene, steps }, add, shell, exec, custom, shot };
}

function build() {
  const t = transcript({
    name: "codec-build", holdout: false, kib: 144,
    prompt: "定位离线构建中解码器为什么只在 Release 下报错。比较两个配置的编译命令，给出最小复现和缺失的定义。",
    drops: ["release", "debug-io", "release-parser", "diff"],
    lookup: { callId: "release-codec", line: 60,
      expected: "clang++ -Iinclude -O3 -DNDEBUG -std=c++20 -MD -MF codec/frame57.d -o codec/frame57.o -c src/codec/frame57.cc" },
  });
  t.shell("presets", "cmake --list-presets=build", 'Available build presets:\n  "release"\n  "debug"');
  t.exec("release", "cmake --build --preset release --target codec",
    "[1/2] Building CXX object codec/frame57.o\nFAILED: codec/frame57.o\nsrc/codec/frame57.cc:41:9: error: use of undeclared identifier 'FRAME_LIMIT'\nninja: build stopped: subcommand failed.", 1);
  t.shell("limit", "rg -n FRAME_LIMIT src/codec CMakeLists.txt",
    "src/codec/frame57.cc:41:    if (FRAME_LIMIT < length) return false;\nCMakeLists.txt:72:target_compile_definitions(codec PRIVATE $<$<CONFIG:Debug>:FRAME_LIMIT=4096>)");
  for (const target of ["codec", "io", "parser", "index", "filters", "mux", "runtime", "archive", "export"]) {
    for (const mode of ["release", "debug"]) {
      const flags = mode === "debug" ? "-g -DFRAME_LIMIT=4096" : "-O3 -DNDEBUG" + (target === "codec" ? "" : " -DFRAME_LIMIT=4096");
      t.exec(`${mode}-${target}`, `ninja -C out/${mode} -t commands ${target}`, rows(112, n => {
        const unit = `${target}/frame${n}`;
        return `clang++ -Iinclude ${flags} -std=c++20 -MD -MF ${unit}.d -o ${unit}.o -c src/${unit}.cc`;
      }));
    }
  }
  t.exec("repro", "clang++ -Iinclude -O3 -DNDEBUG -std=c++20 -fsyntax-only src/codec/frame57.cc",
    "src/codec/frame57.cc:41:9: error: use of undeclared identifier 'FRAME_LIMIT'\n1 error generated.", 1);
  t.exec("diff", "clang++ -Iinclude -O3 -DNDEBUG -DFRAME_LIMIT=4096 -std=c++20 -fsyntax-only src/codec/frame57.cc", "");
  return t.scene;
}

function refunds() {
  const t = transcript({
    name: "refund-rounding", holdout: false, kib: 176,
    prompt: "Reproduce the one-unit discrepancy in prorated refunds. Check all currencies and split counts. Find the first failing input and the exact amounts.",
    drops: ["KWD-8"],
    lookup: { callId: "JPY-3", line: 92,
      expected: "E   AssertionError: order=JP-6090 expected=[334,333,333] actual=[333,333,333] delta=-1 JPY" },
  });
  t.custom("matrix", "python -m refund.tests --list-matrix", "currencies: JPY USD KWD\nsplits: 2..8\norders: 180 per cell");
  for (const currency of ["JPY", "USD", "KWD"]) {
    for (let splits = 2; splits <= 8; splits++) {
      const fail = currency === "JPY" && splits === 3;
      const body = rows(180, n => {
        const key = `tests/test_refund.py::test_split_preserves_total[${currency}-parts=${splits}-order=${6000 + n}]`;
        if (fail && n === 90) return key + " FAILED\nE   AssertionError: order=JP-6090 expected=[334,333,333] actual=[333,333,333] delta=-1 JPY";
        return key + ` PASSED [${Math.floor(n / 1.8)}%]`;
      });
      t.add(`${currency}-${splits}`, "run_tests", { suite: "refund", currency, splits, verbose: true },
        content("collected 180 items\n" + body + (fail ? "\n1 failed, 179 passed" : "\n180 passed")));
    }
  }
  t.shell("trace", "python -m refund.trace JP-6090 --parts 3",
    "minor_units=0 gross=1000 quotient=333 remainder=1\nzero-decimal fast path returned before distribute_remainder()");
  return t.scene;
}

function dispatch() {
  const t = transcript({
    name: "dispatch-overlay", holdout: false, kib: 176,
    prompt: "出库表格滚动后，最右侧的操作按钮偶尔点不到。比较中文和英文界面，缩窄窗口，找出遮挡按钮的元素和具体宽度。",
    drops: ["view-en-960", "box-zh-880", "view-en-800", "box-zh-720", "hits"],
    lookup: { callId: "box-zh-880", line: 73,
      expected: "tr[data-row=73] button.ship rect=(772,232,96,32) label=确认出库 center=(820,248) hit=.carrier-summary asideLeft=812 overlap=56px" },
  });
  t.shell("serve", "node fixtures/dispatch.mjs --seed 42", "Loaded 144 parcels. Route /dispatch ready.");
  for (const width of [1120, 960, 880, 800, 720, 640]) {
    for (const lang of ["en", "zh"]) {
      const id = `${lang}-${width}`, page = `/dispatch?lang=${lang}&scrollTop=2648`;
      const size = lang === "zh" ? 96 : 64;
      const asideLeft = 2 * width - 12 - (lang === "zh" ? 936 : 824);
      const overlap = Math.max(0, Math.min(size, width - 12 - asideLeft));
      const covered = overlap >= size / 2;
      t.shot("view-" + id, page, width, covered);
      t.add("box-" + id, "inspect_layout", { page, width, selector: "button.ship", hitTest: true }, content(rows(144, n => {
        const y = (n - 1) * 40 - 2648;
        const hit = y < 0 || y > 688 ? "offscreen" : covered ? ".carrier-summary" : "button.ship";
        return `tr[data-row=${n}] button.ship rect=(${width - size - 12},${y},${size},32) label=${lang === "zh" ? "确认出库" : "Ship"} center=(${width - size / 2 - 12},${y + 16}) hit=${hit} asideLeft=${asideLeft} overlap=${overlap}px`;
      })));
    }
  }
  t.custom("hits", "node tools/hit-test.mjs --row 73 --width 880 --lang zh", "elementsFromPoint(820, 248)\n.carrier-summary\nbutton.ship\ntd.actions");
  return t.scene;
}

function importAudit() {
  const t = transcript({
    name: "meter-import", holdout: true, kib: 248,
    prompt: "Audit the March meter imports against the source CSV. Trace missing readings back to the exact file and row. Dry run only.",
    drops: ["day08", "day17", "day19", "day30", "reconcile"],
    lookup: { callId: "day06", line: 111,
      expected: 'WARN 2026-03-06.csv:109 meter=M084 time=08:55 raw="12,41" reason=invalid_decimal action=skip' },
  });
  t.shell("schema", "python meter.py schema", "delimiter=; decimal=. interval=5m meter=M084 unit=kWh");
  for (let d = 1; d <= 31; d++) {
    const day = String(d).padStart(2, "0"), file = `2026-03-${day}.csv`;
    const trace = rows(288, n => {
      const minutes = 5 * (n - 1);
      const time = [Math.floor(minutes / 60), minutes % 60].map(x => String(x).padStart(2, "0")).join(":");
      const key = `${file}:${n + 1} meter=M084 time=${time}`;
      if (d === 6 && n === 108) return `WARN ${key} raw="12,41" reason=invalid_decimal action=skip`;
      const raw = (8 + (37 * n + d * 91) % 830 / 100).toFixed(2);
      return `INFO ${key} raw="${raw}" normalized_wh=${Math.round(Number(raw) * 1000)} action=accept`;
    });
    t.exec("day" + day, `python meter.py import ${file} --dry-run --trace`, trace + `\naccepted=${d === 6 ? 287 : 288}`);
  }
  t.shell("reconcile", "python meter.py reconcile --month 2026-03 --dry-run", "CSV=8928 accepted=8927 rejected=1 duplicates=0");
  return t.scene;
}

function printAudit() {
  const t = transcript({
    name: "atlas-print", holdout: true, kib: 168,
    prompt: "打印图册时部分图注被裁掉。逐页对比预览与打印边界，查出受影响的图号和裁切量。",
    drops: ["print2", "screen5", "preview6", "print8"],
    lookup: { callId: "print2", line: 64,
      expected: "figure#plate-192 figcaption line=3 font=Serif size=10pt bottom=804pt printableEnd=792pt clipped=12pt" },
  });
  t.custom("pages", "node tools/atlas.mjs --list", "8 sheets, 128 figures per sheet, printable height 792pt");
  for (let sheet = 1; sheet <= 8; sheet++) {
    const page = `/atlas/sheets/${sheet}`;
    for (const media of ["screen", "print"]) {
      const print = media === "print";
      const issue = print && (sheet === 2 || sheet === 7);
      if (print) t.shot("preview" + sheet, page, 816, issue, true);
      t.add(media + sheet, "inspect_layout", { page, media, selector: "figcaption" }, rows(128, n => {
        const plate = 128 * (sheet - 1) + n;
        const long = issue && n === 64;
        const bottom = 48 + ((n - 1) % 16) * 48 + (long ? 36 : 0);
        return `figure#plate-${plate} figcaption line=${long ? 3 : 1} font=Serif size=10pt bottom=${bottom}pt printableEnd=792pt clipped=${Math.max(0, bottom - 792)}pt`;
      }));
    }
  }
  return t.scene;
}

function controls() {
  const cli = transcript({
    name: "cli-help", prompt: "确认导出子命令能否指定编码，并核对默认值。", holdout: false, kib: 100, drops: [],
  });
  cli.shell("version", "catalog --version", "catalog 1.6.3");
  cli.shell("help", "catalog export --help", "Usage: catalog export [--encoding utf8|utf16le] FILE\n  --encoding   output encoding (default: utf8)");
  cli.shell("sample", "catalog export --dry-run sample.csv", "240 rows, encoding=utf8, no files written");
  const gui = transcript({
    name: "sidebar", prompt: "Check that collapsing the sidebar keeps the search box visible.", holdout: false, kib: 112, drops: ["after"],
  });
  gui.shot("before", "/inbox?sidebar=open", 960, false);
  gui.add("open", "inspect_layout", { page: "/inbox?sidebar=open", selector: "#search" }, "visible=true left=240 width=320");
  gui.shot("after", "/inbox?sidebar=closed", 960, false);
  gui.add("closed", "inspect_layout", { page: "/inbox?sidebar=closed", selector: "#search" }, "visible=true left=52 width=320");
  return [cli.scene, gui.scene];
}

export const logScenes: LogScene[] = [build(), refunds(), dispatch(), ...controls(), importAudit(), printAudit()];
