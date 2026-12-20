// Synthetic histories only. No adapter, network, model or real price table.
import assert from "node:assert/strict";
import { ledger, type LedgerEvent, type Rates } from "./eval-v20-ledger.ts";
import { planRetention, type RetentionFrame } from "../../plugin/src/core/retention.ts";
import { BATCH_IN_TURN, KEEP_IN_TURN } from "../../plugin/src/core/session.ts";

export type Policy = "native" | "adaptive" | "keep" | "v019" | "early" | "delay" | "five" | "compact" | "pressure" | "sync";
export type Step = {
  text: number;
  images?: number; // one atomic group, identified by the step it arrived in
  imageTokens?: number;
  guard?: "safe" | "active" | "fixed" | "manual" | "incomplete" | "unrecoverable";
  look?: number[]; // one target per specified group, in order
};
export type Scene = {
  steps: Step[];
  screenshots?: boolean; // one tool group per action in the same turn
  pressure?: number;
  fixedCalls?: boolean;
  compact?: { at?: number[]; interrupt?: number; limit?: number; raw?: boolean; keep: number };
  context?: number;
  bytes?: number;
  incremental?: boolean;
  retryAt?: number;
  coldAt?: number;
  edit?: { at: number; position: "before" | "after"; basis: "saved" | "temporary" | "unknown" | "unreconstructed" };
  rates?: Rates;
  forecast?: { horizon: number; probability: number; calls?: number };
};

// Hypothetical units per token. Every uncached token is assumed written.
export const flat: Rates = { version: 1, base: { plain: 8, write: 8, cached: 1, output: 32 } };

// Two experimental priors. A run counts requests, not pictures. Never
// infer that a retained picture was unused just because it wasn't fetched.
export function forecastFromPast(past: readonly Pick<Step,"images">[], earlierFetches: number, textRun = true) {
  let run = 0;
  const visual=!!past.at(-1)?.images;
  if(visual || textRun) for (let i=past.length-1; i>=0 && !!past[i].images===visual; i--) run++;
  return { horizon: Math.min(30, 3+run), probability: earlierFetches ? 0.5 : 0.2 };
}
type Part = { kind: NonNullable<LedgerEvent["reason"]>; id: string; tokens: number };
const part = (kind: Part["kind"], id: string, tokens: number): Part => ({ kind, id, tokens });
const size = (parts: Part[]) => parts.reduce((sum, p) => sum + p.tokens, 0);
const bytes = (parts: Part[]) => Buffer.byteLength(JSON.stringify(parts.map(p =>
  [p.kind, p.id, "x".repeat(p.tokens * (p.kind === "image" || p.kind === "copy" ? 16 : 3))])));

function prefix(prev: Part[], next: Part[]) {
  let i = 0;
  while (i < prev.length && i < next.length && prev[i].kind === next[i].kind &&
    prev[i].id === next[i].id && prev[i].tokens === next[i].tokens) i++;
  return i;
}

// Indexes include tools, instructions, labels and all pre-existing changes.
export function canSync(prev: Part[], required: Part[], extra: Part[], target: number, durable: boolean) {
  const first = prefix(prev, required);
  return durable && first < prev.length && first < target && prefix(prev, extra) === first;
}

