// Entirely fabricated log contents. A task and its forks share the same
// requests through the last log. The scorer alone knows the fork.
import assert from "node:assert/strict";
import { boundedExit } from "./eval-v20-exit-risk.ts";
import { replayExit, type Scene } from "./eval-v20-text-exit.ts";

type Format = "tests" | "access" | "export" | "metrics";
type Case = [string, Format, number, string, string, number[]];
const development: Case[] = [
  ["archive", "tests", 960, "检查归档窗口，再核对归档测试结果。", "打开归档设置", [360, 45, 82, 39, 55]],
  ["tile", "access", 520, "Inspect the tile layer and report any failed requests.", "Show the tile layer", [4, 7, 295, 14]],
  ["index", "export", 960, "看下索引预览，再查导出清单是否完整。", "查看索引预览", [18, 21, 15, 24, 20, 22, 25, 26, 23]],
  ["mixer", "metrics", 520, "Check the mixer and look for dropped audio buffers.", "Open mixer", [13, 37]],
];
// Separate subjects and file sizes. No tuning or reclassification after replay.
const holdout: Case[] = [
  ["map", "access", 960, "查看街区地图，检查请求里有没有资源加载失败。", "切换到街区图层", [315, 27, 45, 8, 11, 19, 9]],
  ["reader", "tests", 520, "Check the reader toolbar and the keyboard navigation test reports.", "Open reading mode", [455, 59, 35]],
  ["catalog", "export", 960, "核对样册和印刷文件导出结果。", "打开样册封面", [27, 362, 50, 24, 35, 19]],
  ["tracks", "metrics", 520, "Check the playback meter and report audio dropouts.", "Show playback meter", [18, 20, 23, 17, 22, 26, 25, 19, 24, 20]],
  ["menu", "tests", 520, "看看移动端菜单能不能展开，核查自动化记录。", "展开移动菜单", [11, 52]],
  ["artboard", "export", 960, "Inspect the artboard and verify asset exports.", "Fit artboard to view", [208]],
];

function fixture([name, format, image, prompt, action, logs]: Case): Scene {
  const files = logs.map((rows, shard) => {
    const data = Array.from({ length: rows }, (_, i) => {
      const n = shard * 1000 + i;
      const ms = 3 + (n * 67) % 127;
      switch (format) {
        case "tests": return "ok " + (i + 1) + " - " + name + " case " + n + " passes\n  ---\n  duration_ms: " + ms + "\n  ...";
        case "access": return "GET /assets/" + name + "/" + (n % 11) + "/tile-" + n + ".webp HTTP/1.1 200 " + (450 + n * 9) + " " + ms + "ms";
        case "export": return JSON.stringify({ path: "output/" + name + "/layer-" + n + ".svg", bytes: 3152 + n, elapsedMs: ms, status: "ok" });
        case "metrics": return JSON.stringify({ stream: name, frame: n * 16, bufferMs: ms, dropped: 0, channels: 2 });
      }
    });
    if (format === "tests") {
      data.unshift("TAP version 13");
      data.push("1.." + rows, "# pass " + rows, "# fail 0");
    }
    return { file: "reports/" + name + "/" + format + "-" + shard + ".log", text: data.join("\n") + "\n" };
  });
  const context = "Project: " + name + ". Verify the selected preview before reviewing the " + format +
    " reports under reports/" + name + "/. Read only. Preserve file order, report any failures and cite relevant file names.";
  const summary = "Checked the " + name + " preview and reviewed the " + format + " reports. No failures reported.";
  return { name, image, prompt, action, logs, fixture: { context, files, summary }, questions: [], tail: 0 };
}

export function forks(split: "development" | "holdout") {
  return (split === "holdout" ? holdout : development).map(seed => {
    const task = fixture(seed);
    return {
      stop: task, write: { ...task, tail: 1 }, revise: { ...task, tail: 8 },
      revisit: { ...task, tail: 2, returnAfter: true },
      // A separate stress case. A detail is needed *before* ending the
      // tool chain. Charge an extra call and fetch whenever necessary.
      detail: { ...task, needAtLog: task.logs.length - 1 },
    };
  });
}

