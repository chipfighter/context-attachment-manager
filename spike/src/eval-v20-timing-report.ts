import { compare, flat, type Policy, type Scene, type Step } from "./eval-v20-timing.ts";

export function single(text = 300, followUps = 9, look: number[] = []): Step[] {
  return [{ images: 1, guard: "safe", text }, ...Array.from({ length: followUps }, (_, i) =>
    ({ text: 200, look: look.includes(i + 1) ? [0] : [] }))];
}

export function groups(count: number, images: number): Step[] {
  return Array.from({ length: count }, () => ({ text: 200, images, guard: "safe" }));
}

function matrix() {
  const pairs: { name: string; scene: Scene; policy: Policy; reference?: Policy }[] = [];
  const steps = single();
  for (const [text, length] of [[300, 0], [300, 1], [300, 6], [300, 9], [3000, 9], [30000, 9]]) {
    for (const policy of ["v019", "early", "delay", "five", "compact"] as const)
      pairs.push({ name: "single-" + text + "-" + length, scene: { steps: single(text, length) }, policy });
  }
  for (const look of [[2], [9], [8, 9]]) for (const fixedCalls of [true, false])
    pairs.push({ name: (fixedCalls ? "fixed-" : "need-") + look.join("-"),
      scene: { steps: single(300, 9, look), fixedCalls }, policy: "early" });
  for (const policy of ["early", "delay", "five", "compact"] as const)
    pairs.push({ name: "same-boundary", scene: { steps, compact: { at: [6], keep: 1 } }, policy });
  for (const limit of [2400, 2800, 5000]) for (const raw of [true, false])
    pairs.push({ name: (raw ? "raw-" : "outbound-") + limit, policy: "early",
      scene: { steps: single(300, 14), compact: { limit, raw, keep: 1 } } });
  const orders = groups(5, 10);
  for (const pressure of [10, 20]) for (const retryAt of [undefined, 3])
    pairs.push({ name: "orders-" + pressure + (retryAt ? "-retry" : ""), policy: "pressure", reference: "v019",
      scene: { steps: [...orders, { text: 200, look: [3, 0] }], pressure, retryAt, incremental: true } });
  for (const position of ["before", "after"] as const)
    for (const basis of ["saved", "temporary", "unknown", "unreconstructed"] as const)
      pairs.push({ name: position + "-" + basis, policy: "sync",
        scene: { steps: [...orders, { text: 200, look: [3, 0] }], edit: { at: 4, position, basis } } });
  pairs.push(
    { name: "standalone", policy: "pressure",
      scene: { steps: [...orders, { text: 200, look: [3, 0] }], pressure: 40 } },
    { name: "screenshots", policy: "v019", scene: { steps: groups(30, 1), screenshots: true } },
    { name: "interrupted", policy: "compact", scene: { steps, compact: { at: [3, 6], interrupt: 3, keep: 1 } } },
    { name: "context", policy: "early", scene: { steps: single(300, 1), context: 1650 } },
    { name: "wire", policy: "early", scene: { steps, bytes: 18000 } },
    { name: "blocked", policy: "early", scene: { steps: groups(1, 10), context: 5000 } },
    { name: "tier", policy: "early", scene: { steps, rates: { version: 2, base: flat.base,
      above: { limit: 1709, mode: "whole", prices: { plain: 16, cached: 2, write: 16, output: 48 } } } } },
  );
  return pairs;
}

if (import.meta.main) {
  const brief = (run: ReturnType<typeof compare>["a"]) => ({
    policy: run.policy, failure: run.failure, changes: run.changes, fetched: run.fetched, total: run.total,
    compactAt: run.rows.filter(r => r.kind === "compact").map(r => r.step),
  });
  console.log(JSON.stringify(matrix().map(({ name, scene, policy, reference }) => {
    const pair = compare(scene, policy, reference);
    if (process.argv.includes("--full")) return { name, scene, ...pair };
    return { name, a: brief(pair.a), b: brief(pair.b), first: pair.first, payback: pair.payback, final: pair.final };
  }), null, 2));
}
