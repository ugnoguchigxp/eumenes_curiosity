import { compare } from "./identity.js";
import { propositionId } from "./graph/model.js";
import type { Answer, Graph, Proposition, Status } from "./graph/types.js";
import { buildFullText } from "./lexical.js";
import { createVectorSearch, type Embed } from "./semantic.js";
export { createRuriEmbedder, type Embed, type EmbeddingBatch } from "./semantic.js";

export type SearchMode = "fulltext" | "embedding" | "hybrid";
export type SearchQuery = {
  mode: SearchMode;
  text: string;
  statuses?: readonly Status[];
  limit?: number;
  /** Restricts the vector list before fusion. */
  minSimilarity?: number;
};
export type SearchDocument = Pick<Proposition, "id" | "target" | "answers" | "status">;
export type SearchRank = { rank: number; score: number };
export type SearchHit = SearchDocument & {
  score: number;
  label?: string;
  fulltext?: SearchRank;
  embedding?: SearchRank;
};
export type SearchResult = Pick<Graph, "revision" | "coverage"> & {
  mode: SearchMode;
  hits: SearchHit[];
};
export type SearchIndex = {
  search(query: SearchQuery, embed?: Embed): Promise<SearchResult>;
};

function copy({ id, target, answers, status }: SearchDocument): SearchDocument {
  return { id, target: { ...target }, answers: answers.map((value) => ({ ...value })), status };
}
function answerText(a: Answer) {
  if (a.kind === "entity") return a.entityId;
  return String(a.value);
}
function describe({ target: t, answers }: SearchDocument, label?: string) {
  const fields = [
    t.subject,
    t.predicate,
    t.object,
    // Conditional relationships hold a serialized, scope-qualified ID here.
    // Their readable prerequisites are separate nodes in the graph.
    t.object ? undefined : t.condition,
    t.period,
    ...answers.map(answerText),
    t.unit,
  ]
    .filter(Boolean)
    .join(" ");
  // A display sentence and machine identifiers are separate parts of a passage.
  if (!label) return fields;
  return label + (/[。！？.!?]$/u.test(label) ? " " : "。") + fields;
}

const descending = (a: { id: string; score: number }, b: { id: string; score: number }) =>
  b.score - a.score || compare(a.id, b.id);
function ranked(scores: Map<string, number>) {
  const order = Array.from(scores, ([id, score]) => ({ id, score })).sort(descending);
  let rank = 0;
  return new Map(
    order.map(({ id, score }, i) => {
      if (i === 0 || order[i - 1]!.score !== score) rank = i + 1;
      return [id, { rank, score }] as const;
    }),
  );
}
const reciprocal = (item?: SearchRank) => (item ? 1 / (60 + item.rank) : 0);

function validate({ text, mode, statuses, limit = 10, minSimilarity = -1 }: SearchQuery) {
  if (
    typeof text !== "string" ||
    !text.trim() ||
    !["fulltext", "embedding", "hybrid"].includes(mode) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !Number.isFinite(minSimilarity) ||
    minSimilarity < -1 ||
    minSimilarity > 1 ||
    (statuses !== undefined &&
      (!Array.isArray(statuses) ||
        statuses.some((s) => !["open", "tentative", "settled", "disputed"].includes(s))))
  )
    throw new Error("invalid_search_query");
}

/** Rebuild on graph, scope, permission or description changes. No history or proof text is indexed. */
export function createSearchIndex(
  graph: Graph,
  label?: (node: SearchDocument) => string | undefined,
): SearchIndex {
  const { revision, coverage } = graph;
  const nodes = coverage === "complete" || coverage === "partial" ? graph.nodes : [];
  const seen = new Set<string>();
  const rows = nodes.map((node) => {
    if (seen.has(node.id) || node.id !== propositionId(graph.scope, node.target))
      throw new Error("invalid_search_document");
    seen.add(node.id);
    const doc = copy(node);
    const title = label?.(copy(doc))?.trim();
    return { id: doc.id, doc, title, text: describe(doc, title) };
  });
  let lexical: ReturnType<typeof buildFullText> | undefined;
  const semantic = createVectorSearch();
  return {
    async search(query, embed) {
      validate(query);
      const { mode, limit = 10, minSimilarity = -1, statuses } = query;
      const text = query.text.trim();
      const hits: SearchHit[] = [];
      const eligible = statuses
        ? rows.filter(({ doc }) => statuses.includes(doc.status))
        : rows;
      if (!eligible.length) return { revision, coverage, mode, hits };
      if (mode !== "fulltext" && !embed) throw new Error("embedding_unavailable");
      const words =
        mode === "embedding"
          ? new Map<string, SearchRank>()
          : ranked(
              (lexical ??= buildFullText(rows))(text, new Set(eligible.map(({ id }) => id))),
            );
      const vectors =
        mode === "fulltext"
          ? new Map<string, SearchRank>()
          : ranked(await semantic(text, eligible, embed!, minSimilarity));
      for (const { id, doc, title } of eligible) {
        const fulltext = words.get(id);
        const embedding = vectors.get(id);
        if (!fulltext && !embedding) continue;
        const score =
          mode === "hybrid"
            ? reciprocal(fulltext) + reciprocal(embedding)
            : (fulltext ?? embedding)!.score;
        hits.push({
          ...copy(doc),
          ...(title && { label: title }),
          score,
          ...(fulltext && { fulltext }),
          ...(embedding && { embedding }),
        });
      }
      return { revision, coverage, mode, hits: hits.sort(descending).slice(0, limit) };
    },
  };
}
