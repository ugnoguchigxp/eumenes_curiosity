import { compare, key, refKey } from "../shared.js";
import { casesFor, transfer } from "./learning.js";
import { ordered, truth } from "./model.js";
import { ingestClaims } from "./claims.js";
import { diff, linkKey, preserveCases, sealNodes } from "./diff.js";
import { connectDerivations, expandMethods } from "./methods.js";
import { distinctions, proposalTasks } from "./proposals.js";
import { edgeTasks, ingestRelationships } from "./relations.js";
import { Run, type Task } from "./run.js";
import type { GraphInput, GraphRevision, Link } from "./types.js";

/**
 * Run tasks in stable ID order. `expandedTasks` is the cursor: tasks before it were
 * applied by earlier pages, whose nodes and links are restored from `resume`.
 */
function expandTasks(run: Run, tasks: Task[]) {
  if (!run.full || run.truncated) return;
  const sortedTasks = tasks.every((t, i) => !i || compare(tasks[i - 1]!.id, t.id) <= 0)
    ? tasks
    : tasks.sort((a, b) => compare(a.id, b.id));
  const { resume } = run;
  if (resume && resume.cursor?.expanded && resume.cursor.expanded <= sortedTasks.length) {
    run.expandedTasks = resume.cursor.expanded;
    for (const n of resume.nodes)
      run.nodes.set(n.id, {
        ...n,
        methods: [],
        reasons: [...n.reasons],
        contrasts: [...n.contrasts],
        proposals: [...n.proposals],
        evidence: [...n.evidence],
      });
    run.links.push(...resume.links);
  }
  for (; run.expandedTasks < sortedTasks.length; run.expandedTasks++) {
    sortedTasks[run.expandedTasks]!.apply();
    if (run.truncated) break;
  }
}

// Rebuild from the owner's current predictions, never from an old verdict.
function updateCases(run: Run) {
  const { graph, world } = run;
  if (!run.full || run.truncated) return;
  const cases = casesFor(run.nodes.values(), graph, world.methods);
  if (cases.length) graph.assessments = cases;
  const groups = new Map(cases.map((c) => [refKey(c.caseRef), c]));
  transfer(run.nodes, graph);
  for (const n of run.nodes.values()) {
    if (!n.proposals.some((p) => p.caseRef)) continue;
    n.contrasts = n.proposals.flatMap((p) => {
      if (!p.caseRef) return distinctions(p, run.current);
      const group = groups.get(refKey(p.caseRef))!;
      return distinctions(
        { ...p, alternatives: p.alternatives?.filter((h) => group.remaining.includes(h.id)) },
        run.current,
      );
    });
    if (!n.contrasts.length && n.reasons.includes("untested_alternative")) {
      n.reasons = n.reasons.filter((r) => r !== "untested_alternative");
      n.reasons.push("prediction");
    }
  }
}

/** World is the complete authorized slice, not an incremental bag of facts. */
export function reconcileGraph(input: GraphInput): GraphRevision {
  const run = new Run(input);
  const { world, graph } = run;
  const { changes, ledger } = input;
  ingestClaims(run);
  const edges = ordered(
    world.edges.filter(
      (e) =>
        run.current(e.source) && (e.observedAt === undefined || e.observedAt <= world.asOf),
    ),
    (e) => e.id,
  );
  const parents = ingestRelationships(run, edges);
  expandTasks(run, [...edgeTasks(run, edges, parents), ...proposalTasks(run)]);
  const snapshotBeforeCases =
    run.full && !run.truncated
      ? new Map(
          [...run.nodes.entries()].map(([id, n]) => [
            id,
            { contrasts: [...n.contrasts], reasons: [...n.reasons] },
          ]),
        )
      : undefined;
  updateCases(run);
  expandMethods(run);
  connectDerivations(run);
  if (run.truncated) {
    graph.coverage = "partial";
    delete graph.assessments;
    for (const n of run.nodes.values()) {
      delete n.verification;
      delete n.precedents;
      const saved = snapshotBeforeCases?.get(n.id);
      if (saved) {
        n.contrasts = saved.contrasts;
        n.reasons = saved.reasons;
      }
    }
    if (run.full)
      graph.cursor = {
        revision: world.revision,
        offset: run.nodes.size,
        expanded: run.expandedTasks,
      };
  }
  preserveCases(run);
  sealNodes(run);
  // Nodes are keyed by their own ID, so ordering the keys orders the nodes.
  const ids = [...run.nodes.keys()];
  graph.nodes = (
    ids.every((id) => typeof id === "string") ? ids.sort() : ids.sort(compare)
  ).map((id) => run.nodes.get(id)!);
  graph.links = ordered(run.links, linkKey);
  graph.unresolved = graph.nodes
    .filter((n) => n.status !== "settled" && !n.reasons.includes("inapplicable"))
    .map((n) => n.id);
  const forecasts = new Map<string, Link["state"]>();
  for (const group of graph.assessments ?? [])
    for (const row of group.observations) {
      forecasts.set(
        key(refKey(group.caseRef), row.questionId),
        row.unknown.length
          ? "unknown"
          : row.matched.length
            ? "satisfied"
            : row.refuted.length
              ? "violated"
              : "unknown",
      );
    }
  graph.links = graph.links.map((l) => ({
    ...l,
    state:
      l.kind === "predicts"
        ? (forecasts.get(key(l.via, l.to)) ?? "unknown")
        : truth(run.nodes.get(l.to)!, l.equals),
  }));
  const delta = diff(run);
  if (
    !run.readable ||
    changes?.forgotten?.length ||
    changes?.revoked?.length ||
    ledger?.blocked?.length
  )
    delta.removed = [];
  return { graph, changes: delta, inspected: run.inspected };
}
