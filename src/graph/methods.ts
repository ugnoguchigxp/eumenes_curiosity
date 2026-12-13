import { ordered, usable } from "./model.js";
import type { Run } from "./run.js";
import type { Method } from "./types.js";

/** Prerequisites are edges of a method, not unconditional requirements of its target. */
export function expandMethods(run: Run) {
  const { world, sources } = run;
  const queue = [...run.nodes.values()];
  const expanded = new Set<string>();
  // `usable` requires an equal predicate, so only same-predicate methods are tested.
  const byPredicate = new Map<string, Method[]>();
  for (const m of world.methods) {
    const group = byPredicate.get(m.predicate);
    if (group) group.push(m);
    else byPredicate.set(m.predicate, [m]);
  }
  for (const n of queue) {
    if (run.truncated) break;
    if (expanded.has(n.id)) continue;
    expanded.add(n.id);
    if (
      (n.status === "settled" && !n.verification) ||
      (n.reasons.includes("prediction") &&
        n.reasons.every((r) => r === "prediction") &&
        !n.evidence.length) ||
      n.reasons.includes("inapplicable") ||
      run.graph.coverage !== "complete"
    )
      continue;
    n.methods = ordered(
      (byPredicate.get(n.target.predicate) ?? []).filter(
        (m) =>
          usable(m, n.target, world, run.current) &&
          !n.verification?.exclude.some(
            (r) => r.id === m.sourceId || m.origins?.some((o) => o.id === r.id),
          ),
      ),
      (m) => m.id,
    );
    for (const m of n.methods)
      for (const input of m.inputs ?? []) {
        if (!run.fits(input)) break;
        const dep = run.need(
          input,
          "method_input",
          [sources.find((r) => r.id === m.sourceId)!],
          n.impact,
        );
        run.connect(n, dep, "input", m.id);
        if (!expanded.has(dep.id)) queue.push(dep);
      }
  }
}

/** Attach explicit derivation links declared on the World snapshot. */
export function connectDerivations(run: Run) {
  if (run.truncated || !run.world.derivations?.length) return;
  for (const d of run.world.derivations) {
    const from = run.nodes.get(run.idOf(d.from));
    const to = run.nodes.get(run.idOf(d.to));
    if (from && to && to.status === "settled") run.connect(from, to, "derived");
  }
}
