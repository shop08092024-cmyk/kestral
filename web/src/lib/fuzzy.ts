/**
 * Tiny fuzzy scorer: exact > prefix > substring > subsequence (with gap penalties).
 * Returns -1 when the query does not match.
 */
export function fuzzyScore(query: string, target: string): number {
  const q = query.toLowerCase().replace(/[\s/_-]/g, '');
  const t = target.toLowerCase();
  if (!q) return 0;
  const tc = t.replace(/[\s/_-]/g, '');
  if (tc === q) return 1000;
  if (tc.startsWith(q)) return 800 - (tc.length - q.length);
  const idx = tc.indexOf(q);
  if (idx >= 0) return 600 - idx * 2 - (tc.length - q.length) * 0.5;
  // subsequence
  let score = 300;
  let ti = 0;
  let last = -1;
  for (const ch of q) {
    const found = tc.indexOf(ch, ti);
    if (found === -1) return -1;
    if (last >= 0) score -= (found - last - 1) * 4;
    last = found;
    ti = found + 1;
  }
  return Math.max(1, score - (tc.length - q.length));
}

export function fuzzyFilter<T>(items: T[], query: string, keys: ((item: T) => string)[], limit = 100): T[] {
  if (!query.trim()) return items.slice(0, limit);
  const scored: { item: T; score: number }[] = [];
  for (const item of items) {
    let best = -1;
    keys.forEach((k, i) => {
      const s = fuzzyScore(query, k(item));
      // primary key (symbol) weighs more than description
      if (s >= 0) best = Math.max(best, i === 0 ? s : s * 0.6);
    });
    if (best >= 0) scored.push({ item, score: best });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.item);
}