export function simulate(scene: Scene, policy: Policy) {
  const { steps, compact, edit } = scene;
  const events: LedgerEvent[] = [];
  const removed = new Set<number>();
  const changes: { step: number; groups: number[]; forced: boolean }[] = [];
  const decisions: { step: number; decision: ReturnType<typeof planRetention>; deferred: boolean }[] = [];
  const fetched = new Map<number, number[]>();
  let prev: Part[] = [], start = 0, snapshot = -1;
  let failure: "context" | "bytes" | null = null;

  // Summarize old text, preserve group identity and keep the selected suffix.
  function history(end: number, omit: Set<number>, raw = false) {
    const changed = edit && end >= edit.at && (end === edit.at || edit.basis !== "temporary");
    const out = [part("tools", "catalog", 100),
      part("instruction", changed && edit.position === "before" ? "new" : "old", 100)];
    if (snapshot >= 0) out.push(part("summary", String(snapshot), 80));
    for (let i = 0; i <= end; i++) {
      const { images, text } = steps[i];
      if (images) {
        const hidden = !raw && omit.has(i);
        out.push(part("text", "label" + i, 10),
          part(hidden ? "placeholder" : "image", String(i), images * (hidden ? 20 : steps[i].imageTokens ?? 1000)));
      }
      if (i < start) continue;
      out.push(part("text", changed && edit.position === "after" && !i ? "updated" : String(i), text));
      const recall = fetched.get(i);
      if (recall) {
        const visible = i === end || scene.screenshots;
        out.push(part("text", "call" + i, 16),
          part(visible ? "copy" : "placeholder", "result" + recall.join("-"),
            recall.reduce((n, id) => n + (visible ? steps[id].imageTokens ?? 1000 : 20), 0)));
      }
    }
    return out;
  }

  function wire(parts: Part[], full = false) {
    return bytes(scene.incremental && !full && prefix(prev, parts) === prev.length ? parts.slice(prev.length) : parts);
  }
  function limit(parts: Part[], full = false) {
    if (size(parts) > (scene.context ?? Infinity)) return "context";
    if (scene.bytes != null && wire(parts, full) > scene.bytes) return "bytes";
    return null;
  }
  function send(step: number, parts: Part[], output: number, extra: Partial<LedgerEvent> = {}) {
    failure = limit(parts, extra.retry);
    if (failure) return false; // no synthetic receipt for a blocked send
    const common = prefix(prev, parts);
    const input = size(parts), cached = scene.coldAt === step ? 0 : size(parts.slice(0, common));
    const changed = common < prev.length;
    events.push({
      step, attemptId: String(events.length), source: "estimate", status: "completed",
      input, cached, write: input - cached, output, bytes: wire(parts, extra.retry),
      first: changed ? common : null, reason: changed ? (parts[common] ?? prev[common]).kind : undefined,
      ...extra,
    });
    if (!extra.status || extra.status === "completed") prev = parts;
    return true;
  }

  for (let step = 0; step < steps.length; step++) {
    const current = steps[step];
    const due = compact && step > 0 && (compact.at?.includes(step) ||
      (compact.limit != null && size(history(step - 1, removed, compact.raw)) >= compact.limit));
    if (due) {
      const from = Math.max(start, step - compact.keep);
      const interrupted = step === compact.interrupt;
      const request = [...history(step - 1, removed), part("instruction", "compact", 24)];
      if (!send(step, request, interrupted ? 5 : 80, interrupted ?
        { kind: "compact", status: "incomplete" } :
        { kind: "compact", completedAt: step, retainedFrom: from, retainedTo: step - 1 })) break;
      if (!interrupted) {
        start = from;
        snapshot = step;
      }
    }

    const eligible = steps.slice(0, step).flatMap((s, i) =>
      s.images && s.guard === "safe" && !removed.has(i) ? [i] : []);
    const n = (ids: number[]) => ids.reduce((sum, i) => sum + steps[i].images!, 0);
    // One screenshot per simulated action. The eligible option is a single
    // oldest-first wave. No partial waves, no arbitrary hot-frame skipping.
    const wave = scene.screenshots && (policy==="adaptive" || policy==="v019");
    if(wave) {
      assert.equal(current.images,1);
      const total=n(eligible)+Number(current.guard==="safe");
      const batches=Math.max(0,Math.floor((total-KEEP_IN_TURN)/BATCH_IN_TURN));
      eligible.length=Math.min(eligible.length,batches*BATCH_IN_TURN);
    }
    let drop: number[] = [];
    if (policy === "adaptive" && eligible.length) {
      const keep = history(step,removed);
      const rate = scene.rates ?? flat;
      // This synthetic ledger prices all fresh input as a write.
      const prices = (p: Rates["base"]) => ({fresh:p.write, cached:p.cached, output:p.output});
      const forecast = scene.forecast ?? forecastFromPast(steps.slice(0,step),fetched.size);
      const full = !scene.incremental || prefix(prev,keep)!==prev.length;
      const frame: RetentionFrame = { input:size(keep), bytes:bytes(keep), output:32,
        reusable:size(keep.slice(0,prefix(prev,keep))), maxInput:scene.context, maxBytes:full ? scene.bytes : undefined,
        prices:prices(rate.base), horizon:forecast.horizon,
        wholeTier:rate.above?.mode==="whole" ? {above:rate.above.limit,prices:prices(rate.above.prices)} : undefined,
        groups:[] };
      // The candidate is computed BEFORE consulting the script's visual
      // question. Known old copies and the current first send stay intact.
      const safe = new Set(eligible);
      let position = 0;
      frame.groups = keep.flatMap(p => {
        const start = position, id = Number(p.id);
        position += p.tokens;
        if(p.kind!=="image" || !safe.has(id)) return [];
        const replaced=part("placeholder",p.id,steps[id].images!*20);
        return [{id,start,savedTokens:p.tokens-replaced.tokens,savedBytes:bytes([p])-bytes([replaced]),
          recall:{probability:scene.fixedCalls?0:forecast.probability,
            calls:scene.forecast?.calls ?? 1, input:(steps[id].imageTokens ?? 1000)+16, output:16}}];
      });
      if(wave) {
        const first=frame.groups[0];
        frame.groups=[{...first,
          savedTokens:frame.groups.reduce((s,g)=>s+g.savedTokens,0),
          savedBytes:frame.groups.reduce((s,g)=>s+g.savedBytes,0)}];
      }
      assert.notEqual(rate.above?.mode,"split","use a whole-request rate for the adaptive estimator");
      const decision=planRetention(frame);
      assert.notEqual(decision.reason,"invalid");
      drop=wave && decision.omit.length ? eligible : decision.omit;
      // A cheap append may be viable where a planned replacement isn't.
      const deferred=!!(!full && !limit(keep) && drop.length && limit(history(step,new Set([...removed,...drop])),true));
      if(deferred)drop=[];
      decisions.push({step,decision,deferred});
    } else if (policy === "v019" && scene.screenshots) {
      // v0.19.0, regular 1-image screenshot groups, KEEP_IN_TURN=5, BATCH_IN_TURN=10.
      assert.equal(current.images, 1);
      drop = eligible;
    } else if (policy === "v019" || policy === "early") drop = eligible;
    else if (policy === "delay") drop = eligible.filter(i => step - i >= 2);
    else if (policy === "five") drop = eligible.filter(i => step - i >= 6);
    else if (policy === "compact" && snapshot === step) drop = eligible;
    else if (policy === "pressure" && n(eligible) >= (scene.pressure ?? 20)) drop = eligible;
    else if (policy === "sync" && eligible.length && edit?.at === step) {
      const required = history(step, removed);
      const target = required.findIndex(p => p.kind === "image" && p.id === String(eligible[0]));
      const extra = history(step, new Set([...removed, ...eligible]));
      if (canSync(prev, required, extra, target, edit.basis === "saved")) drop = eligible;
    }

    const overflow = !!limit(history(step, new Set([...removed, ...drop])));
    if (overflow && policy !== "native" && policy !== "adaptive") drop = eligible;
    const forced = overflow || (policy==="adaptive" && decisions.at(-1)?.step===step && decisions.at(-1)?.decision.reason==="capacity");
    for (const i of drop) removed.add(i);
    const parts = history(step, removed);
    const look = current.look?.filter(i => scene.fixedCalls || removed.has(i)) ?? [];
    const output = look.length ? 16 : 32;
    if (scene.retryAt === step && !send(step, parts, 0, { status: "failed" })) break;
    if (!send(step, parts, output, { retry: scene.retryAt === step })) break;
    if (drop.length) changes.push({ step, groups: drop, forced });
    if (look.length) {
      assert.ok(look.every(i => i < step && steps[i].images && steps[i].guard === "safe"));
      fetched.set(step, look);
      if (!send(step, history(step, removed), 32, { kind: "recall" })) break;
    }
  }
  return { policy, failure, changes, decisions, fetched: [...fetched], ...ledger(events, scene.rates ?? flat) };
}

// Compare at task-step boundaries. A step may include a compaction, a retry
// or a recall that only one arm required. Never zip responses by array index.
export function compare(scene: Scene, policy: Policy, reference: Policy = "keep") {
  const a = simulate(scene, reference), b = simulate(scene, policy);
  const complete = !a.failure && !b.failure;
  let cumulative = 0;
  const deltas = complete ? scene.steps.map((_, step) => {
    const at = (run: typeof a) => run.rows.filter(r => r.step === step);
    const cost = (run: typeof a) => at(run).reduce((sum, r) => sum + r.cost!, 0);
    const delta = cost(b) - cost(a);
    cumulative += delta;
    return { step, delta, cumulative, differs: JSON.stringify(at(a)) !== JSON.stringify(at(b)) };
  }) : [];
  const first = deltas.find(d => d.differs) ?? null;
  const payback = deltas.find(d => d.cumulative < 0)?.step ?? null;
  const final = complete ? b.total.cost! - a.total.cost! : null;
  if (complete) assert.equal(cumulative, final);
  return { a, b, deltas, first, payback, final };
}
