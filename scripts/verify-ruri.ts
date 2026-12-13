import assert from "node:assert/strict";
import { eventIndex, eventGraph } from "../examples/search.js";
import { localRuri } from "../examples/search-local.js";
import { inspectGraph } from "eumenes-curiosity/graph";

const path = Bun.argv[2];
if (!path) throw new Error("bun run verify:ruri <local Ruri snapshot directory>");
const embed = await localRuri(path);
const graph = eventGraph();
const index = eventIndex();
const text = "会場の空き状況";
const literal = await index.search({ text, mode: "fulltext" });
assert.equal(literal.hits.length, 0);
const semantic = await index.search({ text, mode: "embedding", limit: 1 }, embed);
const first = semantic.hits[0]!;
assert.equal(first.target.subject, "市民ホール");
assert.equal(first.status, "open");
assert.equal(first.embedding!.rank, 1);
assert.equal(first.fulltext, undefined);
const view = inspectGraph(graph, { id: first.id });
assert.ok(view.nodes.some((n) => n.target.subject === "講演" && n.status === "settled"));
const hybrid = await index.search({ text, mode: "hybrid", limit: 1 }, embed);
assert.equal(hybrid.hits[0]!.id, first.id);
const both = await index.search({ text: "市民ホールの予約", mode: "hybrid" }, embed);
const top = both.hits[0]!;
assert.equal(top.id, first.id);
assert.ok(top.fulltext && top.embedding);
assert.equal(top.score, 1 / (60 + top.fulltext.rank) + 1 / (60 + top.embedding.rank));
const paraphrases = [];
for (const [query, subject, status] of [
  ["通信環境は整っている？", "光回線", "open"],
  ["暴風雨はどちらへ向かいますか", "台風", "settled"],
] as const) {
  assert.equal((await index.search({ text: query, mode: "fulltext" })).hits.length, 0);
  const result = await index.search({ text: query, mode: "hybrid", limit: 1 }, embed);
  const hit = result.hits[0]!;
  assert.equal(hit.target.subject, subject);
  assert.equal(hit.status, status);
  assert.equal(hit.embedding!.rank, 1);
  paraphrases.push({ query, subject, status, similarity: hit.embedding!.score });
}
console.log(
  JSON.stringify(
    {
      query: text,
      fulltext: literal.hits.length,
      embedding: first,
      hybrid: hybrid.hits[0],
      combined: top,
      paraphrases,
    },
    null,
    2,
  ),
);
