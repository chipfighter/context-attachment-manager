// Price a replay decision at the point where both versions of the effective input
// are available. No history, permissions or pricing defaults live here.
// A group is atomic (one upload message or a whole tool batch). Only offer
// groups that are still visible, recoverable and allowed in BOTH forms.
export type RetentionGroup = {
  id: number;
  start: number; // first changing token in the keep version
  savedTokens: number;
  savedBytes: number; // decoded body, never estimated from token counts
  // Expected extra tool round trips over the forecast window. Charge one
  // shared prefix read per round trip, plus new input and output.
  recall: { probability: number; calls: number; input: number; output: number };
};

type Prices = { fresh: number; cached: number; output: number };
export type RetentionFrame = {
  input: number; reusable: number; bytes: number; output: number;
  // The next request counts as one. No lookahead into the test trajectory.
  horizon: number;
  prices: Prices;
  wholeTier?: { above: number; prices: Prices };
  maxInput?: number; maxBytes?: number;
  groups: readonly RetentionGroup[];
};

// Never treat an unpriced, malformed or unmeasured path as free.
const amount = (x: number) => Number.isFinite(x) && x >= 0;
const pricesOk = (p: Prices) => [p.fresh,p.cached,p.output].every(amount) && p.fresh >= p.cached;
export function planRetention(frame: RetentionFrame) {
  const { input, reusable, bytes, horizon, groups, prices, wholeTier, output } = frame;
  const reject = (reason: "invalid" | "infeasible") => ({ reason, omit: [] as number[], estimate: null });
  if (![input,reusable,bytes,output].every(n => Number.isSafeInteger(n) && n >= 0) ||
    reusable > input || !amount(horizon) || horizon < 1 || !pricesOk(prices) ||
    (wholeTier && (!amount(wholeTier.above) || !pricesOk(wholeTier.prices))) ||
    (frame.maxInput !== undefined && !amount(frame.maxInput)) ||
    (frame.maxBytes !== undefined && !amount(frame.maxBytes))) return reject("invalid");
  const ids = new Set<number>();
  let last = input, remaining = bytes;
  for (let i=groups.length-1; i>=0; i--) {
    const g = groups[i], r = g.recall;
    if (![g.id,g.start,g.savedTokens,g.savedBytes].every(Number.isSafeInteger) || g.id < 0 ||
      ids.has(g.id) || g.start < 0 || g.start >= last || g.start + g.savedTokens > last ||
      ![r.probability,r.input,r.output,r.calls].every(amount) || r.probability > 1 ||
      (r.probability > 0 && r.calls < 1)) return reject("invalid");
    last = g.start;
    remaining -= Math.max(0,g.savedBytes);
    ids.add(g.id);
  }
  if (remaining < 0) return reject("invalid");
  const fits = (tokens: number, size: number) => tokens <= (frame.maxInput ?? Infinity) && size <= (frame.maxBytes ?? Infinity);
  const rate = (n: number) => wholeTier && n > wholeTier.above ? wholeTier.prices : prices;
  const cost = (n: number, hits: number, out: number) => {
    const p = rate(n);
    return (n-hits)*p.fresh + hits*p.cached + out*p.output;
  };
  const baseline = cost(input,reusable,output);
  const keep = baseline + (horizon-1)*input*rate(input).cached;
  const forced = !fits(input,bytes);
  if (!Number.isFinite(keep)) return reject("invalid");
  let best = forced ? Infinity : keep, at = 0;
  let picked: readonly RetentionGroup[] = [];
  let estimate = { saved: 0, immediate: 0, future: 0, recall: 0, lostHits: 0, input, bytes };
  // Scan suffixes newest first. A changed prefix is paid for once even if
  // several groups share it. Ties prefer keeping more originals. Protected
  // items between the groups remain in the input and in the rewrite cost.
  // With a fixed first difference the remaining groups need not include
  // frequently consulted originals. Check that alternative too. Separate
  // dimensions matter for a small image whose placeholder is larger.
  const quote = ({recall:r}: RetentionGroup) =>
    r.probability * (cost(input+r.input,input,r.output) + (r.calls-1)*cost(input,input,0));
  const useful=groups.filter(g=>g.savedTokens>0 || g.savedBytes>0);
  const marginal=prices.fresh+(horizon-1)*prices.cached;
  const candidates=[useful, useful.filter(g=>g.savedTokens*marginal>quote(g))];
  if (frame.maxBytes!==undefined) candidates.push(useful.filter(g=>g.savedBytes>0));
  if (frame.maxInput!==undefined) candidates.push(useful.filter(g=>g.savedTokens>0));
  // For opposing constraints (one tiny image shrinks in bytes but grows
  // in tokens), the simple frontiers may have no feasible suffix. Bound
  // the exact fallback to small instances and to an otherwise blocked
  // request. "infeasible" for larger sets refers only to scanned options.
  function* options() {
    yield* candidates;
    if (!Number.isFinite(best) && useful.length <= 12 &&
        useful.some(g=>g.savedTokens<0 || g.savedBytes<0)) {
      for (let mask=1; mask<(1<<useful.length); mask++)
        yield useful.filter((_,i)=>mask & (1<<i));
    }
  }
  for (const list of options()) {
    let tokens = input, size = bytes, recall = 0;
    for (let i=list.length-1; i>=0; i--) {
      const g=list[i];
      tokens -= g.savedTokens;
      size -= g.savedBytes;
      if (!Number.isSafeInteger(tokens) || !Number.isSafeInteger(size)) return reject("invalid");
      // Multiple groups may share a real call. Charge them separately for
      // this estimate only. Replay accounting uses actual batches.
      recall += quote(g);
      if (!Number.isFinite(recall)) return reject("invalid");
      if (!fits(tokens,size)) continue;
      const hits = Math.min(reusable,g.start);
      const now = cost(tokens,hits,output);
      const later = (horizon-1)*tokens*rate(tokens).cached;
      const price = now + later + recall;
      if (price < best || (price===best && list.length-i<picked.length-at)) {
        best = price;
        at = i;
        picked = list;
        estimate = { saved: keep-best, immediate: baseline-now,
          future: (horizon-1)*input*rate(input).cached-later, recall,
          lostHits: reusable-hits, input: tokens, bytes: size };
      }
    }
  }
  if (!Number.isFinite(best)) return reject("infeasible");
  return { reason: forced ? "capacity" : picked.length===0 ? "keep" : "cost",
    omit: picked.slice(at).map(g=>g.id), estimate } as const;
}
