import { CONTRACT_VERSION } from "./contracts.js";
import { valueId } from "./identity.js";
import type {
  Comparison,
  Context,
  Definition,
  EvaluationInput,
  Point,
  Ref,
} from "./contracts.js";
/** `reason` is a field path such as "world.scope", never an input value. */
export function valid(ok: unknown, reason?: string): asserts ok {
  if (!ok)
    throw new TypeError(
      reason ? `Invalid curiosity input: ${reason}` : "Invalid curiosity input",
    );
}
const finite = Number.isFinite;
const id = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const uint = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
const ref = (r: Ref) => id(r.id) && id(r.version);
const unique = (items: Ref[]) =>
  items.every(ref) && new Set(items.map((i) => i.id)).size === items.length;
export function context(c: Context) {
  return [c.principal, c.scope, c.target, c.trace, c.clock, c.unit, c.condition].every(id);
}
export const point = (p: Point) => id(p.event) && (p.ordinal === undefined || uint(p.ordinal));
function comparison(c: Comparison) {
  return (
    [c.purpose, c.metric, c.condition].every(id) &&
    finite(c.baseline) &&
    ["min", "max"].includes(c.direction)
  );
}
function definitions(defs: Definition[]) {
  valid(unique(defs));
  for (const d of defs) {
    valid(
      id(d.purpose) &&
        point(d.start) &&
        point(d.end) &&
        (d.split === undefined || point(d.split)),
    );
    valid(
      typeof d.instrumented === "boolean" &&
        finite(d.impact) &&
        d.impact >= 0 &&
        d.updates.every(id),
    );
    valid([d.before, d.after].every((x) => x === undefined || id(x)));
  }
}
export function validate({ snapshot: s, previous, changes, limits: l }: EvaluationInput) {
  valid(
    s.contractVersion === CONTRACT_VERSION &&
      context(s.context) &&
      finite(s.asOf) &&
      comparison(s.comparison) &&
      s.context.condition === s.comparison.condition,
  );
  valid(uint(l.maxNodes) && uint(l.maxDepth) && finite(l.maxCost) && l.maxCost >= 0);
  valid(
    ["complete", "partial", "unavailable", "denied", "protected", "disabled"].includes(
      s.coverage,
    ),
  );
  valid(s.roots.every(id) && unique(s.sources) && unique(s.methods));
  valid(new Set(s.hypotheses.map((h) => h.id)).size === s.hypotheses.length);
  definitions(s.definitions);
  if (s.reference) {
    valid(comparison(s.reference.comparison));
    definitions(s.reference.definitions);
  }
  if (s.relatedGoal) valid(ref(s.relatedGoal));
  for (const o of s.observations) {
    valid(
      context(o.context) &&
        point(o.point) &&
        ref(o.source) &&
        id(o.proof) &&
        finite(o.value) &&
        finite(o.observedAt) &&
        (o.expiresAt === undefined || finite(o.expiresAt)),
    );
    valid(["measured", "estimate", "derived", "hypothesis"].includes(o.origin));
  }
  for (const t of s.trials)
    valid(
      comparison(t) &&
        id(t.operationId) &&
        id(t.hypothesisId) &&
        finite(t.result) &&
        ref(t.source) &&
        t.evidence.every(ref) &&
        t.counterevidence.every(ref),
    );
  for (const h of s.hypotheses)
    valid([h.id, h.intervalId, h.decision].every(id) && ["before", "after"].includes(h.longer));
  for (const m of s.methods) {
    valid(
      [m.scope, m.sourceId, m.unit].every(id) &&
        m.events.every(id) &&
        finite(m.cost) &&
        m.cost >= 0 &&
        typeof m.permitted === "boolean",
    );
    valid(
      (m.kind === "direct" || m.kind === "reuse") &&
        ["exact_lookup", "aggregate"].includes(m.capability) &&
        ["trace", "trace_and_ordinal"].includes(m.input) &&
        ["number", "text"].includes(m.output) &&
        (m.expiresAt === undefined || finite(m.expiresAt)),
    );
    if (m.asset)
      valid(
        ref(m.asset.verification) &&
          ["incomplete_history", "inexact_match"].includes(m.asset.limitation) &&
          [m.asset.originalUse, m.asset.rejectedBecause, m.asset.verifiedVersion].every(id),
      );
  }
  for (const ids of [changes?.changed, changes?.revoked, changes?.forgotten])
    if (ids !== undefined) valid(ids.every(id));
  if (previous) {
    valid(
      context(previous.context) &&
        previous.blocked.every(id) &&
        previous.attempts.every(
          (a) =>
            id(a.operationKey) &&
            id(a.reason) &&
            (a.sourceKey === undefined || id(a.sourceKey)),
        ) &&
        new Set(previous.values.map((v) => v.id)).size === previous.values.length &&
        previous.reports.every(
          (r) => id(r.id) && r.evidence.every(ref) && r.dependsOn.every(id),
        ) &&
        new Set(previous.reports.map((r) => r.id)).size === previous.reports.length,
    );
    for (const value of previous.values) {
      valid(
        value.id === valueId(previous.context, value.intervalId, value.part) &&
          id(value.intervalId) &&
          ref(value.definition) &&
          value.definition.id === value.intervalId &&
          value.evidence.every(ref) &&
          finite(value.value) &&
          value.value >= 0 &&
          typeof value.estimated === "boolean" &&
          value.unit === previous.context.unit &&
          value.inputs.every(finite) &&
          ["total", "before", "after"].includes(value.part),
      );
      const { inputs, part } = value;
      valid(inputs.length === (part === "total" ? 2 : 3));
      const start = inputs[0]!,
        mid = inputs[1]!,
        end = inputs.at(-1)!;
      const total = end - start;
      valid(start <= mid && mid <= end && finite(total));
      const length = part === "before" ? mid - start : part === "after" ? end - mid : total;
      valid(
        value.value === length &&
          value.fraction === (part !== "total" && total > 0 ? length / total : undefined),
      );
    }
    if (previous.open)
      valid(
        id(previous.open.operationKey) &&
          id(previous.open.questionId) &&
          previous.open.evidence.every(ref),
      );
  }
}
