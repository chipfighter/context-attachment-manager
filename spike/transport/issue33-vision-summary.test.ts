import assert from "node:assert/strict";
import test from "node:test";
import { summarize } from "./issue33-vision-summary.ts";

type Json = Record<string, any>;
type RecordPair = [string, Json];
function example(mode: "auto" | "ws" | "canvas"): RecordPair {
  const http = mode === "auto", arm = http ? "auto" : "managed";
  const steps = Array.from({ length: 6 }, (_, i) => i);
  const requests: Json[] = steps.map(i => ({
    path: "responses", auto: true, bytes: 10, images: i === 1 ? 2 : 0,
    ...(http ? { status: 200, transport: "http" } : { transport: "websocket", frame: "input", managed: true,
      wireImages: i === 1 ? 2 : 0, canvas: i === 1 && mode === "canvas", delta: i >= 2 }),
  }));
  if (!http) {
    requests.unshift({ transport: "websocket", frame: "warmup", bytes: 3 });
    requests.push({ transport: "websocket", frame: "complete" });
  }
  const usage = steps.map(i => ({ inputTokens: 100 + i * 10, cachedInputTokens: i ? 100 : 0, outputTokens: 2 }));
  const code = (n: number) => Array.from({ length: 8 }, (_, i) => n & (1 << i) ? "R" : "G").join("");
  const j = { model: "gpt-6.2-sol", arm, args: ["--visual", "--audit", ...(http ? [] : ["--rebase"]), ...(mode === "canvas" ? ["--canvas"] : [])],
    steps: [{ name: "sequence", status: "completed", tools: Array(5).fill("call:completed"), reply: code(11), usage }],
    requests, frames: steps.map(i => ({ generate: true, transport: http ? "http" : "ws",
      imageDetails: i === 1 ? [{ hash: "123456789abc" }, { hash: "abcdef987654" }] : [] })),
    expected: code(11), rightExpected: code(67), notArchived: 0, actions: Array(4).fill("read_stage") };
  return [arm + "-" + mode, j];
}

test("three-way report pairs identical inputs, counts warmup once, and separates cold input from first image", () => {
  const trials = [example("auto"), example("ws"), example("canvas")];
  trials[1][1].steps[0].reply = "GGGGGGGG";
  const { summaries, newTasks } = summarize(trials);
  const g = summaries.find(s => s.group === "heldOutCards")!;
  assert.deepEqual([g.http.score, g.rebase.score, g.canvas.score], [1, 0, 1]);
  assert.equal(newTasks.http.bytes, 60);
  assert.equal(newTasks.canvas.bytes, 63);
  assert.equal(newTasks.canvas.meanIncrease, 8);
  assert.equal(newTasks.rebase.miss, 250);
  assert.deepEqual(newTasks.canvas.afterImage, { input: 650, hit: 500, miss: 150, hitPct: 76.92 });
  assert(!("score" in newTasks.canvas));
});

test("broken pair, mismatched original, resend, lost archive, and duplicate cannot improve the reported result", () => {
  for (const damage of [
    (t: RecordPair[]) => t.pop(),
    (t: RecordPair[]) => t[2][1].frames[1].imageDetails.reverse(),
    (t: RecordPair[]) => { t[1][1].requests[3].wireImages = 1; },
    (t: RecordPair[]) => { t[0][1].notArchived = 1; },
    (t: RecordPair[]) => t.push(example("canvas")),
    (t: RecordPair[]) => { t[2][1].requests[2].canvas = false; },
  ]) {
    const trials = [example("auto"), example("ws"), example("canvas")];
    damage(trials);
    const { issues, newTasks } = summarize(trials);
    assert(issues.some(i => i.pair === "11/67"));
    assert.deepEqual([newTasks.http.n, newTasks.rebase.n, newTasks.canvas.n], [0, 0, 0]);
  }
});
