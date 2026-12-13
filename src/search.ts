import { compare } from "./shared.js";
import { named, propositionId, sameScope, validTarget } from "./graph/model.js";
import type { Answer, Graph, GraphRevision, Proposition, Status } from "./graph/types.js";
import { createLexicalIndex, type LexicalIndex } from "./lexical.js";
import { createVectorSearch, type Embed, type VectorCacheSnapshot } from "./semantic.js";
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
  update(
    next: Graph | GraphRevision,
    label?: (node: SearchDocument) => string | undefined,
  ): SearchIndex;
};

type IndexedRow = { id: string; doc: SearchDocument; title: string | undefined; text: string };

function copy({ id, target, answers, status }: SearchDocument): SearchDocument {
  return { id, target: { ...target }, answers: answers.map((value) => ({ ...value })), status };
}
function answerText(a: Answer) {
  if (a.kind === "entity") return a.entityId;
  return String(a.value);
}
function describe({ target: t, answers }: SearchDocument, label?: string) {
  const isRelationCondition =
    typeof t.condition === "string" && t.condition.startsWith('["[\\"proposition\\",');
  const fields = [
    t.subject,
    t.predicate,
    t.object,
    // Conditional relationships hold a serialized, scope-qualified ID here.
    // Their readable prerequisites are separate nodes in the graph.
    isRelationCondition ? undefined : t.condition,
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

function buildRows(
  graph: Graph,
  label?: (node: SearchDocument) => string | undefined,
): IndexedRow[] {
  if (
    !graph ||
    typeof graph !== "object" ||
    !graph.scope ||
    typeof graph.scope !== "object" ||
    !named(graph.scope.principal) ||
    !named(graph.scope.scope) ||
    !["complete", "partial", "denied", "unavailable"].includes(graph.coverage) ||
    !Array.isArray(graph.nodes)
  )
    throw new Error("invalid_search_document");
  const { coverage } = graph;
  const nodes = coverage === "complete" || coverage === "partial" ? graph.nodes : [];
  const seen = new Set<string>();
  return nodes.map((node) => {
    if (
      !node ||
      typeof node !== "object" ||
      !["open", "tentative", "settled", "disputed"].includes(node.status) ||
      !Array.isArray(node.answers) ||
      !validTarget(node.target) ||
      seen.has(node.id) ||
      node.id !== propositionId(graph.scope, node.target)
    )
      throw new Error("invalid_search_document");
    seen.add(node.id);
    const doc = copy(node);
    const title = label?.(copy(doc))?.trim();
    return { id: doc.id, doc, title, text: describe(doc, title) };
  });
}

function createIndexFromState(
  graph: Graph,
  rows: IndexedRow[],
  defaultLabel: ((node: SearchDocument) => string | undefined) | undefined,
  lexical: LexicalIndex,
  semantic: ReturnType<typeof createVectorSearch>,
): SearchIndex {
  const { revision, coverage } = graph;
  return {
    async search(query, embed) {
      validate(query);
      const { mode, limit = 10, minSimilarity = -1, statuses } = query;
      if (mode !== "fulltext" && !embed) throw new Error("embedding_unavailable");
      const text = query.text.trim();
      const hits: SearchHit[] = [];
      const eligible = statuses
        ? rows.filter(({ doc }) => statuses.includes(doc.status))
        : rows;
      if (!eligible.length) return { revision, coverage, mode, hits };
      const words =
        mode === "embedding"
          ? new Map<string, SearchRank>()
          : ranked(lexical.search(text, new Set(eligible.map(({ id }) => id))));
      const vectors =
        mode === "fulltext"
          ? new Map<string, SearchRank>()
          : ranked(await semantic.search(text, eligible, embed!, minSimilarity));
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

    update(next, nextLabel) {
      if (!next || typeof next !== "object") throw new Error("invalid_search_document");
      const nextGraph = "graph" in next ? next.graph : next;
      const effectiveLabel = nextLabel ?? defaultLabel;
      const nextRows = buildRows(nextGraph, effectiveLabel);
      if (
        !sameScope(graph.scope, nextGraph.scope) ||
        (nextGraph.coverage !== "complete" && nextGraph.coverage !== "partial")
      ) {
        return createIndexFromState(
          nextGraph,
          nextRows,
          effectiveLabel,
          createLexicalIndex(nextRows),
          createVectorSearch(),
        );
      }
      const prevById = new Map(rows.map((r) => [r.id, r]));
      const nextIds = new Set(nextRows.map((r) => r.id));
      const removedIds = new Set<string>();
      for (const id of prevById.keys()) if (!nextIds.has(id)) removedIds.add(id);
      const upsertRows: IndexedRow[] = [];
      const unchangedIds = new Set<string>();
      for (const row of nextRows) {
        if (prevById.get(row.id)?.text === row.text) unchangedIds.add(row.id);
        else upsertRows.push(row);
      }
      const snap = semantic.snapshot();
      let nextSeed: VectorCacheSnapshot | undefined;
      if (snap) {
        const kept = new Map<string, number[]>();
        for (const id of unchangedIds) {
          const vec = snap.vectors.get(id);
          if (vec) kept.set(id, vec);
        }
        if (kept.size)
          nextSeed = { space: snap.space, dimension: snap.dimension, vectors: kept };
      }
      return createIndexFromState(
        nextGraph,
        nextRows,
        effectiveLabel,
        lexical.update(removedIds, upsertRows, nextRows),
        createVectorSearch(nextSeed),
      );
    },
  };
}

/** Rebuild on graph, scope, permission or description changes. No history or proof text is indexed. */
export function createSearchIndex(
  graph: Graph,
  label?: (node: SearchDocument) => string | undefined,
): SearchIndex {
  const rows = buildRows(graph, label);
  return createIndexFromState(
    graph,
    rows,
    label,
    createLexicalIndex(rows),
    createVectorSearch(),
  );
}
