// node spike/transport/issue33-matrix-summary.ts
// Read only archived issue33-live native audit summaries. No credentials,
// messages, model replies, session identifiers or image hashes in the output.
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

type Json = Record<string, any>;
type Arm = "ws" | "http";
type Experiment = "matrix" | "geometry" | "formats";
type Run = { name: string; arm: Arm; frames: Json[]; warmup: Json[]; client: Json[] };
type Control = Run & { variant: string; pair: string; correct: boolean };
const root = resolve(import.meta.dirname, "../../local/issue33-live");
const labels = {
  formats: ["text", "rgb", "opaque", "rgb-return", "transparent-edge", "translucent-edge", "transparent-row", "return", "end"],
  matrix: ["text", "first", "repeat", "one-patch", "ten-more", "invert", "return",
    "one-row", "one-column-less", "small", "large", "two-identical-new", "two-different-new", "two-textured-new", "end"],
  geometry: ["text", "unaligned", "unmoved-grid", "same-grid-return", "aligned", "across-grid", "return",
    "repeat-across-grid", "repeat-return", "large", "large-one-patch", "large-one-row", "large-return", "end"],
};
const variants = ["--row", "--texture", "--reverse"];
const experiments: Record<Experiment, Run[]> = { matrix: [], geometry: [], formats: [] };
const controls: Control[] = [];
const excluded = () => ({ unfinished: 0, noImages: 0, incomplete: 0 });
const skipped = { formats: excluded(), matrix: excluded(), geometry: excluded(), visual: excluded(), unreadable: 0 };

function collect(name: string, j: Json) {
  const args: string[] = j.args;
  if (j.arm !== "native" || !Array.isArray(args) || !args.includes("--audit")) return;
  const kind = args.includes("--formats") ? "formats" : args.includes("--matrix") ? "matrix" : args.includes("--geometry") ? "geometry" : "visual";
  const allowed = ["--audit", "--http", "--" + kind, ...(kind === "visual" ? variants : [])];
  if (args.some(a => !allowed.includes(a)) || !args.includes("--" + kind)
      || args.filter(a => variants.includes(a)).length > 1) return;
  const rejected = skipped[kind];
  const steps: Json[] = j.steps;
  if (j.notArchived !== 0 || !Array.isArray(steps) || steps.some(s => s.status !== "completed" || s.error)) {
    rejected.unfinished++; return;
  }
  const arm = args.includes("--http") ? "http" : "ws";
  const rows: Json[] = j.frames ?? [];
  // HTTP response capture may have missed an SSE completion. Keep its request
  // in place or the next response would be paired with the wrong usage update.
  const frames = rows.filter(f => f.transport === arm && f.generate === true);
  const warmup = rows.filter(f => f.transport === arm && f.generate === false);
  const client: Json[] = steps.flatMap(s => s.usage ?? []);
  const run: Run = { name, arm, frames, warmup, client };
  if (frames.length && frames.every(f => f.images === 0)) { rejected.noImages++; return; }
  if (!frames.length || frames.length !== client.length || frames.some(f => !Array.isArray(f.imageDetails) || f.images !== f.imageDetails.length)
      || !client.every(u => Number.isSafeInteger(u.inputTokens) && Number.isSafeInteger(u.outputTokens))) {
    rejected.incomplete++; return;
  }
  if (kind !== "visual") {
    let total = 0;
    const shape = labels[kind].every((label, i) => {
      const count = ["text", "end"].includes(label) ? 0 : label.startsWith("two-") ? 2 : 1;
      total += count;
      return frames[i + 1]?.images === (arm === "ws" ? count : total);
    });
    if (steps.length !== 1 || steps[0].name !== kind || j.labels?.join() !== labels[kind].join()
        || frames.length !== labels[kind].length + 1 || frames[0].images !== 0 || !shape) { rejected.incomplete++; return; }
    experiments[kind].push(run);
  } else {
    if (steps[0]?.name !== "sequence" || steps[0].usage?.length !== 6 || frames[1]?.images !== 2
        || ![j.expected, j.rightExpected].every(s => /^[RG]{8}$/.test(s))) { rejected.incomplete++; return; }
    const variant = variants.find(v => args.includes(v))?.slice(2) ?? "base";
    const correct = steps[0].reply?.trim().split(/\r?\n/).at(-1)?.replace(/\s/g, "") === j.expected;
    controls.push({ ...run, variant, pair: j.expected + "/" + j.rightExpected, correct });
  }
}

for (const dir of readdirSync(root, { withFileTypes: true })) {
  if (!dir.isDirectory() || !/^native-[A-Za-z0-9_-]+$/.test(dir.name)) continue;
  const file = join(root, dir.name, "summary.json");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
  let data: Json;
  try { data = JSON.parse(readFileSync(file, "utf8")); }
  catch { skipped.unreadable++; continue; }
  collect(dir.name, data);
}

