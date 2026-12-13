import { reconcileGraph, type World } from "eumenes-curiosity/graph";
import { createSearchIndex, type SearchDocument } from "eumenes-curiosity/search";

export function eventGraph() {
  const source = { id: "plan", version: "1" };
  const world: World = {
    scope: { principal: "demo", scope: "event" },
    revision: "1",
    asOf: 10,
    coverage: "complete",
    sources: [source],
    edges: [
      { id: "live", from: "講演", to: "市民ホール" },
      { id: "web", from: "動画配信", to: "光回線" },
    ].map((edge) => ({ ...edge, version: "1", source, relation: "depends_on" })),
    claims: [
      {
        target: { subject: "台風", predicate: "予想進路", kind: "string" },
        value: { kind: "string", value: "太平洋上を北上" },
        proof: "weather",
        source,
        origin: "verified",
        observedAt: 5,
      },
    ],
    methods: [],
  };
  return reconcileGraph({ world }).graph;
}

// The host can supply the same authorized display text it uses for graph nodes.
export function eventLabel({ target }: SearchDocument) {
  const labels = new Map([
    ["市民ホール", "イベントホールを予約できるか"],
    ["光回線", "インターネットに接続できるか"],
  ]);
  return labels.get(target.subject);
}
export function eventIndex() {
  return createSearchIndex(eventGraph(), eventLabel);
}
