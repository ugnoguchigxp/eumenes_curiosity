import { CONTRACT_VERSION } from "./contracts.js";
import { valueId } from "./identity.js";
import { named, valid, validRef } from "./shared.js";
import type {
  Comparison,
  Context,
  Definition,
  EvaluationInput,
  Point,
  Ref,
} from "./contracts.js";
export { valid };
const finite = Number.isFinite;
const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export const id = named;
const uint = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
export const ref = validRef;
const unique = (items: Ref[]) =>
  Array.isArray(items) &&
  items.every(ref) &&
  new Set(items.map((i) => i.id)).size === items.length;
const HOLDS = new Set([
  "unmeasured",
  "unavailable",
  "contradiction",
  "expired",
  "insufficient_scope",
  "stale",
  "mismatch",
  "not_measured",
  "limit",
  "cycle",
  "add_instrumentation",
  "equal",
  "budget",
  "no_impact",
  "no_method",
  "forgotten",
]);
export function context(c: Context) {
  return (
    obj(c) && [c.principal, c.scope, c.target, c.trace, c.clock, c.unit, c.condition].every(id)
  );
}
export const point = (p: Point) =>
  obj(p) && id(p.event) && (p.ordinal === undefined || uint(p.ordinal));
function comparison(c: Comparison) {
  return (
    obj(c) &&
    [c.purpose, c.metric, c.condition].every(id) &&
    finite(c.baseline) &&
    ["min", "max"].includes(c.direction)
  );
}
function definitions(defs: Definition[]) {
  valid(unique(defs), "definitions");
  for (const d of defs) {
    valid(
      id(d.purpose) &&
        point(d.start) &&
        point(d.end) &&
        (d.split === undefined || point(d.split)),
      "definitions",
    );
    valid(
      typeof d.instrumented === "boolean" &&
        finite(d.impact) &&
        d.impact >= 0 &&
        Array.isArray(d.updates) &&
        d.updates.every(id),
      "definitions",
    );
    valid(
      [d.before, d.after].every((x) => x === undefined || id(x)),
      "definitions",
    );
  }
}
export function validate(input: EvaluationInput) {
  valid(obj(input), "input");
  const { snapshot: s, previous, changes, limits: l } = input;
  valid(obj(s), "snapshot");
  valid(obj(l), "limits");
  valid(
    s.contractVersion === CONTRACT_VERSION &&
      context(s.context) &&
      finite(s.asOf) &&
      comparison(s.comparison) &&
      s.context.condition === s.comparison.condition,
    "snapshot",
  );
  valid(uint(l.maxNodes) && uint(l.maxDepth) && finite(l.maxCost) && l.maxCost >= 0, "limits");
  valid(
    ["complete", "partial", "unavailable", "denied", "protected", "disabled"].includes(
      s.coverage,
    ),
    "snapshot.coverage",
  );
  valid(
    Array.isArray(s.roots) &&
      s.roots.every(id) &&
      unique(s.sources) &&
      unique(s.methods) &&
      Array.isArray(s.hypotheses) &&
      Array.isArray(s.observations) &&
      Array.isArray(s.trials),
    "snapshot",
  );
  valid(
    s.hypotheses.every((h) => obj(h)) &&
      new Set(s.hypotheses.map((h) => h.id)).size === s.hypotheses.length,
    "snapshot.hypotheses",
  );
  definitions(s.definitions);
  if (s.reference !== undefined) {
    valid(obj(s.reference) && comparison(s.reference.comparison), "snapshot.reference");
    definitions(s.reference.definitions);
  }
  if (s.relatedGoal !== undefined) valid(ref(s.relatedGoal), "snapshot.relatedGoal");
  for (const o of s.observations) {
    valid(
      obj(o) &&
        context(o.context) &&
        point(o.point) &&
        ref(o.source) &&
        id(o.proof) &&
        finite(o.value) &&
        finite(o.observedAt) &&
        (o.expiresAt === undefined || finite(o.expiresAt)),
      "snapshot.observations",
    );
    valid(
      ["measured", "estimate", "derived", "hypothesis"].includes(o.origin),
      "snapshot.observations",
    );
  }
  for (const t of s.trials)
    valid(
      comparison(t) &&
        id(t.operationId) &&
        id(t.hypothesisId) &&
        finite(t.result) &&
        ref(t.source) &&
        Array.isArray(t.evidence) &&
        t.evidence.every(ref) &&
        Array.isArray(t.counterevidence) &&
        t.counterevidence.every(ref),
      "snapshot.trials",
    );
  for (const h of s.hypotheses)
    valid(
      [h.id, h.intervalId, h.decision].every(id) && ["before", "after"].includes(h.longer),
      "snapshot.hypotheses",
    );
  for (const m of s.methods) {
    valid(
      obj(m) &&
        [m.scope, m.sourceId, m.unit].every(id) &&
        Array.isArray(m.events) &&
        m.events.every(id) &&
        finite(m.cost) &&
        m.cost >= 0 &&
        typeof m.permitted === "boolean",
      "snapshot.methods",
    );
    valid(
      (m.kind === "direct" || m.kind === "reuse") &&
        ["exact_lookup", "aggregate"].includes(m.capability) &&
        ["trace", "trace_and_ordinal"].includes(m.input) &&
        ["number", "text"].includes(m.output) &&
        (m.expiresAt === undefined || finite(m.expiresAt)),
      "snapshot.methods",
    );
    if (m.asset !== undefined)
      valid(
        obj(m.asset) &&
          ref(m.asset.verification) &&
          ["incomplete_history", "inexact_match"].includes(m.asset.limitation) &&
          [m.asset.originalUse, m.asset.rejectedBecause, m.asset.verifiedVersion].every(id),
        "snapshot.methods.asset",
      );
  }
  if (changes !== undefined) {
    valid(obj(changes), "changes");
    for (const ids of [changes.changed, changes.revoked, changes.forgotten])
      if (ids !== undefined) valid(Array.isArray(ids) && ids.every(id), "changes");
  }
  if (previous !== undefined) {
    valid(obj(previous), "previous");
    valid(
      context(previous.context) &&
        Array.isArray(previous.blocked) &&
        previous.blocked.every(id) &&
        Array.isArray(previous.attempts) &&
        previous.attempts.every(
          (a) =>
            obj(a) &&
            id(a.operationKey) &&
            id(a.reason) &&
            HOLDS.has(a.reason) &&
            (a.sourceKey === undefined || id(a.sourceKey)),
        ) &&
        Array.isArray(previous.values) &&
        new Set(previous.values.map((v) => obj(v) && v.id)).size === previous.values.length &&
        Array.isArray(previous.reports) &&
        previous.reports.every(
          (r) =>
            obj(r) &&
            id(r.id) &&
            Array.isArray(r.evidence) &&
            r.evidence.every(ref) &&
            Array.isArray(r.dependsOn) &&
            r.dependsOn.every(id),
        ) &&
        new Set(previous.reports.map((r) => r.id)).size === previous.reports.length,
      "previous",
    );
    for (const value of previous.values) {
      valid(
        obj(value) &&
          value.id === valueId(previous.context, value.intervalId, value.part) &&
          id(value.intervalId) &&
          ref(value.definition) &&
          value.definition.id === value.intervalId &&
          Array.isArray(value.evidence) &&
          value.evidence.every(ref) &&
          finite(value.value) &&
          value.value >= 0 &&
          typeof value.estimated === "boolean" &&
          value.unit === previous.context.unit &&
          Array.isArray(value.inputs) &&
          value.inputs.every(finite) &&
          ["total", "before", "after"].includes(value.part),
        "previous.values",
      );
      const { inputs, part } = value;
      valid(inputs.length === (part === "total" ? 2 : 3), "previous.values.inputs");
      const start = inputs[0]!,
        mid = inputs[1]!,
        end = inputs.at(-1)!;
      const total = end - start;
      valid(start <= mid && mid <= end && finite(total), "previous.values.inputs");
      const length = part === "before" ? mid - start : part === "after" ? end - mid : total;
      valid(
        value.value === length &&
          value.fraction === (part !== "total" && total > 0 ? length / total : undefined),
        "previous.values",
      );
    }
    if (previous.open !== undefined)
      valid(
        obj(previous.open) &&
          id(previous.open.operationKey) &&
          id(previous.open.questionId) &&
          Array.isArray(previous.open.evidence) &&
          previous.open.evidence.every(ref),
        "previous.open",
      );
  }
}