function net(run: Run, i: number) {
  return run.client[i].inputTokens - run.client[i - 1].inputTokens - run.client[i - 1].outputTokens;
}
function usage(frame: Json, client: Json) {
  const u = frame.usage;
  if (!u) return "missing";
  const pairs = [
    [u.input_tokens, client.inputTokens], [u.output_tokens, client.outputTokens], [u.total_tokens, client.totalTokens],
    [u.input_tokens_details?.cached_tokens, client.cachedInputTokens],
    [u.input_tokens_details?.cache_write_tokens, client.cacheWriteInputTokens],
    [u.output_tokens_details?.reasoning_tokens, client.reasoningOutputTokens],
  ];
  if (pairs.some(([a, b]) => !Number.isSafeInteger(a) || !Number.isSafeInteger(b))) return "partial";
  return pairs.every(([a, b]) => a === b) ? "match" : "mismatch";
}
function compression(frames: Json[], phase: "request" | "created" | "completed") {
  const count = { enabled: 0, disabled: 0, auto: 0, missing: 0 };
  for (const f of frames) {
    const value: unknown = f.contextCompression?.[phase];
    if (value === "enabled" || value === "disabled" || value === "auto") count[value]++;
    else count.missing++;
  }
  return count;
}
function observed(run: Run) {
  const { name, arm, frames, warmup, client } = run;
  const counts = { match: 0, mismatch: 0, missing: 0, partial: 0 };
  frames.forEach((f, i) => counts[usage(f, client[i])]++);
  return { name, arm, requests: frames.length, liteTrue: frames.filter(f => f.lite === true).length,
    detailSet: frames.flatMap(f => f.imageDetails).filter(i => i.detail != null).length,
    request: compression(frames, "request"), created: compression(frames, "created"), completed: compression(frames, "completed"),
    usage: counts, warmups: warmup.length, warmupCompleted: compression(warmup, "completed") };
}
const hashes = (f: Json): string[] => f.imageDetails.map((r: Json) => r.hash);
const equal = (a: string[], b: string[]) => a.length === b.length && a.every((h, i) => /^[a-f0-9]{12}$/.test(h) && h === b[i]);
function compare(kind: Experiment, ws: Run, http: Run) {
  const history: string[] = [];
  const mismatch: number[] = [];
  const table = labels[kind].map((label, n) => {
    const i = n + 1;
    const before = history.length;
    history.push(...hashes(ws.frames[i]));
    const cumulative = hashes(http.frames[i]);
    if (!equal(history, cumulative)) mismatch.push(i);
    const image = ws.frames[i].imageDetails[0];
    return { i, label, images: history.length - before,
      ...(kind === "geometry" && image ? { width: image.width, height: image.height,
        grid32: [Math.ceil(image.width / 32), Math.ceil(image.height / 32)] } : {}),
      http: net(http, i), ws: net(ws, i), saved: net(http, i) - net(ws, i) };
  });
  const versus = (label: string, base: string) => {
    const i = labels[kind].indexOf(label) + 1, j = labels[kind].indexOf(base) + 1;
    return { sameHashes: equal(hashes(ws.frames[i]), hashes(ws.frames[j])),
      http: net(http, i) - net(http, j), ws: net(ws, i) - net(ws, j) };
  };
  const repeat = kind === "formats" ? {
    rgbReturn: versus("rgb-return", "rgb"), alphaReturn: versus("return","translucent-edge"),
  } : kind === "matrix" ? {
    repeatVsFirst: versus("repeat", "first"), returnVsFirst: versus("return", "first"),
  } : {
    sameGridReturnVsFirst: versus("same-grid-return", "unaligned"),
    returnVsAligned: versus("return", "aligned"),
    repeatVsAcross: versus("repeat-across-grid", "across-grid"),
    repeatVsReturn: versus("repeat-return", "return"),
  };
  return { ws: ws.name, http: http.name, comparedImages: history.length, hashPrefixBits: 48, hashListsAgree: !mismatch.length, mismatch,
    ...repeat, table };
}
function control(r: Control) {
  const base = controls.find(c => c.pair === r.pair && c.variant === "base" && c.arm === "ws");
  const images: Json[] = r.frames[1].imageDetails;
  const ref = base && hashes(base.frames[1]), actual = hashes(r.frames[1]);
  const expectedChange = ref ? r.variant === "reverse" ? equal(actual, ref.toReversed())
    : r.variant === "base" ? equal(actual, ref)
    : equal([actual[0]], [ref[0]]) && actual[1] !== ref[1] && /^[a-f0-9]{12}$/.test(actual[1]) : null;
  const audit = observed(r);
  const expectedSizes = images.every((img, i) => img.width === 640 && img.height === (i === 1 && r.variant === "row" ? 641 : 640));
  return { name: r.name, arm: r.arm, variant: r.variant, baseWs: base?.name ?? null,
    expectedHashRelation: expectedChange, expectedSizes, sizes: images.map(i => [i.width, i.height]), net: net(r, 1),
    vsBaseWs: base ? net(r, 1) - net(base, 1) : null, correct: r.correct, completed: audit.completed, usage: audit.usage };
}
function comparisons(kind: Experiment) {
  const runs = experiments[kind];
  return runs.filter(r => r.arm === "ws").flatMap(ws =>
    runs.filter(r => r.arm === "http").map(http => compare(kind, ws, http)));
}
console.log(JSON.stringify({ skipped, matrix: experiments.matrix.map(observed), comparisons: comparisons("matrix"),
  formats: experiments.formats.map(observed), formatComparisons: comparisons("formats"),
  geometry: experiments.geometry.map(observed), geometryComparisons: comparisons("geometry"), visual: controls.map(control) }, null, 2));
