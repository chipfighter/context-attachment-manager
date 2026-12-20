import { replayCapacity, type CapacityScene } from "./eval-v20-capacity.ts";

const KiB = 1024, MiB = 1024 * KiB;
const common = { groups: Array<number>(16).fill(1), encoded: 178 * KiB };
export const cases: CapacityScene[] = [
  { ...common, name: "http" },
  { ...common, name: "early-limit", encoded: 130 * KiB },
  { ...common, name: "decoded-limit", encoded: MiB, decoded: 240 * KiB },
  { ...common, name: "proxy-limit", encoded: MiB, ingress: 240 * KiB },
  { ...common, name: "pinned", mode: "pinned" },
  { ...common, name: "manual", mode: "manual" },
  { ...common, name: "disabled", mode: "disabled" },
  { ...common, name: "one-group", groups: [15] },
  { ...common, name: "small", side: 8, groups: [1, 1] },
  { ...common, name: "ws", ws: true },
  { ...common, name: "ws-drop", ws: true, disconnectAt: 16 },
  { ...common, name: "ws-tight", ws: true, encoded: 48 * KiB },
];
const large: CapacityScene = { name: "streaming", groups: [5, 5, 5, 5], side: 512, encoded: 11 * MiB };

type Run = Awaited<ReturnType<typeof replayCapacity>>;
function brief({ complete, failure, answers, rows }: Run) {
  return { complete, failure, answers: answers.length,
    peakEncoded: Math.max(...rows.map(r => r.upstream?.encoded ?? 0)),
    reconnects: rows.filter(r => r.kind === "reconnect").map(r => r.step),
    last: rows.at(-1) };
}

export async function pair(scene: CapacityScene) {
  const native = await replayCapacity(scene, false);
  const cam = await replayCapacity(scene, true);
  const completed = native.complete && cam.complete;
  return { scene, native, cam,
    samePixelAnswers: completed ? JSON.stringify(native.answers) === JSON.stringify(cam.answers) : null,
    costComparison: completed ? "unmeasured" : "incomplete" };
}

if (import.meta.main) {
  process.env.CAM_LANG = "zh";
  const { buildOf } = await import("../../plugin/src/engine.ts");
  const build = buildOf();
  const results = [];
  for (const scene of process.argv.includes("--large") ? [large] : cases) {
    const result = await pair(scene);
    results.push(process.argv.includes("--full") ? result :
      { ...result, native: brief(result.native), cam: brief(result.cam) });
  }
  console.log(JSON.stringify({ simulation: "per-request byte limits; synthetic RGB answers; no model or network",
    node: process.version, build, results }, null, 2));
}
