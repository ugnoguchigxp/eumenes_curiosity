import { named, sorted, valid } from "../shared.js";
import { buildIndex, type GraphIndex } from "./graph-index.js";
import { ordered } from "./model.js";
import type { CaseAssessment, Graph, Inspection, Link, Query } from "./types.js";

export function inspectIndexed(g: Graph, ix: GraphIndex, q: Query): Inspection {
  valid(!!q && typeof q === "object", "query");
  const max = q.maxNodes ?? Number.MAX_SAFE_INTEGER,
    depth = q.maxDepth ?? Number.MAX_SAFE_INTEGER;
  valid(Number.isSafeInteger(max) && max >= 0, "query.maxNodes");
  valid(Number.isSafeInteger(depth) && depth >= 0, "query.maxDepth");
  valid(
    q.direction === undefined || ["in", "out", "both"].includes(q.direction),
    "query.direction",
  );
  if ("id" in q) valid(named(q.id), "query.id");
  else valid(named(q.entity), "query.entity");
  const queue = (
    "id" in q ? (ix.lookup.has(q.id) ? [q.id] : []) : (ix.byEntity.get(q.entity) ?? [])
  ).map((id) => ({ id, level: 0 }));
  const found = new Set<string>();
  let partial = g.coverage !== "complete";
  for (const { id, level } of queue) {
    if (found.has(id) || !ix.lookup.has(id)) continue;
    if (level > depth || found.size >= max) {
      partial = true;
      continue;
    }
    found.add(id);
    if (q.direction !== "in")
      for (const other of ix.children.get(id) ?? [])
        if (ix.lookup.has(other)) queue.push({ id: other, level: level + 1 });
    if (q.direction !== "out")
      for (const other of ix.parents.get(id) ?? [])
        if (ix.lookup.has(other)) queue.push({ id: other, level: level + 1 });
  }
  const nodes = sorted([...found]).map((id) => ix.lookup.get(id)!);
  const candidateAssessments = new Map<number, CaseAssessment>();
  for (const id of found)
    for (const item of ix.assessmentsByQuestion.get(id) ?? [])
      candidateAssessments.set(item.index, item.assessment);
  const assessments = [...candidateAssessments.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, c]) => c)
    .filter((c) => {
      if (c.observations.every((o) => found.has(o.questionId))) return true;
      partial = true;
      return false;
    });
  const candidateLinks = new Map<number, Link>();
  for (const id of found)
    for (const item of ix.linksByEndpoint.get(id) ?? [])
      if (found.has(item.link.from) && found.has(item.link.to))
        candidateLinks.set(item.index, item.link);
  const links = [...candidateLinks.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l);
  return {
    ...(assessments.length ? { assessments } : {}),
    nodes,
    partial,
    links,
    methods: ordered(
      nodes.flatMap((n) => n.methods),
      (m) => m.id,
    ),
  };
}

export function inspectGraph(g: Graph, q: Query): Inspection {
  return inspectIndexed(g, buildIndex(g), q);
}
