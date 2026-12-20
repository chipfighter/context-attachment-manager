// Four policies, two modalities, a real thread/compact/start after turn 5. See docs/history/media-cache.md.
// Offline unless --live is given. Each arm uses its own ephemeral, read-only thread.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { text } from "./testkit.ts";
import { compactUsage, withMediaServer, type Trial } from "./eval-media-relay.ts";

type Json = Record<string, any>;
const arms = ["keep", "immediate", "threshold", "compact"] as const;
type Arm = typeof arms[number];
type Request = Trial & { arm: Arm; groups?: number[]; boundary?: boolean };
const [dir, mode, ...flags] = process.argv.slice(2);
assert(dir && (mode === "frames" || mode === "native"));
assert(flags.every(f => ["--live", "--reverse", ...arms].includes(f)));
const selected = flags.filter((f): f is Arm => arms.some(a => a === f));
assert.equal(selected.length, new Set(selected).size);
const run = flags.includes("--reverse") ? 2 : 1;
const order = [...arms];
if ((mode === "frames") === (run === 1)) order.reverse();
const model = mode === "frames" ? "gpt-6.2-sol" : "gpt-6.3-astra";
const budget = (mode === "frames" ? 580 : 1250) * 1024;
const prompts = [
  "Inspect 16 frames at 4 fps from 3 to 7 s. Which frame first has a globally inverted palette? Reply with its 1-based index only.",
  "Inspect the full 12 s soundtrack. How many isolated sound bursts are present? Answer with one digit only.",
  "Title check. Reply only ALPHA.",
  "Inspect the pair at 4.75 and 5 s. Which frame has more bright yellow in its upper right quadrant? Only FIRST or SECOND.",
  "Copy check. Reply only BRAVO.",
  "Caption check. Reply only CHARLIE.",
  "Inspect this pair at 4.75 and 5 s again. Which frame has more deep blue in its upper right quadrant? Only FIRST or SECOND.",
  "End check. Reply only DELTA.",
];
const expected = ["9", "1", "ALPHA", "SECOND", "BRAVO", "CHARLIE", "FIRST", "DELTA"];
const sequence = [1, 2, 3, 4, 5, 0, 6, 7, 8]; // 0 is the extra request for compaction.
const marker = (i: number) => "[CAM study " + i + "] " + prompts[i - 1];
const data = (file: string) => {
  const encoded = readFileSync(join(dir, file), "base64");
  return file.endsWith("png") ? { type: "input_image", image_url: "data:image/png;base64," + encoded }
    : { type: "input_audio", audio_url: "data:audio/wav;base64," + encoded };
};
const frames = Array.from({ length: 16 }, (_, i) => data("f" + String(i + 1).padStart(2, "0") + ".png"));
const pair = [...frames.slice(7, 9), ...(mode === "frames" ? [] : [data("detail.wav")])];
const media = new Map([
  [1, mode === "frames" ? frames : [...frames, data("segment.wav")]],
  [2, mode === "frames" ? [data("wave.png"), data("spectrum.png")] : [data("tone.wav")]],
  [4, pair], [7, pair],
]);
const note = (i: number) => "Previous clip.mp4 " + (i === 1 ? "3–7 s" : i === 2 ? "audio 0–12 s" : "4.75–5.25 s") + ". Re-read if needed.";
const weight = (groups: number[]) => groups.reduce((sum, i) => sum + media.get(i)!.reduce((n, p) =>
  n + Buffer.byteLength(p.image_url ?? p.audio_url!), 0), 0);

// Recompute from the observed steps. The cutoff is sticky, so evicted media never returns spontaneously.
function visible(arm: Arm, step: number) {
  const until = step || 5;
  const groups = [...media.keys()].filter(i => i <= until);
  if (arm === "keep") return groups;
  if (arm === "immediate") return groups.filter(i => until <= (i <= 2 ? 2 : i));
  if (arm === "compact") return groups.filter(i => until <= 5 || i > 5);
  // Keep the newest read intact. The first two reads are a single comparison batch.
  while (weight(groups) > budget && groups[0] < until) {
    if (groups[0] <= 2 && until <= 2) break;
    groups.splice(0, groups[0] <= 2 ? 2 : 1);
  }
  return groups;
}

function compose(input: Json[], trial: Request) {
  const seen: number[] = [];
  const groups = trial.groups = visible(trial.arm, trial.step);
  trial.boundary = input.some(item => item.type === "compaction" || item.type === "context_compaction");
  assert.equal(trial.boundary, trial.step > 5, "unexpected compaction boundary");
  const sent = input.map(item => {
    if (item.role !== "user" || !Array.isArray(item.content)) return item;
    const i = prompts.findIndex((_, j) => item.content.some((p: Json) => p.text?.trim() === marker(j + 1))) + 1;
    if (!i) return item;
    seen.push(i);
    if (!media.has(i)) return item;
    // A compacted history may already carry the injected material. Rebuild only our marked parts.
    const fixed = item.content.filter((p: Json) => !p.image_url && !p.audio_url && p.text !== note(i));
    const parts = groups.includes(i) ? media.get(i)! : [{ type: "input_text", text: note(i) }];
    return { ...item, content: [...fixed, ...parts] };
  });
  assert.deepEqual(seen, Array.from({ length: trial.step || 5 }, (_, i) => i + 1), "user history changed");
  const urls = sent.flatMap(m => Array.isArray(m.content) ? m.content.map((p: Json) => p.audio_url ?? p.image_url).filter(Boolean) : []);
  assert(urls.length === groups.flatMap(i => media.get(i)!).length && urls.reduce((s, u) => s + Buffer.byteLength(u), 0) === weight(groups));
  return sent;
}

