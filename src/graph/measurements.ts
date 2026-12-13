import type { EvaluationInput, Point } from "../contracts.js";
import { canonical, contextKey, key, pointKey, refKey } from "../identity.js";
import { evaluate } from "../evaluate.js";
import { reconcileGraph } from "./reconcile.js";
import type { Graph, Target, World, Claim } from "./types.js";

// The numeric adapter preserves the original evaluator's range and ordinal
// checks. Only its resolve operation can propose admission of a measurement.
export function measurementGraph(input: EvaluationInput, previous?: Graph) {
  const evaluation = evaluate(input);
  const { snapshot: s } = input;
  const { principal, scope, unit } = s.context;
  const period = contextKey(s.context);
  const target = (p: Point): Target => ({
    subject: s.context.target,
    predicate: pointKey(p),
    period,
    unit,
    kind: "number",
  });
  const live = new Set(s.sources.map(refKey));
  const claims: Claim[] = s.observations
    .filter((o) => contextKey(o.context) === period && live.has(refKey(o.source)))
    .map((o) => ({
      target: target(o.point),
      value: { kind: "number", value: o.value, unit },
      source: o.source,
      proof: o.proof,
      observedAt: o.observedAt,
      expiresAt: o.expiresAt,
      origin:
        o.origin === "measured"
          ? "verified"
          : o.origin === "hypothesis"
            ? "hypothesis"
            : "estimate",
    }));
  const w: World = {
    scope: { principal, scope },
    revision: canonical([
      s.coverage,
      s.roots,
      s.comparison,
      evaluation.state.blocked,
      s.sources,
      s.definitions,
      s.observations.map((o) => [
        o.point,
        o.source,
        o.proof,
        o.observedAt,
        o.expiresAt ?? null,
        o.origin,
        o.value,
      ]),
    ]),
    asOf: s.asOf,
    coverage:
      s.coverage === "complete"
        ? "complete"
        : s.coverage === "partial"
          ? "partial"
          : s.coverage === "unavailable"
            ? "unavailable"
            : "denied",
    claims,
    edges: [],
    methods: [],
    sources: [...s.sources],
  };
  const usedSourceIds = new Set(w.sources.map((src) => src.id));
  const syntheticSource = (defId: string, version: string) => {
    let id = key("definition", defId);
    for (let n = 1; usedSourceIds.has(id); n++) id = key("definition", defId, n);
    usedSourceIds.add(id);
    return { id, version };
  };
  const relevant = new Set(evaluation.state.values.map((v) => v.intervalId));
  const q =
    evaluation.status === "candidate"
      ? evaluation.candidate
      : evaluation.status === "deferred"
        ? evaluation.question
        : undefined;
  const derivations: { from: Target; to: Target }[] = [];
  for (const d of s.definitions) {
    const split = d.split;
    if (!split) continue;
    const child = s.definitions.find(
      (c) => (c.id === d.before || c.id === d.after) && q?.intervalIds.includes(c.id),
    );
    if (child && q) derivations.push({ from: target(q.check.point), to: target(split) });
  }
  if (derivations.length) w.derivations = derivations;
  for (const id of q?.intervalIds ?? []) relevant.add(id);
  for (const d of s.definitions.filter((d) => relevant.has(d.id))) {
    const source = syntheticSource(d.id, d.version);
    w.sources.push(source);
    const split = d.split ?? (q?.intervalIds.includes(d.id) ? q.check.point : undefined);
    if (split)
      w.edges.push({
        id: d.id,
        version: d.version,
        source,
        from: d.id,
        to: s.context.target,
        period,
        relation: "split",
        requires: [{ target: target(split) }],
      });
    for (const v of evaluation.state.values.filter((v) => v.intervalId === d.id)) {
      claims.push({
        target: { subject: d.id, predicate: v.part, period, kind: "number", unit },
        value: { kind: "number", value: v.value, unit },
        source,
        proof: v.id,
        observedAt: s.asOf,
        origin: v.estimated ? "estimate" : "derived",
        roots: v.evidence,
      });
    }
  }
  const update = reconcileGraph({
    world: w,
    previous,
    changes: { forgotten: evaluation.state.blocked },
  });
  return { evaluation, ...update };
}
