import { buildIndex } from "./graph-index.js";
import { inspectIndexed } from "./inspect.js";
import { reviewIndexed } from "./review.js";
import { selectIndexed } from "./select.js";
import type { CompiledGraph, EvidenceResult, Graph, Inquiry, Policy, Query } from "./types.js";

/** Build a pre-indexed immutable handle for repeated inspect/select/review calls on one Graph. */
export function compileGraph(graph: Graph): CompiledGraph {
  const ix = buildIndex(graph);
  return Object.freeze({
    graph,
    inspect: (query: Query) => inspectIndexed(graph, ix, query),
    select: (policy: Policy) => selectIndexed(graph, ix, policy),
    review: (input: { candidate: Inquiry; policy: Policy; result: EvidenceResult }) =>
      reviewIndexed(graph, ix, input),
  });
}
