import type {
  Definition,
  Derived,
  EvaluationInput,
  Hold,
  Point,
  Question,
  Ref,
  Snapshot,
  State,
} from "./contracts.js";
import {
  key,
  matches,
  pointKey,
  questionId,
  refKey,
  references,
  revision,
  sorted,
  valueId,
} from "./identity.js";
import { reader, type Reading } from "./readings.js";

function splitOf(s: Snapshot, d: Definition): Point | undefined {
  if (d.split) return d.split;
  const other = s.reference;
  if (!other || !matches(other.comparison, s.comparison)) return;
  return other.definitions.find(
    (x) =>
      refKey(x) === refKey(d) &&
      x.purpose === d.purpose &&
      pointKey(x.start) === pointKey(d.start) &&
      pointKey(x.end) === pointKey(d.end),
  )?.split;
}

// Each fraction depends on the entire parent. The parent length itself has
// only two dependencies and survives a correction of the split point.
function derive(
  s: Snapshot,
  d: Definition,
  part: Derived["part"],
  start: Reading,
  end: Reading,
  cache: Map<string, Derived>,
  cachedOnly: boolean,
  middle?: Reading,
): Derived | undefined {
  const id = valueId(s.context, d.id, part);
  const evidence = references(...start.refs, ...end.refs, ...(middle?.refs ?? []));
  const inputs = middle ? [start.value, middle.value, end.value] : [start.value, end.value];
  const estimated = start.estimated || end.estimated || !!middle?.estimated;
  const cached = cache.get(id);
  if (
    cached &&
    refKey(cached.definition) === refKey(d) &&
    cached.estimated === estimated &&
    key(cached.inputs, cached.evidence.map(refKey)) === key(inputs, evidence.map(refKey))
  )
    return cached;
  if (cachedOnly) return;
  const total = end.value - start.value;
  const value = middle
    ? part === "before"
      ? middle.value - start.value
      : end.value - middle.value
    : total;
  const derived = {
    id,
    inputs,
    intervalId: d.id,
    part,
    value,
    unit: s.context.unit,
    estimated,
    evidence,
    definition: revision(d),
    ...(middle && total > 0 ? { fraction: value / total } : {}),
  };
  cache.set(id, derived);
  return derived;
}

export function measure(input: EvaluationInput, blocked: Set<string>, old?: State) {
  const { snapshot: s, limits } = input;
  const definitions = new Map(s.definitions.map((d) => [d.id, d]));
  const previous = new Map(old?.values.map((v) => [v.id, v]));
  const cache = new Map(previous);
  const values = new Map<string, Derived>();
  const questions: Question[] = [],
    holds: Hold[] = [];
  const expanded = new Set<string>();
  let nodeLimited = false;
  let anyLimited = false;
  const read = reader(s, blocked);
  function walk(root: string, local: Derived[]): Hold | undefined {
    const path = new Set<string>();
    let id: string | undefined = root,
      evidence: Ref[] = [],
      deps: Ref[] = [];
    let expected: [Point, Point] | undefined;
    let depthLimited = false;
    while (id) {
      if (path.has(id)) return "cycle";
      // Exhaustion freezes expansion. Only check dependencies of already
      // confirmed values, never create new values or questions on this path.
      if (!expanded.has(id) && expanded.size >= limits.maxNodes) nodeLimited = true;
      if (path.size > limits.maxDepth) depthLimited = true;
      const limited = nodeLimited || depthLimited;
      if (limited) anyLimited = true;
      if (limited) {
        if (!previous.has(valueId(s.context, id, path.size ? "before" : "total"))) return;
      } else expanded.add(id);
      const d: Definition | undefined = definitions.get(id);
      if (!d || d.purpose !== s.comparison.purpose) return "insufficient_scope";
      if (
        expected &&
        (pointKey(d.start) !== pointKey(expected[0]) ||
          pointKey(d.end) !== pointKey(expected[1]))
      )
        return "mismatch";
      path.add(id);
      const start = read(d.start),
        end = read(d.end);
      if (typeof start === "string") return start;
      if (typeof end === "string") return end;
      const lo = start.value,
        hi = end.value;
      if (hi < lo || !Number.isFinite(hi - lo)) return "contradiction";
      if (path.size === 1) {
        const total = derive(s, d, "total", start, end, cache, limited);
        if (!total) return;
        local.push(total);
      }
      if (!limited) {
        evidence = references(...evidence, ...start.refs, ...end.refs);
        deps = references(...deps, d);
      } else if (!previous.has(valueId(s.context, d.id, "before"))) return;
      const split = splitOf(s, d);
      if (!split) return "add_instrumentation";
      if (pointKey(d.start) === pointKey(split) || pointKey(d.end) === pointKey(split))
        return "cycle";
      const middle = read(split);
      if (typeof middle === "string") {
        if (limited) return;
        if (middle !== "unmeasured") return middle;
        if (!d.instrumented) return "add_instrumentation";
        if (start.estimated || end.estimated) return "not_measured";
        questions.push({
          origin: "curiosity",
          questionId: questionId(s.context, split),
          // Revisions are checked on adoption. An unchanged lookup needs no new receipt.
          inputVersion: key(lo, hi, pointKey(d.start), pointKey(d.end)),
          ...(s.relatedGoal ? { relatedGoal: revision(s.relatedGoal) } : {}),
          evidence,
          definitions: deps,
          intervalIds: [d.id],
          reasons: ["missing_observation"],
          hypotheses: [],
          check: {
            context: { ...s.context },
            point: { ...split },
            min: lo,
            max: hi,
            type: "finite_number",
            origin: "measured",
          },
          impact: d.impact,
          updates: sorted(d.updates),
        });
        return;
      }
      if (middle.value < lo || middle.value > hi) return "contradiction";
      const before = derive(s, d, "before", start, end, cache, limited, middle);
      const after = derive(s, d, "after", start, end, cache, limited, middle);
      if (!before || !after) return;
      local.push(before, after);
      if (before.estimated || after.estimated) return "not_measured";
      if (!d.before && !d.after) return;
      if (before.value === after.value) return "equal";
      const first = before.value > after.value;
      id = first ? d.before : d.after;
      expected = first ? [d.start, split] : [split, d.end];
      if (!limited) evidence = references(...evidence, ...middle.refs);
    }
  }
  if (s.coverage !== "complete") holds.push("insufficient_scope");
  else
    for (const root of sorted(s.roots)) {
      const local: Derived[] = [];
      const reason = walk(root, local);
      if (reason) holds.push(reason);
      if (reason !== "cycle") for (const v of local) values.set(v.id, v);
      if (nodeLimited && !previous.size) break;
    }
  if (anyLimited) holds.push("limit");
  const unique = [...values.values()];
  return {
    questions,
    values: unique,
    inspected: expanded.size,
    holds,
    recomputed: unique.filter((v) => previous.get(v.id) !== v).map((v) => v.id),
  };
}
