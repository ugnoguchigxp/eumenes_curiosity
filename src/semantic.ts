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
  if (
    typeof space !== "string" ||
    !space.trim() ||
    !Number.isSafeInteger(dimension) ||
    dimension <= 0 ||
    typeof encode !== "function"
  )
    throw new Error("invalid_embedding_batch");
  return async (texts, role) => {
    if (role !== "query" && role !== "passage") throw new Error("invalid_embedding_role");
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
    let maxAbs = 0;
    for (const value of vector) {
      if (!Number.isFinite(value)) throw new Error("invalid_embedding_vector");
      const abs = Math.abs(value);
      if (abs > maxAbs) maxAbs = abs;
    }
    if (!(maxAbs > 0)) throw new Error("invalid_embedding_vector");
    let squared = 0;
    const scaled = vector.map((x) => {
      const s = x / maxAbs;
      squared += s * s;
      return s;
    });
    const norm = Math.sqrt(squared);
    if (!(norm > 0) || !Number.isFinite(norm)) throw new Error("invalid_embedding_vector");
    return scaled.map((s) => s / norm);
  });
}

export type VectorCacheSnapshot = {
  space: string;
  dimension: number;
  vectors: ReadonlyMap<string, number[]>;
};

type Cache = Pick<EmbeddingBatch, "space" | "dimension"> & {
  vectors: Map<string, number[]>;
  inFlight: Map<string, Promise<void>>;
};
const sameSpace = (a: Cache, b: EmbeddingBatch) =>
  a.space === b.space && a.dimension === b.dimension;

// A cache belongs to one immutable, authorized index. A query establishes
// the active space before any cached vector can be used.
export function createVectorSearch(seed?: VectorCacheSnapshot) {
  let cache: Cache | undefined =
    seed && seed.vectors.size
      ? {
          space: seed.space,
          dimension: seed.dimension,
          vectors: new Map(seed.vectors),
          inFlight: new Map(),
        }
      : undefined;
  return {
    async search(
      text: string,
      rows: readonly { id: string; text: string }[],
      embed: Embed,
      floor: number,
    ) {
      const batch = await embed([text], "query");
      const query = normalize(batch, 1)[0]!;
      if (!cache || !sameSpace(cache, batch))
        cache = {
          space: batch.space,
          dimension: batch.dimension,
          vectors: new Map(),
          inFlight: new Map(),
        };
      const current = cache;
      while (true) {
        const waiting = new Set<Promise<void>>();
        const missing: { id: string; text: string }[] = [];
        for (const row of rows) {
          if (current.vectors.has(row.id)) continue;
          const pending = current.inFlight.get(row.id);
          if (pending) waiting.add(pending);
          else missing.push(row);
        }
        if (missing.length) {
          const fetchPromise = (async () => {
            try {
              const passages = await embed(
                missing.map((row) => row.text),
                "passage",
              );
              if (!sameSpace(current, passages)) throw new Error("embedding_space_changed");
              const vectors = normalize(passages, missing.length);
              missing.forEach(({ id }, i) => current.vectors.set(id, vectors[i]!));
            } finally {
              for (const { id } of missing) current.inFlight.delete(id);
            }
          })();
          for (const { id } of missing) current.inFlight.set(id, fetchPromise);
          waiting.add(fetchPromise);
        }
        if (!waiting.size) break;
        await Promise.all(waiting);
      }
      const scores = new Map<string, number>();
      for (const { id } of rows) {
        const vector = current.vectors.get(id)!;
        const dot = query.reduce((sum, value, i) => sum + value * vector[i]!, 0);
        const cosine = Math.max(-1, Math.min(1, dot));
        if (cosine >= floor) scores.set(id, cosine);
      }
      return scores;
    },
    snapshot(): VectorCacheSnapshot | undefined {
      return cache && cache.vectors.size
        ? { space: cache.space, dimension: cache.dimension, vectors: new Map(cache.vectors) }
        : undefined;
    },
  };
}
