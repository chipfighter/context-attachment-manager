// Synthetic requests only. Each upload or text request starts a new turn.
// Captures continue that turn, or an implicit first turn if the trace starts with a capture.
export type WorkStep = {
  kind: "capture" | "upload" | "text";
  images: number;
  imageTokens: number; // per image
  imageBytes: number; // per image, inline base64
  text: number; // new input tokens
  prompt?: string; // visible user wording for the scenario fixtures
  output?: number; // scored only after delivery, excludes image notes
  sameTurn?: boolean; // a non-visual tool action, not a new user request
  cue: "compare" | "edit" | "neutral" | "capture";
  targets: number[]; // scorer only, zero-based indices of prior images
  phase: "capture" | "compare" | "text"; // scorer only
  retry?: boolean; // retry this request once, without adding another occurrence
  reset?: boolean; // reconnect before this request
};
export type Workload = { name: string; family: string; seed: number; steps: WorkStep[] };

const families = ["long-run", "switchback", "old-groups", "turnover", "retry-reset",
  "fork-compare", "fork-text", "short"] as const;
type Family = typeof families[number];

function scenario(family: Family, seed: number, holdout: boolean): WorkStep[] {
  // Pair the two forks, but give unrelated families separate random streams.
  let state = seed + 7919 * families.indexOf(family === "fork-text" ? "fork-compare" : family);
  function range(lo: number, hi: number) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return lo + Math.floor((hi - lo + 1) * state / 2 ** 32);
  }
  const steps: WorkStep[] = [];
  let next = 0;
  function add(kind: "capture" | "upload", images: number) {
    const first = next;
    next += images;
    steps.push({ kind, images, imageTokens: range(250, 1500), imageBytes: range(40, 480) * 1024,
      text: range(40, 260), targets: [], phase: kind === "capture" ? "capture" : "compare",
      cue: kind === "capture" ? "capture" : range(1, 3) === 1 ? "compare" : "neutral" });
    return [first, next - 1];
  }
  function capture(n: number) {
    const first = next;
    for (let i = 0; i < n; i++) add("capture", 1);
    return [first, next - 1];
  }
  const upload = () => add("upload", range(2, 6));
  function text(n: number, targets: number[] = [], blind = false) {
    for (let i = 0; i < n; i++) {
      const compare = targets.length > 0;
      const signal = range(1, 10);
      const suggestsComparison = signal === 4 ? !compare : compare;
      const cue = blind || signal <= 3 ? "neutral" : suggestsComparison ? "compare" : "edit";
      steps.push({ kind: "text", images: 0, imageTokens: 0, imageBytes: 0, text: range(40, 520),
        targets: [...targets], phase: compare ? "compare" : "text", cue });
    }
  }
  switch (family) {
    case "long-run": {
      if (holdout) text(range(6, 12));
      const frames = capture(holdout ? range(88, 105) : range(64, 84));
      if (holdout) text(range(4, 9));
      text(range(2, 6), frames);
      text(range(5, 8));
      break;
    }
    case "switchback":
      for (let i = 0; i < (holdout ? 5 : 4); i++) {
        const frames = capture(holdout ? range(4, 8) : range(10, 15));
        const pair = upload();
        text(range(3, 6), pair);
        text(range(2, 4));
        if (holdout) {
          text(range(1, 2), [pair[0], frames[1]]);
          text(range(2, 5));
        }
      }
      break;
    case "old-groups": {
      const original = upload();
      text(range(3, 7), original);
      if (holdout) text(range(12, 20));
      const frames = capture(range(22, 32));
      const revision = upload();
      text(range(4, 9), revision);
      text(holdout ? range(10, 16) : range(26, 42));
      text(range(3, 7), [revision[1], original[0]]);
      if (holdout) capture(range(12, 22));
      text(range(2, 6), [original[1], frames[0]]);
      break;
    }
    case "turnover":
      for (let i = 0; i < (holdout ? 4 : 6); i++) {
        const pair = upload();
        text(range(4, 8), pair);
        if (holdout) text(range(3, 6), upload());
        text(holdout ? range(8, 14) : range(5, 10));
      }
      break;
    case "retry-reset": {
      const frames = capture(range(25, 35));
      steps[holdout ? 14 : 6].retry = true;
      if (holdout) steps[19].reset = true;
      const pair = upload();
      text(range(8, 12), pair);
      steps.at(-1)!.reset = true;
      text(range(23, 36));
      if (holdout) capture(range(13, 25));
      text(range(4, 9), [frames[0], pair[1]]);
      steps.at(-1)!.retry = true;
      break;
    }
    case "fork-compare":
    case "fork-text": {
      const pair = holdout ? upload() : capture(range(27, 40));
      if (holdout) text(range(12, 21));
      const newer = holdout ? capture(range(18, 27)) : upload();
      text(range(3, 6));
      const targets = family === "fork-compare" ? [pair[0], newer[1]] : [];
      text(1, targets, true); // same observable request at the fork
      text(range(12, 20), targets);
      if (holdout) {
        text(range(5, 10));
        text(range(5, 9), targets);
      }
      text(range(17, 29));
      break;
    }
    case "short": {
      if (holdout) text(range(1, 3));
      const single = add("upload", 1)[0];
      if (holdout) capture(range(2, 5));
      text(range(0, 3));
      if (seed % 2) text(1, [single]);
      break;
    }
  }
  return steps;
}

export function workloads(split: "dev" | "holdout"): Workload[] {
  const seeds = split === "dev" ? [137, 608, 971, 1250] : [2086, 2419, 3510, 4091];
  return families.flatMap(family => seeds.map(seed => ({
    name: `${split}-${family}-${seed}`, family, seed, steps: scenario(family, seed, split === "holdout"),
  })));
}