const policies = {
  native: "native", current: "current", guarded: "guarded", budget: boundedExit,
  cautious: (q: Parameters<typeof boundedExit>[0]) => boundedExit(q, true),
} as const;
type Policy = keyof typeof policies;
type Row = ReturnType<typeof replayExit>;
type Fork = ReturnType<typeof forks>[number];
const arms = Object.keys(policies) as Policy[];
const paths = ["stop", "write", "revise", "revisit", "detail"] as const;
function group<K extends string, T>(keys: readonly K[], value: (k: K) => T) {
  return Object.fromEntries(keys.map(k => [k, value(k)])) as Record<K, T>;
}

function run(scenes: Fork) {
  const rows = group(paths, path => group(arms, arm => replayExit(policies[arm], scenes[path])));
  for (const arm of arms) {
    const prefix = rows.stop[arm].frames;
    for (const path of ["write", "revise", "revisit"] as const) {
      assert.deepEqual(rows[path][arm].frames.slice(0, prefix.length), prefix);
    }
  }
  return { name: scenes.stop.name, rows };
}

function pct(value: number, base: number) {
  return Number((100 * (value / base - 1)).toFixed(2));
}

// Under a two-outcome mixture, each prefix gets the same probability
// of continuing into text. Use cost differences, not percentage averages.
export function breakEven(stop: number, write: number) {
  if (stop <= 0 || write >= 0) return null;
  return Number((100 * stop / (stop - write)).toFixed(2));
}

export function exitForks(split: "development" | "holdout", full = false, natural?: "first" | "later" | "none" | "http") {
  const tasks = forks(split).map(branches=>{
    if(natural) for(const scene of Object.values(branches)) {
      scene.finalNote=true;
      scene.fullLogs=natural==="first"?[0]:natural==="later"?[1]:natural==="none"?[]:scene.logs.map((_,i)=>i);
    }
    return run(branches);
  });
  const results = group(paths, path => {
    const sum = (arm: Policy, key: Exclude<keyof Row, "frames">) =>
      tasks.reduce((n, item) => n + item.rows[path][arm][key], 0);
    return group(arms, arm => {
      const cost = sum(arm, "cost");
      const changes = tasks.map(item => item.rows[path][arm].cost - item.rows[path].current.cost);
      return { cost, vsNative: pct(cost, sum("native", "cost")), vsCurrent: pct(cost, sum("current", "cost")),
        coldVsCurrent: pct(sum(arm, "cold"), sum("current", "cold")),
        losses: changes.filter(d => d > 0).length, wins: changes.filter(d => d < 0).length,
        recalls: sum(arm, "recalls"), replays: sum(arm, "replays"), ws: sum(arm, "ws"), http: sum(arm, "http") };
    });
  });
  const decisions = tasks.map(({ name, rows }) => ({
    name, trigger: rows.stop.budget.frames.find(f => f.kind === "replay" || (f.kind==="scheduled" && !f.images))?.label ?? null,
    premium: rows.stop.budget.cost - rows.stop.current.cost,
    stop: pct(rows.stop.budget.cost, rows.stop.current.cost), write: pct(rows.write.budget.cost, rows.write.current.cost),
    detail: pct(rows.detail.budget.cost, rows.detail.current.cost),
    extraWsBytes: rows.stop.budget.ws - rows.stop.current.ws,
    guardedStop: pct(rows.stop.guarded.cost, rows.stop.current.cost),
    guardedWrite: pct(rows.write.guarded.cost, rows.write.current.cost),
  }));
  const crossings = (["guarded", "budget"] as const).map(arm => {
    const delta = (path: "stop" | "write" | "detail", key: "cold" | "cost") =>
      tasks.reduce((sum, item) => sum + item.rows[path][arm][key] - item.rows[path].current[key], 0);
    return { arm, stopToWrite: breakEven(delta("stop", "cost"), delta("write", "cost")),
      detailToWrite: breakEven(delta("detail", "cost"), delta("write", "cost")),
      coldStopToWrite: breakEven(delta("stop", "cold"), delta("write", "cold")) };
  });
  return { decisions, results, crossings, tasks: full ? tasks : undefined };
}

if (import.meta.main) {
  const split = process.argv.includes("--holdout") ? "holdout" : "development";
  const full=process.argv.includes("--full");
  console.log(JSON.stringify(process.argv.includes("--natural")
    ?group(["first","later","none","http"] as const,kind=>exitForks(split,full,kind))
    :exitForks(split,full),null,2));
}
