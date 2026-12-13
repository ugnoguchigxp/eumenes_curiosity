import { expect } from "bun:test";
import {
  createSearchIndex,
  createRuriEmbedder,
  type Embed,
  type SearchQuery,
} from "eumenes-curiosity/search";
import { eventIndex, eventGraph, eventLabel } from "../../../examples/search.js";
import { check, record } from "../../support/evidence.js";
import { encoder } from "../../fixtures/search.js";

const q = { text: "市民ホール", mode: "fulltext" } as const;

check(
  "SU01 Japanese bigrams, one character, NFKC, Latin identifiers and current answers",
  async () => {
    const index = eventIndex();
    const provider = encoder();
    for (const [text, expected] of [
      ["ﾎｰﾙ", 2],
      ["市", 2],
      ["ＤＥＰＥＮＤＳ＿ＯＮ", 2],
      ["平洋", 1],
      ["台風", 1],
      ["北上", 1],
      ["南下", 0],
    ] as const) {
      const { hits } = await index.search({ ...q, text }, provider.embed);
      expect(hits).toHaveLength(expected);
      expect(hits.every((hit) => hit.fulltext && !hit.embedding && hit.score > 0)).toBe(true);
      record({ text, hits });
    }
    expect(provider.calls).toEqual([]);
    expect((await index.search(q)).hits.map((h) => h.status).sort()).toEqual([
      "open",
      "settled",
    ]);
  },
);

check(
  "SU02 vector search uses cosine alone, respects a floor and has no text dependency",
  async () => {
    const index = eventIndex();
    const { embed } = encoder();
    const { hits } = await index.search(
      { mode: "embedding", text: "台風", minSimilarity: 0.5 },
      embed,
    );
    expect(hits.map((h) => [h.target.subject, h.embedding?.rank, h.score, h.fulltext])).toEqual(
      [
        ["市民ホール", 1, 1, undefined],
        ["講演", 2, 0.6, undefined],
      ],
    );
    record(hits);
  },
);

check(
  "SU03 fusion merges both lists by ID before limiting and preserves a lexical-only hit",
  async () => {
    const index = eventIndex();
    const { embed } = encoder();
    const query = { mode: "hybrid", text: "台風 講演", minSimilarity: 0.1 } as const;
    const { hits } = await index.search(query, embed);
    expect(hits).toHaveLength(3);
    expect(new Set(hits.map((h) => h.id)).size).toBe(3);
    expect(hits[0]!.target.subject).toBe("講演");
    expect(hits[0]!.score).toBe(1 / (60 + hits[0]!.fulltext!.rank) + 1 / 62);
    expect(hits.find((h) => h.target.subject === "台風")!.embedding).toBeUndefined();
    expect(hits.find((h) => h.target.subject === "市民ホール")!.fulltext).toBeUndefined();
    expect((await index.search({ ...query, limit: 1 }, embed)).hits).toEqual(hits.slice(0, 1));
    record(hits);
  },
);

check(
  "SU04 raw Ruri prefixing, filtered batches, cache reuse and space invalidation",
  async () => {
    const index = eventIndex();
    const batches: string[][] = [];
    const embed = createRuriEmbedder({
      space: "example",
      dimension: 2,
      encode: async (texts) => {
        batches.push([...texts]);
        return texts.map(() => [1, 1]);
      },
    });
    const query = { mode: "embedding", text: "会場", statuses: ["open"] } as const;
    await index.search(query, embed);
    await index.search(query, embed);
    expect(batches.map((b) => b.length)).toEqual([1, 2, 1]);
    expect(batches[0]).toEqual(["検索クエリ: 会場"]);
    expect(
      batches[1]!.every((t) => t.startsWith("検索文書: ") && !t.includes("depends_on")),
    ).toBe(true);
    const provider = encoder();
    await index.search(query, provider.embed);
    await index.search({ ...query, statuses: undefined }, provider.embed);
    provider.change();
    await index.search(query, provider.embed);
    expect(
      provider.calls.filter((c) => c.role === "passage").map((c) => c.texts.length),
    ).toEqual([2, 3, 2]);
    record(batches);
  },
);

check(
  "SU05 provider failures, zero, malformed and incompatible vectors cannot silently become text results",
  async () => {
    const index = eventIndex();
    const query = { ...q, mode: "hybrid" } as const;
    for (const mode of ["embedding", "hybrid"] as const)
      await expect(index.search({ ...q, mode })).rejects.toThrow("embedding_unavailable");
    for (const vector of [[], [0, 0], [1], [NaN, 1], [Number.POSITIVE_INFINITY, 1], Array(2)]) {
      const invalid: Embed = async (texts) => ({
        space: "a",
        dimension: 2,
        vectors: texts.map(() => vector),
      });
      await expect(index.search(query, invalid)).rejects.toThrow("invalid_embedding_vector");
    }
    for (const override of [{ space: "b" }, { dimension: 1 }, { vectors: [] }]) {
      const invalid: Embed = async (texts, role) => ({
        space: "a",
        dimension: 2,
        vectors: texts.map(() => [1, 0]),
        ...(role === "passage" && override),
      });
      await expect(index.search(query, invalid)).rejects.toThrow(
        "vectors" in override ? "invalid_embedding_batch" : "embedding_space_changed",
      );
    }
    expect((await index.search(query, encoder().embed)).hits.length).toBe(5);
  },
);

check(
  "SU06 invalid options fail before inference and empty eligible sets disclose nothing",
  async () => {
    const index = eventIndex();
    const { embed, calls } = encoder();
    const base = { mode: "embedding", text: "a" } as const;
    for (const input of [
      { text: "  " },
      { limit: -1 },
      { limit: 0 },
      { limit: 2.5 },
      { mode: "auto" },
      { statuses: ["unknown"] },
      { minSimilarity: 1.1 },
      { minSimilarity: NaN },
    ])
      await expect(index.search({ ...base, ...input } as SearchQuery, embed)).rejects.toThrow(
        "invalid_search_query",
      );
    expect((await index.search({ ...base, statuses: [] }, embed)).hits).toEqual([]);
    expect(calls).toEqual([]);
  },
);

check(
  "SU07 tied scores have the same rank and stable ordering independent of traversal",
  async () => {
    const graph = eventGraph();
    const index = createSearchIndex(graph, eventLabel);
    const embed: Embed = async (texts) => ({
      space: "a",
      dimension: 1,
      vectors: texts.map(() => [1]),
    });
    const query = { mode: "embedding", text: "a" } as const;
    const a = await index.search(query, embed);
    const b = await createSearchIndex(
      { ...graph, nodes: [...graph.nodes].reverse() },
      eventLabel,
    ).search(query, embed);
    expect(a).toEqual(b);
    expect(a.hits.every((h) => h.embedding!.rank === 1)).toBe(true);
    expect(a.hits.map((h) => h.id)).toEqual(a.hits.map((h) => h.id).sort());
    record(a);
  },
);

check(
  "SU08 input and returned data cannot mutate an index, mixed scopes are rejected",
  async () => {
    const graph = eventGraph();
    const index = createSearchIndex(graph);
    const result = await index.search(q);
    const expected = structuredClone(result);
    graph.nodes.length = 0;
    result.hits[0]!.target.subject = "changed";
    result.hits[0]!.answers.length = 0;
    expect(await index.search(q)).toEqual(expected);
    expect(() =>
      createSearchIndex({ ...eventGraph(), scope: { scope: "other", principal: "demo" } }),
    ).toThrow("invalid_search_document");
  },
);
