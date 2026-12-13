import { expect } from "bun:test";
import { createSearchIndex } from "eumenes-curiosity/search";
import { type Graph, type Target, reconcileGraph } from "eumenes-curiosity/graph";
import { claim, world, ref } from "../../fixtures/graph.js";
import { encoder } from "../../fixtures/search.js";
import { check, record } from "../../support/evidence.js";

const target: Target = { subject: "展示会", predicate: "開催地", kind: "string" };
const location = (value: string, version = "1") => ({
  ...claim(target, { kind: "string", value }, "desk", version),
  proof: "極秘原文",
});
const lexical = (graph: Graph, text: string) =>
  createSearchIndex(graph).search({ mode: "fulltext", text });

check(
  "SH01 corrections, expiry and forgetting rebuild both lists using only current answers",
  async () => {
    const w = world();
    w.edges = [];
    w.claims = [location("東京")];
    const first = reconcileGraph({ world: w }).graph;
    expect((await lexical(first, "東京")).hits).toHaveLength(1);
    w.revision = "2";
    w.sources = w.sources.map((r) => (r.id === "desk" ? ref("desk", "2") : r));
    w.claims = [{ ...location("大阪", "2"), expiresAt: 30 }];
    const revised = reconcileGraph({ world: w, previous: first }).graph;
    expect((await lexical(revised, "大阪")).hits[0]?.id).toBe(first.nodes[0]!.id);
    expect((await lexical(revised, "東京")).hits).toHaveLength(0);
    w.asOf = 30;
    w.revision = "3";
    const expired = reconcileGraph({ world: w, previous: revised }).graph;
    expect((await lexical(expired, "大阪")).hits).toHaveLength(0);
    expect((await lexical(expired, "開催地")).hits[0]).toMatchObject({
      status: "open",
      answers: [],
    });
    const { embed, calls } = encoder();
    for (const g of [first, revised, expired]) {
      const result = await createSearchIndex(g).search(
        { mode: "hybrid", text: "展示会" },
        embed,
      );
      expect(JSON.stringify(result)).not.toMatch(/極秘原文|history|proof|evidence|basis/);
      record(result);
    }
    const passages = calls.filter((c) => c.role === "passage").map((c) => c.texts[0]);
    expect(passages).toEqual(["展示会 開催地 東京", "展示会 開催地 大阪", "展示会 開催地"]);
    for (const changes of [{ forgotten: ["desk"] }, { revoked: ["desk"] }]) {
      const g = reconcileGraph({ world: w, previous: expired, changes }).graph;
      expect(
        (await createSearchIndex(g).search({ mode: "hybrid", text: "展示会" }, embed)).hits,
      ).toEqual([]);
    }
    expect(calls).toHaveLength(6);
  },
);

check("SH02 scope, coverage and labels are isolated even with a reused revision", async () => {
  const w = world();
  w.claims = [location("東京")];
  const base = reconcileGraph({ world: w }).graph;
  const { embed, calls } = encoder();
  for (const coverage of ["denied", "unavailable"] as const) {
    const result = await createSearchIndex({ ...base, coverage }, () => {
      throw Error("unauthorized");
    }).search({ mode: "embedding", text: "場所" }, embed);
    expect(result).toEqual({ mode: "embedding", revision: w.revision, coverage, hits: [] });
    record(result);
  }
  expect(calls).toHaveLength(0);
  const next = reconcileGraph({
    world: { ...w, scope: { ...w.scope, principal: "Q" }, claims: [], coverage: "partial" },
    previous: base,
  }).graph;
  const result = await createSearchIndex(next, () => "貸し会議室").search(
    { mode: "hybrid", text: "会議室" },
    embed,
  );
  expect(result.coverage).toBe("partial");
  expect(result.hits.length).toBeGreaterThan(0);
  expect(JSON.stringify(calls)).not.toContain("東京");
  expect((await lexical(next, "会議室")).hits).toHaveLength(0);
  record(result);
});

check(
  "SH03 tentative and disputed claims stay discoverable without presenting them as facts",
  async () => {
    const w = world();
    w.edges = [];
    w.claims = [
      location("札幌"),
      { ...location("釧路"), source: ref("notes") },
      {
        ...location("名古屋"),
        target: { ...target, predicate: "次回開催地" },
        origin: "hypothesis",
      },
    ];
    const graph = reconcileGraph({ world: w }).graph;
    const index = createSearchIndex(graph);
    const { embed, calls } = encoder();
    for (const status of ["tentative", "disputed"] as const) {
      const result = await index.search(
        { mode: "hybrid", text: "開催地", statuses: [status] },
        embed,
      );
      expect(result.hits).toHaveLength(1);
      expect(result.hits[0]).toMatchObject({
        status,
        answers: [],
        fulltext: { rank: 1 },
        embedding: { rank: 1 },
      });
      record(result);
    }
    expect(JSON.stringify(calls)).not.toMatch(/札幌|釧路|名古屋|極秘/);
  },
);
