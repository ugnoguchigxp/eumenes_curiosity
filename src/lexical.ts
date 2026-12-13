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

export type LexicalRow = { id: string; text: string };
export type LexicalIndex = {
  search(query: string, allowed: ReadonlySet<string>): Map<string, number>;
  update(
    removedIds: ReadonlySet<string>,
    upsertRows: readonly LexicalRow[],
    nextRows: readonly LexicalRow[],
  ): LexicalIndex;
};

type LexicalState = {
  postings: Map<string, Map<string, number>>;
  lengths: Map<string, number>;
  docTerms: Map<string, string[]>;
};

function buildState(rows: readonly LexicalRow[]): LexicalState {
  const postings = new Map<string, Map<string, number>>();
  const lengths = new Map<string, number>();
  const docTerms = new Map<string, string[]>();
  for (const { id, text } of rows) {
    const tokens = terms(text, false);
    lengths.set(id, tokens.length);
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const token of tokens) {
      if (!seen.has(token)) {
        seen.add(token);
        unique.push(token);
      }
      const hits = postings.get(token) ?? new Map<string, number>();
      hits.set(id, (hits.get(id) ?? 0) + 1);
      postings.set(token, hits);
    }
    docTerms.set(id, unique);
  }
  return { postings, lengths, docTerms };
}

function searchState(
  { postings, lengths }: LexicalState,
  query: string,
  allowed: ReadonlySet<string>,
) {
  const scores = new Map<string, number>();
  let total = 0;
  let docCount = 0;
  for (const id of allowed) {
    const len = lengths.get(id);
    if (len !== undefined) {
      total += len;
      docCount++;
    }
  }
  if (!docCount) return scores;
  const average = total / docCount || 1;
  // BM25 with positive IDF, k1 = 1.2 and b = 0.75 computed strictly over `allowed`.
  for (const term of new Set(terms(query, true))) {
    const hits = postings.get(term);
    if (!hits) continue;
    let df = 0;
    for (const id of hits.keys()) if (allowed.has(id)) df++;
    if (!df) continue;
    const idf = Math.log1p((docCount - df + 0.5) / (df + 0.5));
    for (const [id, tf] of hits) {
      if (!allowed.has(id)) continue;
      const length = lengths.get(id)! / average;
      const weight = (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * length));
      scores.set(id, (scores.get(id) ?? 0) + idf * weight);
    }
  }
  return scores;
}

function fromState(initialRows: readonly LexicalRow[], initialState?: LexicalState): LexicalIndex {
  let state = initialState;
  const ensure = () => (state ??= buildState(initialRows));
  return {
    search: (query, allowed) => searchState(ensure(), query, allowed),
    update(removedIds, upsertRows, nextRows) {
      if (!state) return fromState(nextRows);
      if (!removedIds.size && !upsertRows.length) return fromState(nextRows, state);
      const postings = new Map(state.postings);
      const lengths = new Map(state.lengths);
      const docTerms = new Map(state.docTerms);
      const cloned = new Set<string>();
      const detach = (id: string) => {
        const prev = docTerms.get(id);
        if (!prev) return;
        for (const term of prev) {
          let hits = postings.get(term);
          if (!hits) continue;
          if (!cloned.has(term)) {
            hits = new Map(hits);
            postings.set(term, hits);
            cloned.add(term);
          }
          hits.delete(id);
          if (!hits.size) postings.delete(term);
        }
        docTerms.delete(id);
        lengths.delete(id);
      };
      for (const id of removedIds) detach(id);
      for (const { id, text } of upsertRows) {
        detach(id);
        const tokens = terms(text, false);
        lengths.set(id, tokens.length);
        const unique: string[] = [];
        const seen = new Set<string>();
        for (const token of tokens) {
          if (!seen.has(token)) {
            seen.add(token);
            unique.push(token);
          }
          let hits = postings.get(token);
          if (!hits) {
            hits = new Map();
            postings.set(token, hits);
            cloned.add(token);
          } else if (!cloned.has(token)) {
            hits = new Map(hits);
            postings.set(token, hits);
            cloned.add(token);
          }
          hits.set(id, (hits.get(id) ?? 0) + 1);
        }
        docTerms.set(id, unique);
      }
      return fromState(nextRows, { postings, lengths, docTerms });
    },
  };
}

export function createLexicalIndex(rows: readonly LexicalRow[]): LexicalIndex {
  return fromState(rows);
}

export function buildFullText(rows: readonly LexicalRow[]) {
  const index = createLexicalIndex(rows);
  return (query: string, allowed: ReadonlySet<string>) => index.search(query, allowed);
}