function dryRun() {
  assert.deepEqual(compactUsage('{"usage":{"input_tokens":45,"input_tokens_details":{"cached_tokens":0}}}'), { input: 45, cached: 0 });
  assert.deepEqual(compactUsage('data: {"response":{"usage":{"input_tokens":90}}}'), { input: 90, cached: null });
  assert.equal(compactUsage("{}"), undefined);
  const plans = {
    keep: ["1", "12", "12", "124", "124", "124", "124", "1247", "1247"],
    immediate: ["1", "12", "", "4", "", "", "", "7", ""],
    threshold: ["1", "12", "12", "4", "4", "4", "4", "47", "47"],
    compact: ["1", "12", "12", "124", "124", "124", "", "7", "7"],
  };
  for (const arm of arms) for (const [index, step] of sequence.entries()) {
    const trial: Request = { step, arm, requests: 0, status: 0, bytes: 0, wire: 0 };
    const history: Json[] = Array.from({ length: step || 5 }, (_, i) =>
      ({ role: "user", content: [{ type: "input_text", text: marker(i + 1) }] }));
    if (step > 5) history.splice(5, 0, { type: "compaction" });
    const once = compose(history, trial);
    assert.deepEqual(compose(once, trial), once);
    assert.equal(trial.groups?.join(""), plans[arm][index]);
  }
  console.log(mode, "budget", budget, "bytes at steps 2,4,7 without omissions", [2, 4, 7].map(i => weight(visible("keep", i))));
}

async function live() {
  assert(/^fixture-[a-zA-Z0-9]+$/.test(basename(resolve(dir))) && resolve(dir, "..") === resolve("local/av-cache"));
  let current: Request | undefined;
  // Fresh client per arm. A reused app-server may change the tool catalog between the first and later threads.
  for (const arm of order.filter(a => !selected.length || selected.includes(a))) {
    await withMediaServer<Request>(mode, model, () => current, compose, async (app, root) => {
      const rows: Json[] = [];
      const { thread, model: actual } = await app.request("thread/start", {
        model, cwd: join(root, "empty"), sandbox: "read-only", approvalPolicy: "never", ephemeral: true, environments: [],
        baseInstructions: "Synthetic trial " + randomUUID() + ". Answer each question briefly. Never use tools. Follow the requested answer format.",
      });
      assert.equal(actual, model);
      const threadId = thread.id;
      let previous = { inputTokens: 0, cachedInputTokens: 0 };
      for (const step of sequence) {
        const trial: Request = { arm, step, compact: step === 0, requests: 0, status: 0, bytes: 0, wire: 0 };
        current = trial;
        const before = app.notifications.length;
        let id: string;
        if (trial.compact) {
          await app.request("thread/compact/start", { threadId });
          const start = await app.waitFor(n => n.method === "turn/started" && n.params.threadId === threadId
            && app.notifications.indexOf(n) >= before, 30_000);
          id = start.params.turn.id;
        } else {
          const { turn } = await app.request("turn/start", { threadId, input: [text(marker(step))], effort: "low" });
          id = turn.id;
        }
        const done = await app.waitFor(n => n.method === "turn/completed" && n.params.turn.id === id, 120_000);
        current = undefined;
        if (done.params.turn.status !== "completed" || trial.status !== 200 || trial.requests !== 1) {
          throw new Error(JSON.stringify({ trial, error: done.params.turn.error?.message }).slice(0, 470));
        }
        const events = app.notifications.slice(before).filter(n => n.params.turnId === id);
        const usage = events.filter(n => n.method === "thread/tokenUsage/updated").at(-1)?.params.tokenUsage;
        const delta = usage && { input: usage.total.inputTokens - previous.inputTokens, cached: usage.total.cachedInputTokens - previous.cachedInputTokens };
        if (usage) previous = usage.total;
        const meter = trial.compact ? trial.meter ?? (delta?.input > 0 ? delta : null) : delta;
        if (!trial.compact) {
          assert(usage && delta.input > 0);
          assert.equal(delta.input, usage.last.inputTokens);
          assert.equal(delta.cached, usage.last.cachedInputTokens);
        }
        const input = meter?.input ?? null, cached = meter?.cached ?? null;
        assert(cached === null || (cached >= 0 && cached <= input));
        const answer = events.filter(n => n.method === "item/completed" && n.params.item.type === "agentMessage")
          .map(n => n.params.item.text).join(" ").trim().toUpperCase().replace(/[.*]/g, "");
        const row = { run, arm, step, input, cached, bytes: trial.bytes, wire: trial.wire, correct: step ? answer === expected[step - 1] : null,
          groups: trial.groups, boundary: trial.boundary, endpoint: trial.endpoint, encoding: trial.encoding,
          meter: trial.meter ? "response" : meter ? "counter" : "missing" };
        rows.push(row);
        writeFileSync(join(root, "results.json"), JSON.stringify({ model, effort: "low", mode, budget, rows }, null, 2));
        console.log(arm, step, row.endpoint, row.meter, input, cached, row.correct);
      }
    });
  }
}

dryRun();
if (flags.includes("--live")) await live();
