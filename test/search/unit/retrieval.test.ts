import { expect } from "bun:test";
import {
  createSearchIndex,
  createRuriEmbedder,
  type Embed,
  type SearchQuery,
} from "eumenes-curiosity/search";
import { propositionId } from "eumenes-curiosity/graph";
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

check(
  "SU09 embedder checks precede empty-set shortcuts, BM25 isolates statuses, and vector normalization scales safely",
  async () => {
    const graph = eventGraph();
    const index = createSearchIndex(graph);
    // Missing embedder throws even when eligible set is empty.
    await expect(
      index.search({ mode: "embedding", text: "a", statuses: ["disputed"] }),
    ).rejects.toThrow("embedding_unavailable");

    // BM25 scores over `open` documents do not vary with filtered-out `settled` documents.
    const extraGraph = {
      ...graph,
      nodes: [
        ...graph.nodes,
        ...Array.from({ length: 5 }, (_, k) => {
          const base = graph.nodes.find((n) => n.status === "settled")!;
          const target = { ...base.target, subject: "市民ホール別件" + k };
          return {
            ...base,
            id: propositionId(graph.scope, target),
            target,
          };
        }),
      ],
    };
    const a = await index.search({ mode: "fulltext", text: "市民ホール", statuses: ["open"] });
    const b = await createSearchIndex(extraGraph).search({
      mode: "fulltext",
      text: "市民ホール",
      statuses: ["open"],
    });
    expect(a.hits[0]!.score).toBe(b.hits[0]!.score);

    // Extreme finite vectors normalize without underflow/overflow; invalid roles throw; concurrent searches deduplicate passages.
    let passageCalls = 0;
    const embed: Embed = async (texts, role) => {
      if (role === "passage") {
        passageCalls++;
        await Bun.sleep(10);
      }
      return {
        space: "scaled",
        dimension: 2,
        vectors: texts.map(() => [1e-200, 1e-200]),
      };
    };
    const [r1, r2] = await Promise.all([
      index.search({ mode: "embedding", text: "q1" }, embed),
      index.search({ mode: "embedding", text: "q2" }, embed),
    ]);
    expect(r1.hits.length).toBeGreaterThan(0);
    expect(r2.hits.length).toBeGreaterThan(0);
    expect(passageCalls).toBe(1);

    const ruri = createRuriEmbedder({
      space: "s",
      dimension: 1,
      encode: async (t) => t.map(() => [1]),
    });
    await expect(ruri(["hello"], "bad" as "query")).rejects.toThrow("invalid_embedding_role");

    // Non-relationship condition is searchable when not serialized as a proposition ID.
    const condTarget = {
      subject: "市民ホール",
      predicate: "料金",
      kind: "number" as const,
      unit: "円",
      condition: "夜間利用",
    };
    const condNode = {
      ...graph.nodes[0]!,
      id: propositionId(graph.scope, condTarget),
      target: condTarget,
      answers: [],
      status: "open" as const,
    };
    const condIndex = createSearchIndex({ ...graph, nodes: [condNode] });
    expect((await condIndex.search({ mode: "fulltext", text: "夜間利用" })).hits).toHaveLength(
      1,
    );

    // Invalid graph.scope and invalid node.target throw consistent invalid_search_document errors.
    expect(() =>
      createSearchIndex({ ...graph, scope: { principal: "", scope: graph.scope.scope } }),
    ).toThrow("invalid_search_document");
    expect(() =>
      createSearchIndex({
        ...graph,
        nodes: [
          {
            ...condNode,
            target: { ...condTarget, unit: undefined },
          },
        ],
      }),
    ).toThrow("invalid_search_document");
  },
);

check(
  "SU10 SearchIndex.update incrementally updates lexical postings and reuses unchanged vectors safely",
  async () => {
    const g0 = eventGraph();
    const embedCalls: string[][] = [];
    const baseEmbed = encoder();
    const spyEmbed: Embed = async (texts, role) => {
      if (role === "passage") embedCalls.push([...texts]);
      return baseEmbed.embed(texts, role);
    };

    const idx0 = createSearchIndex(g0, eventLabel);
    const initialFulltext = await idx0.search({ mode: "fulltext", text: "市民ホール" });
    const initialHybrid = await idx0.search({ mode: "hybrid", text: "ホールの予約" }, spyEmbed);
    expect(embedCalls).toHaveLength(1);
    expect(embedCalls[0]!.length).toBe(g0.nodes.length);

    // Update exactly 1 node (市民ホール becomes settled: true) and remove 1 node (台風).
    const removedId = g0.nodes.find((n) => n.target.subject === "台風")!.id;
    const hallNode = g0.nodes.find((n) => n.target.subject === "市民ホール")!;
    const g1 = {
      ...g0,
      revision: "2",
      nodes: g0.nodes
        .filter((n) => n.id !== removedId)
        .map((n) =>
          n.id === hallNode.id
            ? {
                ...n,
                status: "settled" as const,
                answers: [{ kind: "boolean" as const, value: true }],
              }
            : n,
        ),
    };

    const idx1 = idx0.update(g1);
    // Original index remains immutable and still returns removed node.
    expect(await idx0.search({ mode: "fulltext", text: "市民ホール" })).toEqual(
      initialFulltext,
    );
    expect(initialHybrid.hits.length).toBeGreaterThan(0);

    // Fulltext and hybrid match a freshly built index identically.
    const fresh = createSearchIndex(g1, eventLabel);
    expect(await idx1.search({ mode: "fulltext", text: "市民ホール" })).toEqual(
      await fresh.search({ mode: "fulltext", text: "市民ホール" }),
    );
    embedCalls.length = 0;
    const updatedHybrid = await idx1.search({ mode: "hybrid", text: "ホールの予約" }, spyEmbed);
    // Only the 1 modified node (roomNode) is re-embedded; unchanged nodes reuse cached vectors!
    expect(embedCalls).toHaveLength(1);
    expect(embedCalls[0]).toHaveLength(1);
    expect(updatedHybrid).toEqual(
      await fresh.search({ mode: "hybrid", text: "ホールの予約" }, baseEmbed.embed),
    );
    // Removed node is never returned in embedding search.
    expect(updatedHybrid.hits.some((h) => h.id === removedId)).toBeFalse();

    // Denied coverage or scope change resets vector cache completely.
    const denied = idx1.update({ ...g1, coverage: "denied" });
    expect((await denied.search({ mode: "fulltext", text: "市民ホール" })).hits).toEqual([]);
    const restored = denied.update(g1);
    embedCalls.length = 0;
    await restored.search({ mode: "embedding", text: "ホールの予約" }, spyEmbed);
    expect(embedCalls[0]!.length).toBe(g1.nodes.length);

    const otherScope = idx1.update({
      ...g1,
      scope: { principal: "other", scope: "lab" },
      nodes: g1.nodes.map((n) => ({
        ...n,
        id: propositionId({ principal: "other", scope: "lab" }, n.target),
      })),
    });
    embedCalls.length = 0;
    await otherScope.search({ mode: "embedding", text: "ホールの予約" }, spyEmbed);
    expect(embedCalls[0]!.length).toBe(g1.nodes.length);
  },
);
