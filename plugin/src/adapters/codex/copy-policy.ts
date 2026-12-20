// Rank only whole, already verified, expired screenshot fetches. The replay
// solver owns eligibility, exact rendering and confirmation. These byte
// estimates omit labels and separators and cannot authorize an omission.
export type CopyCandidate = {
  item: number;
  bytes: number;
  age: number; // subsequent complete screenshot actions
  ids: readonly string[];
};

export function* copyPlans<T extends CopyCandidate>(groups: readonly T[], need: number,
  changedAt = Infinity): Generator<T[]> {
  if (!Number.isSafeInteger(need) || need <= 0) return;
  const valid = groups.filter(g => Number.isSafeInteger(g.item) && g.item >= 0 &&
    Number.isSafeInteger(g.bytes) && g.bytes > 0 && Number.isSafeInteger(g.age) && g.age > 0 &&
    g.ids.length && g.ids.every(id => /^IMG-\d{3,}$/.test(id)));
  const latest = new Map<string, number>();
  for (const g of valid) for (const id of g.ids) latest.set(id, Math.max(g.item, latest.get(id) ?? -1));

  // Prefer redundant copies, then avoid moving an existing rewrite earlier.
  // Within that suffix prefer fewer lost originals per useful byte, then
  // older fetches. A later copy only helps if its group survives the plan.
  const ranked = valid.map(g => ({
    g, loss: g.ids.filter(id => latest.get(id) === g.item).length,
    rewind: Math.max(0, changedAt - g.item),
  }));
  ranked.sort((a,b) => Number(!!a.loss) - Number(!!b.loss) ||
    (changedAt === Infinity ? b.g.item - a.g.item : a.rewind - b.rewind) ||
    a.loss / Math.min(need,a.g.bytes) - b.loss / Math.min(need,b.g.bytes) ||
    b.g.age - a.g.age || b.g.bytes - a.g.bytes || a.g.item - b.g.item);

  // Stop at the first precise fit. If the estimate was optimistic (or
  // unknown), bound trial renders even on long histories of small copies.
  let bytes = 0;
  const drop: T[] = [];
  for (const {g} of ranked) {
    bytes += g.bytes;
    drop.push(g);
    if (bytes >= need || drop.length === ranked.length) {
      yield drop.slice();
      need = bytes * 2;
    }
  }
}
