// Keep word boundaries for identifiers and numbers. Japanese has no required
// spaces, so index adjacent characters and retain single-character lookups.
const japanese = /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ー]+)/u;
function terms(text: string, query: boolean) {
  const result: string[] = [];
  const parts = text.normalize("NFKC").toLowerCase().split(japanese);
  for (const [i, part] of parts.entries()) {
    if (i % 2 === 0) {
      for (const word of part.matchAll(/[\p{L}\p{N}]+/gu)) result.push(word[0]);
      continue;
    }
    const chars = [...part];
    for (const [j, char] of chars.entries()) {
      if (!query || chars.length === 1) result.push(char);
      if (j) result.push(chars[j - 1] + char);
    }
  }
  return result;
}

export function buildFullText(rows: readonly { id: string; text: string }[]) {
  const postings = new Map<string, Map<string, number>>();
  const lengths = new Map<string, number>();
  let total = 0;
  for (const { id, text } of rows) {
    const tokens = terms(text, false);
    lengths.set(id, tokens.length);
    total += tokens.length;
    for (const token of tokens) {
      const hits = postings.get(token) ?? new Map<string, number>();
      hits.set(id, (hits.get(id) ?? 0) + 1);
      postings.set(token, hits);
    }
  }
  const average = total / rows.length || 1;
  return (query: string, allowed: ReadonlySet<string>) => {
    const scores = new Map<string, number>();
    // BM25 with positive IDF, k1 = 1.2 and b = 0.75.
    for (const term of new Set(terms(query, true))) {
      const hits = postings.get(term);
      if (!hits) continue;
      const idf = Math.log1p((rows.length - hits.size + 0.5) / (hits.size + 0.5));
      for (const [id, tf] of hits) {
        if (!allowed.has(id)) continue;
        const length = lengths.get(id)! / average;
        const weight = (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * length));
        scores.set(id, (scores.get(id) ?? 0) + idf * weight);
      }
    }
    return scores;
  };
}
