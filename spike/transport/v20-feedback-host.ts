// Run: node spike/transport/v20-feedback-host.ts
// Real CLI in a disposable profile, local scripted Responses peer. Only
// the reported cache reads differ. No forced reconnects, model or account.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { findCodexCli } from "../../plugin/src/adapters/codex/codexcli.ts";
import { layout, systemEnv } from "./v20-replay-host.ts";

type Json = Record<string, any>;
const profiles = ["missing", "hot", "cold"];
const pictures = 4, total = 8;
const steps = Array.from({ length: total }, (_, i) => i + 1);
const phases = ["work", "draft", "shorten", "edit", "title"];
const notes = steps.slice(0, pictures).map(n =>
  `[//]: # (cam IMG-00${n} screen: Queue · Group ${n} | list and progress bars)`).join("\n");
const prompts = [
  "Check the four local queue previews and compare their layout records.",
  "Draft a handover note for the operator.",
  "Make it shorter.",
  "Mention how many groups were reviewed.",
  "Give me a title for that note.",
];
const answers = [
  notes + "\n\nAll four previews have the same layout. The progress bars differ.",
  "All four queue groups use the same layout. Check the progress of each group separately.",
  "Check progress for each queue separately.",
  "Check progress separately for the four groups reviewed.",
  "Queue progress review for four groups",
];

export function trial(profile: string) {
  assert(profiles.includes(profile));
  const textStep = (n: number) => n > pictures;
  let previous = 0, accepted = 0;
  function usage(executed: number) {
    if (profile === "missing") return;
    // Synthetic counters. Never report a read larger than the preceding
    // accepted input. Keep the same input series even when images change.
    const increment = !accepted ? 8192 : accepted > total ? 128 : textStep(executed) ? 3072 : 640;
    const input_tokens = previous + increment;
    const cached_tokens = profile === "cold" ? 0 : previous;
    previous = input_tokens;
    accepted++;
    return { input_tokens, input_tokens_details: { cached_tokens },
      output_tokens: 64, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: input_tokens + 64 };
  }
  return { total, phases, textStep, usage, tool: (n: number) => textStep(n) ? "inspect_layout" : "capture_screen",
    prompt: (name: string) => prompts[phases.indexOf(name)], answer: (name: string) => answers[phases.indexOf(name)] };
}

function run(cli: string, profile: string) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "cam-feedback-"));
  const child = spawnSync(process.execPath, [join(import.meta.dirname, "issue33-ws-host.ts"), "--replay-managed"], {
    cwd: temp.path, env: { ...systemEnv(), CAM_FIXTURE_CLI: cli, CAM_FIXTURE_ROOT: temp.path, CAM_FIXTURE_ENFORCE: "1",
      CAM_FIXTURE_FEEDBACK: profile, TMPDIR: temp.path, TEMP: temp.path, TMP: temp.path,
      HOME: temp.path, USERPROFILE: temp.path },
    windowsHide: true, encoding: "utf8", timeout: 90_000,
  });
  if (child.error) throw child.error;
  const events: Json[] = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const requests = events.filter(e => e.step && e.generate !== false);
  const done = events.filter(e => e.event === "completed");
  const proxy = events.find(e => e.event === "proxy");
  const tools = events.filter(e => e.event === "tool");
  const originals = events.find(e => e.event === "originals");
  const rows = requests.map(e => ({
    phase: e.phase, result: e.executed, wire: e.wire, delta: e.delta, images: e.images, count: e.images.length,
    input: e.usage?.input_tokens ?? null, cached: e.usage?.input_tokens_details?.cached_tokens ?? null,
    bytes: e.bytes, encoded: e.encoded, ms: e.measuredAt - requests[0].measuredAt,
  }));
  if (child.status !== 0) {
    console.error({ profile, rows, done, proxy, status: child.status });
    throw Error("The isolated app-server did not complete the feedback trial.");
  }
  assert(proxy && proxy.noAuth + proxy.dummyAuth > 0);
  assert.deepEqual(done.map(e => e.phase), phases);
  assert(done.every(e => e.status === "completed" && !e.errors && !e.retries));
  assert.deepEqual(originals?.exact, Array(pictures).fill(true));
  assert.deepEqual(tools.map(e => e.sequence), steps);
  assert(tools.every(e => e.matches));
  assert.deepEqual(requests.filter(e => e.phase === "work").map(e => e.executed), [0, ...steps]);
  const follow = rows.filter(r => r.phase !== "work");
  assert.deepEqual(follow.map(r => r.phase), phases.slice(1));
  assert(requests.every(e => !e.denied && !e.dropped && e.logsValid && e.orderValid && e.outputs === (e.delta ? 1 : e.executed)));
  for (const [i, row] of rows.entries()) {
    assert(row.images.every((n: number) => n > 0 && n <= pictures));
    assert.deepEqual(row.images, [...new Set<number>(row.images)].sort((a, b) => a - b));
    if (row.phase === "work" && row.result > 0 && row.result <= pictures) assert(row.images.includes(row.result));
    if (profile === "missing") assert(row.input === null && row.cached === null);
    else {
      assert(row.input >= 4096 && row.input > (rows[i - 1]?.input ?? 0));
      assert.equal(row.cached, profile === "hot" && i ? rows[i - 1].input : 0);
    }
  }
  return { profile, version: events[0].version, turns: done.length, originalsExact: true,
    prewarm: events.filter(e => e.step && e.generate === false).map(e => ({ wire: e.wire, count: e.images.length })),
    retries: done.reduce((n, e) => n + e.retries, 0), errors: done.reduce((n, e) => n + e.errors, 0),
    blockedConnections: proxy.blockedConnections, followImages: follow.map(r => r.count),
    followTransport: follow.map(r => r.wire), rows };
}

if (import.meta.main) {
  if (process.argv.length !== 2) throw Error("Use node spike/transport/v20-feedback-host.ts");
  const cli = findCodexCli();
  if (!cli || !isAbsolute(cli) || /\.cmd$/i.test(cli)) throw Error("An installed Codex binary is required");
  const layoutBytes = steps.slice(pictures).reduce((sum, n) => sum + Buffer.byteLength(layout(n)), 0);
  assert(layoutBytes >= 32 * 1024);
  const runs = profiles.map(profile => run(cli, profile));
  assert.equal(new Set(runs.map(r => r.version)).size, 1);
  const [missing, hot, cold] = runs;
  const allWS = runs.every(run => run.rows.every(r => r.wire.startsWith("ws")));
  const controlsAgree = missing.followImages.every((n, i) => hot.followImages[i] === n);
  const fewerAfterMisses = cold.followImages.some((n, i) => n < Math.min(missing.followImages[i], hot.followImages[i]));
  console.log(JSON.stringify({ pictures, layoutBytes, allWS, controlsAgree, fewerAfterMisses, runs }, null, 2));
}
