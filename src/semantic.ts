export type EmbeddingBatch = {
  /** Identity of model, revision, tokenizer, pooling and input convention. */
  space: string;
  dimension: number;
  vectors: readonly (readonly number[])[];
};
export type Embed = (
  texts: readonly string[],
  role: "query" | "passage",
) => Promise<EmbeddingBatch>;

/** For raw encoders only. Role-aware providers already add the retrieval prefixes. */
export function createRuriEmbedder(options: {
  space: string;
  dimension: number;
  encode(texts: readonly string[]): Promise<EmbeddingBatch["vectors"]>;
}): Embed {
  const { space, dimension, encode } = options;
  return async (texts, role) => {
    const prefix = role === "query" ? "検索クエリ: " : "検索文書: ";
    const vectors = await encode(texts.map((text) => prefix + text));
    return { space, dimension, vectors };
  };
}

function normalize(batch: EmbeddingBatch, count: number) {
  const { space, dimension, vectors } = batch;
  if (
    typeof space !== "string" ||
    !space.trim() ||
    !Number.isSafeInteger(dimension) ||
    dimension <= 0 ||
    !Array.isArray(vectors) ||
    vectors.length !== count
  )
    throw new Error("invalid_embedding_batch");
  return Array.from(vectors, (vector: readonly number[]) => {
    if (!Array.isArray(vector) || vector.length !== dimension)
      throw new Error("invalid_embedding_vector");
    let squared = 0;
    for (const value of vector) {
      if (!Number.isFinite(value)) throw new Error("invalid_embedding_vector");
      squared += value * value;
    }
    if (!(squared > 0) || !Number.isFinite(squared))
      throw new Error("invalid_embedding_vector");
    const norm = Math.sqrt(squared);
    return vector.map((x) => x / norm);
  });
}

type Cache = Pick<EmbeddingBatch, "space" | "dimension"> & { vectors: Map<string, number[]> };
const sameSpace = (a: Cache, b: EmbeddingBatch) =>
  a.space === b.space && a.dimension === b.dimension;

// A cache belongs to one immutable, authorized index. A query establishes
// the active space before any cached vector can be used.
export function createVectorSearch() {
  let cache: Cache | undefined;
  return async (
    text: string,
    rows: readonly { id: string; text: string }[],
    embed: Embed,
    floor: number,
  ) => {
    const batch = await embed([text], "query");
    const query = normalize(batch, 1)[0]!;
    if (!cache || !sameSpace(cache, batch))
      cache = { space: batch.space, dimension: batch.dimension, vectors: new Map() };
    const current = cache;
    const missing = rows.filter((row) => !current.vectors.has(row.id));
    if (missing.length) {
      const passages = await embed(
        missing.map((row) => row.text),
        "passage",
      );
      if (!sameSpace(current, passages)) throw new Error("embedding_space_changed");
      const vectors = normalize(passages, missing.length);
      missing.forEach(({ id }, i) => current.vectors.set(id, vectors[i]!));
    }
    const scores = new Map<string, number>();
    for (const { id } of rows) {
      const vector = current.vectors.get(id)!;
      const dot = query.reduce((sum, value, i) => sum + value * vector[i]!, 0);
      const cosine = Math.max(-1, Math.min(1, dot));
      if (cosine >= floor) scores.set(id, cosine);
    }
    return scores;
  };
}
