// Benchmark the same snapshot filter and sanitized rows as production.
import type { IndexedImage, ThreadIndex } from "../../plugin/src/adapters/codex/thread-index.ts";
import { shownNotes } from "../../plugin/src/adapters/codex/engine.ts";
import { screenshotGroups } from "../../plugin/src/adapters/codex/screenshot-groups.ts";
import { codexManifest } from "../../plugin/src/adapters/protocols/openai-responses/rewrite.ts";
export { screenshotGroups };

export function groupedManifest(index: ThreadIndex, listed: IndexedImage[], lang: "en" | "zh", pinned?: ReadonlySet<string>) {
  if (!listed.length) return { original: "", grouped: "", groups: [] };
  const described = listed.map(i => ({ ...i, notes: shownNotes(index, i) }));
  const original = codexManifest(described, lang).text;
  const allowed = new Set(listed.map(i => i.id));
  if (allowed.size !== listed.length || listed.some(i => index.byKey.get(i.key) !== i))
    return { original, grouped: original, groups: [] };
  const candidates = screenshotGroups(index, allowed, pinned).map(group => group.map(i => i.id));
  const { text, used } = codexManifest(described, lang, candidates);
  const lookup = new Map(listed.map(i => [i.id, i]));
  return { original, grouped: text, groups: used.map(ids => ids.map(id => lookup.get(id)!)) };
}
