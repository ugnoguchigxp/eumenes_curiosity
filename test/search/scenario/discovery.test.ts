import { expect } from "bun:test";
import { inspectGraph, reconcileGraph, selectInquiry } from "eumenes-curiosity/graph";
import { createSearchIndex } from "eumenes-curiosity/search";
import { eventGraph, eventLabel } from "../../../examples/search.js";
import { bool, claim, policy, room, world } from "../../fixtures/graph.js";
import { encoder } from "../../fixtures/search.js";
import { check, record } from "../../support/evidence.js";

check(
  "SE01 find an unknown by paraphrase and follow its link to the known dependency",
  async () => {
    const graph = eventGraph();
    const before = JSON.stringify(graph);
    const index = createSearchIndex(graph, eventLabel);
    const text = "会場の空き状況";
    const { embed } = encoder();
    expect((await index.search({ text, mode: "fulltext" })).hits).toHaveLength(0);
    for (const mode of ["embedding", "hybrid"] as const) {
      const result = await index.search({ mode, text, limit: 1 }, embed);
      const hit = result.hits[0]!;
      expect(hit).toMatchObject({
        status: "open",
        target: { subject: "市民ホール" },
        label: "イベントホールを予約できるか",
      });
      const view = inspectGraph(graph, { id: hit.id });
      expect(view.nodes.find((n) => n.status === "settled")?.target.subject).toBe("講演");
      expect(view.links.map((l) => l.state)).toEqual(["unknown"]);
      record({ result, links: view.links });
    }
    expect(JSON.stringify(graph)).toBe(before);
  },
);

check(
  "SE02 finding, checking and reopening a question leaves selection independent of search",
  async () => {
    const w = world();
    let graph = reconcileGraph({ world: w }).graph;
    const selected = selectInquiry(graph, policy);
    const query = { mode: "fulltext", text: "room", statuses: ["open"] } as const;
    const result = await createSearchIndex(graph).search(query);
    expect(result.hits.map((h) => h.id)).toEqual([selected.candidate!.questionId]);
    expect(selectInquiry(graph, policy)).toEqual(selected);
    w.revision = "2";
    w.claims = [claim(room, bool(false))];
    graph = reconcileGraph({ world: w, previous: graph }).graph;
    expect((await createSearchIndex(graph).search(query)).hits).toEqual([]);
    const known = await createSearchIndex(graph).search({
      ...query,
      text: "false",
      statuses: ["settled"],
    });
    expect(known.hits[0]!.id).toBe(result.hits[0]!.id);
    w.revision = "3";
    graph = reconcileGraph({ world: w, previous: graph, changes: { revoked: ["desk"] } }).graph;
    const reopened = await createSearchIndex(graph).search(query);
    expect(reopened.hits[0]!.id).toBe(result.hits[0]!.id);
    expect(reopened.hits[0]!.answers).toEqual([]);
    expect((await createSearchIndex(graph).search({ ...query, text: "false" })).hits).toEqual(
      [],
    );
    record({ result, known, reopened });
  },
);
