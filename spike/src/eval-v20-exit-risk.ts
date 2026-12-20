// Fixed before generating the new cases. Research limits in the ledger's
// relative cost units. Neither predictions of user behavior nor provider rates.
import type { ExitQuote } from "./eval-v20-text-exit.ts";

export function boundedExit(q: ExitQuote, replacementMayBeCold = false) {
  const premium = (replacementMayBeCold ? q.cold : q.warm) - q.now;
  // If the current tool result is the end, cap the change at 6% of the
  // already committed task cost and 12,000 units (600 ordinary input tokens).
  // A single later text turn must cover the premium twice. No credit for
  // possible future tools, responses, compaction, saved images or re-fetches.
  return premium <= 12000 && 100 * premium <= 6 * (q.spent + q.now) && 2 * premium <= q.deferred;
}
