import { canonical, compare, key, named, refKey, references, valid, validRef } from "../shared.js";
export { named, validRef };
import type {
  Answer,
  Assessment,
  Claim,
  Graph,
  Premise,
  GraphScope,
  Target,
  Ref,
  Method,
  World,
  Proposition,
  Requirement,
  Link,
} from "./types.js";

const TARGET_KINDS = ["boolean", "string", "entity", "number"];
export const sameScope = (a: GraphScope, b: GraphScope) =>
  a.principal === b.principal && a.scope === b.scope;
export function manyEntityKey(t: Target) {
  return key(
    t.subject,
    t.predicate,
    "entity",
    null,
    t.condition ?? null,
    t.period ?? null,
    null,
    true,
  );
}
export function memberTarget(manyTarget: Target, entityId: string): Target {
  const { many: _, ...base } = manyTarget;
  return { ...base, kind: "boolean", object: entityId };
}
export function isLiveVerified(c: Claim, at: number): boolean {
  return (
    (c.origin === "verified" || (c.origin === "derived" && !!c.roots?.length)) &&
    c.observedAt <= at &&
    (c.expiresAt === undefined || c.expiresAt > at)
  );
}
export function checkTarget(t: Target) {
  valid(!!t && typeof t === "object", "target");
  valid(named(t.subject), "target.subject");
  valid(named(t.predicate), "target.predicate");
  valid(TARGET_KINDS.includes(t.kind), "target.kind");
  valid(t.condition === undefined || named(t.condition), "target.condition");
  valid(t.period === undefined || named(t.period), "target.period");
  valid(t.object === undefined || named(t.object), "target.object");
  valid(t.kind === "number" ? named(t.unit) : t.unit === undefined, "target.unit");
  valid(t.object === undefined || t.kind === "boolean", "target.object");
  valid(t.many === undefined || typeof t.many === "boolean", "target.many");
}
export function validTarget(t: Target): boolean {
  return (
    !!t &&
    typeof t === "object" &&
    named(t.subject) &&
    named(t.predicate) &&
    TARGET_KINDS.includes(t.kind) &&
    (t.condition === undefined || named(t.condition)) &&
    (t.period === undefined || named(t.period)) &&
    (t.object === undefined || (named(t.object) && t.kind === "boolean")) &&
    (t.kind === "number" ? named(t.unit) : t.unit === undefined) &&
    (t.many === undefined || typeof t.many === "boolean")
  );
}
export function sameTarget(a: Target, b: Target): boolean {
  return validTarget(a) && validTarget(b) && targetKey(a) === targetKey(b);
}
export function targetKey(t: Target) {
  checkTarget(t);
  return key(
    t.subject,
    t.predicate,
    t.kind,
    t.object ?? null,
    t.condition ?? null,
    t.period ?? null,
    t.unit ?? null,
    !!t.many,
  );
}
export function propositionId(s: GraphScope, t: Target) {
  valid(named(s.principal), "scope.principal");
  valid(named(s.scope), "scope.scope");
  return key("proposition", s.principal, s.scope, targetKey(t));
}
export function accepts(t: Target, a: Answer) {
  if (!a || a.kind !== t.kind) return false;
  switch (a.kind) {
    case "number":
      return Number.isFinite(a.value) && a.unit === t.unit;
    case "string":
      return named(a.value);
    case "entity":
      return named(a.entityId);
    case "boolean":
      return typeof a.value === "boolean";
    default:
      return false;
  }
}
export function validError(t: Target, error: number | undefined) {
  return error === undefined || (t.kind === "number" && Number.isFinite(error) && error >= 0);
}
function checkPremises(items: Premise[], field: string) {
  valid(Array.isArray(items) && items.length, field);
  for (const d of items) {
    valid(d && validRef(d.source) && named(d.proof), field);
    checkTarget(d.target);
    valid(accepts(d.target, d.value), field + ".value");
  }
}
/**
 * Rows deduplicated by identity and sorted by it. Zero or one row needs no
 * comparison, so the identity is not even computed for them.
 */
export function ordered<T>(rows: T[], identity: (row: T) => string = canonical) {
  if (rows.length < 2) return [...rows];
  const unique = new Map<string, T>();
  let text = true;
  for (const row of rows) {
    const id = identity(row);
    if (typeof id !== "string") text = false;
    unique.set(id, row);
  }
  // Without a comparator strings sort by UTF-16 code units, exactly as `compare` does.
  const keys = [...unique.keys()];
  return (text ? keys.sort() : keys.sort(compare)).map((k) => unique.get(k)!);
}
export function checkWorld(w: World) {
  valid(!!w && typeof w === "object", "world");
  valid(!!w.scope && typeof w.scope === "object", "world.scope");
  valid(named(w.scope.principal), "world.scope.principal");
  valid(named(w.scope.scope), "world.scope.scope");
  valid(named(w.revision), "world.revision");
  valid(Number.isFinite(w.asOf), "world.asOf");
  valid(
    ["complete", "partial", "denied", "unavailable"].includes(w.coverage),
    "world.coverage",
  );
  valid(
    w.coverageReasons === undefined ||
      (Array.isArray(w.coverageReasons) && w.coverageReasons.every(named)),
    "world.coverageReasons",
  );
  valid(
    w.gaps === undefined ||
      (Array.isArray(w.gaps) &&
        w.gaps.every((g) => !!g && typeof g === "object" && named(g.edgeId) && named(g.kind))),
    "world.gaps",
  );
  for (const [field, list] of [
    ["world.sources", w.sources],
    ["world.methods", w.methods],
    ["world.edges", w.edges],
  ] as const)
    valid(
      Array.isArray(list) &&
        list.every(validRef) &&
        new Set(list.map((r) => r.id)).size === list.length,
      field,
    );
  valid(Array.isArray(w.claims), "world.claims");
  for (const c of w.claims) {
    valid(!!c && typeof c === "object", "claim");
    checkTarget(c.target);
    valid(accepts(c.target, c.value), "claim.value");
    valid(validRef(c.source), "claim.source");
    valid(named(c.proof), "claim.proof");
    valid(Number.isFinite(c.observedAt), "claim.observedAt");
    valid(["verified", "estimate", "hypothesis", "derived"].includes(c.origin), "claim.origin");
    valid(
      c.scope === undefined ||
        (!!c.scope &&
          typeof c.scope === "object" &&
          named(c.scope.principal) &&
          named(c.scope.scope)),
      "claim.scope",
    );
    valid(c.expiresAt === undefined || Number.isFinite(c.expiresAt), "claim.expiresAt");
    valid(c.priority === undefined || Number.isFinite(c.priority), "claim.priority");
    valid(
      c.roots === undefined || (Array.isArray(c.roots) && c.roots.every(validRef)),
      "claim.roots",
    );
    valid(c.exhaustive === undefined || typeof c.exhaustive === "boolean", "claim.exhaustive");
    valid(validError(c.target, c.errorBound), "claim.errorBound");
    if (c.dependencies !== undefined) {
      valid(c.origin === "derived" && !!c.roots?.length, "claim.dependencies");
      checkPremises(c.dependencies, "claim.dependencies");
    }
  }
  for (const e of w.edges) {
    valid(!!e && typeof e === "object", "edge");
    valid([e.from, e.to, e.relation].every(named), "edge.from/to/relation");
    valid(validRef(e.source), "edge.source");
    valid(e.observedAt === undefined || Number.isFinite(e.observedAt), "edge.observedAt");
    valid(e.period === undefined || named(e.period), "edge.period");
    valid(
      e.status === undefined || ["active", "disputed", "candidate"].includes(e.status),
      "edge.status",
    );
    valid(
      e.freshness === undefined || ["fresh", "stale", "unknown"].includes(e.freshness),
      "edge.freshness",
    );
    valid(
      e.impact === undefined || (Number.isFinite(e.impact) && e.impact >= 0),
      "edge.impact",
    );
    valid(e.expiresAt === undefined || Number.isFinite(e.expiresAt), "edge.expiresAt");
    valid(
      e.requires === undefined ||
        (Array.isArray(e.requires) && e.requires.every((r) => !!r && typeof r === "object")),
      "edge.requires",
    );
    valid(
      e.condition === undefined || (!!e.condition && typeof e.condition === "object"),
      "edge.condition",
    );
    for (const r of [...(e.requires ?? []), ...(e.condition ? [e.condition] : [])]) {
      checkTarget(r.target);
      valid(!r.equals || accepts(r.target, r.equals), "edge.requirement.equals");
    }
  }
  valid(w.proposals === undefined || Array.isArray(w.proposals), "world.proposals");
  for (const p of w.proposals ?? []) {
    valid(p && Array.isArray(p.basis) && p.basis.every(validRef), "proposal.basis");
    checkTarget(p.anchor);
    checkTarget(p.target);
    if (p.premises !== undefined) {
      checkPremises(p.premises, "proposal.premises");
      valid(
        p.premises.every((d) =>
          p.basis.some((b) => b.id === d.source.id && b.version === d.source.version),
        ),
        "proposal.premises.basis",
      );
    }
    valid(p.caseRef === undefined || validRef(p.caseRef), "proposal.caseRef");
    valid(
      p.learningKey === undefined ||
        (named(p.learningKey) && !!p.caseRef && p.recordedAt !== undefined),
      "proposal.learningKey",
    );
    valid(
      p.analogyKey === undefined ||
        (named(p.analogyKey) && !!p.caseRef && p.recordedAt !== undefined),
      "proposal.analogyKey",
    );
    valid(p.recordedAt === undefined || Number.isFinite(p.recordedAt), "proposal.recordedAt");
    valid(
      p.hypothesisIds === undefined ||
        (!!p.caseRef &&
          Array.isArray(p.hypothesisIds) &&
          p.hypothesisIds.every(named) &&
          new Set(p.hypothesisIds).size === p.hypothesisIds.length),
      "proposal.hypothesisIds",
    );
    valid(p.assumption === undefined || accepts(p.target, p.assumption), "proposal.assumption");
    valid(p.comparison === undefined || named(p.comparison), "proposal.comparison");
    valid(
      p.alternatives === undefined ||
        (Array.isArray(p.alternatives) &&
          p.alternatives.every(
            (a) =>
              a &&
              named(a.id) &&
              named(a.decision) &&
              accepts(p.target, a.prediction) &&
              (a.decisionId === undefined || named(a.decisionId)) &&
              (!p.hypothesisIds || p.hypothesisIds.includes(a.id)) &&
              (a.interval === undefined ||
                (a.interval &&
                  a.prediction.kind === "number" &&
                  Number.isFinite(a.interval.min) &&
                  Number.isFinite(a.interval.max) &&
                  a.interval.min <= a.prediction.value &&
                  a.prediction.value <= a.interval.max)),
          ) &&
          new Set(p.alternatives.map((a) => a.id)).size === p.alternatives.length),
      "proposal.alternatives",
    );
    valid(
      p.trials === undefined ||
        (Array.isArray(p.trials) &&
          p.trials.every(
            (t) =>
              t &&
              validRef(t.source) &&
              [t.operationId, t.hypothesisId, t.comparison].every(named) &&
              ["unchanged", "improved", "evidence", "refuted"].includes(t.outcome),
          )),
      "proposal.trials",
    );
  }
  for (const m of w.methods) {
    valid(!!m && typeof m === "object", "method");
    valid(
      [m.period, m.condition, m.object, m.page].every((v) => v === undefined || named(v)) &&
        (m.many === undefined || typeof m.many === "boolean"),
      "method.constraints",
    );
    valid(
      m.origins === undefined || (Array.isArray(m.origins) && m.origins.every(validRef)),
      "method.origins",
    );
    valid([m.scope, m.predicate, m.sourceId].every(named), "method.scope/predicate/sourceId");
    valid(TARGET_KINDS.includes(m.output), "method.output");
    valid(m.unit === undefined || named(m.unit), "method.unit");
    valid(Number.isFinite(m.cost) && m.cost >= 0, "method.cost");
    valid(m.expiresAt === undefined || Number.isFinite(m.expiresAt), "method.expiresAt");
    valid(["direct", "reuse"].includes(m.kind), "method.kind");
    valid(typeof m.permitted === "boolean", "method.permitted");
    valid(m.inputs === undefined || Array.isArray(m.inputs), "method.inputs");
    m.inputs?.forEach(checkTarget);
  }
  valid(w.derivations === undefined || Array.isArray(w.derivations), "world.derivations");
  for (const d of w.derivations ?? []) {
    valid(d, "world.derivations");
    checkTarget(d.from);
    checkTarget(d.to);
  }
}
export function checkPreviousGraph(g: Graph) {
  valid(!!g && typeof g === "object", "previous");
  valid(!!g.scope && typeof g.scope === "object", "previous.scope");
  valid(named(g.scope.principal), "previous.scope.principal");
  valid(named(g.scope.scope), "previous.scope.scope");
  valid(named(g.revision), "previous.revision");
  valid(Number.isFinite(g.asOf), "previous.asOf");
  valid(
    ["complete", "partial", "denied", "unavailable"].includes(g.coverage),
    "previous.coverage",
  );
  valid(Array.isArray(g.sources) && g.sources.every(validRef), "previous.sources");
  valid(Array.isArray(g.blocked) && g.blocked.every(named), "previous.blocked");
  valid(Array.isArray(g.nodes), "previous.nodes");
  for (const n of g.nodes) {
    valid(!!n && typeof n === "object" && named(n.id), "previous.nodes");
    valid(
      ["open", "tentative", "settled", "disputed"].includes(n.status),
      "previous.nodes.status",
    );
    valid(validTarget(n.target), "previous.nodes.target");
    valid(Array.isArray(n.basis) && n.basis.every(validRef), "previous.nodes.basis");
    valid(
      Array.isArray(n.evidence) &&
        Array.isArray(n.history) &&
        Array.isArray(n.reasons) &&
        Array.isArray(n.contrasts) &&
        Array.isArray(n.proposals) &&
        Array.isArray(n.methods) &&
        Array.isArray(n.answers),
      "previous.nodes",
    );
  }
  valid(Array.isArray(g.links), "previous.links");
  valid(Array.isArray(g.attempts), "previous.attempts");
  if (g.cursor !== undefined) {
    valid(
      !!g.cursor &&
        typeof g.cursor === "object" &&
        named(g.cursor.revision) &&
        Number.isSafeInteger(g.cursor.offset) &&
        g.cursor.offset >= 0 &&
        Number.isSafeInteger(g.cursor.expanded) &&
        g.cursor.expanded >= 0,
      "previous.cursor",
    );
  }
}
export function usable(m: Method, t: Target, w: World, current: (r: Ref) => boolean) {
  if (
    !m.permitted ||
    m.scope !== w.scope.scope ||
    m.predicate !== t.predicate ||
    m.output !== t.kind ||
    m.unit !== t.unit ||
    (m.subject !== undefined && m.subject !== t.subject) ||
    (m.period !== undefined && m.period !== t.period) ||
    (m.condition !== undefined && m.condition !== t.condition) ||
    (m.object !== undefined && m.object !== t.object) ||
    (m.many !== undefined && m.many !== !!t.many) ||
    (m.origins && !m.origins.every(current)) ||
    (m.expiresAt !== undefined && m.expiresAt <= w.asOf) ||
    !w.sources.some((s) => s.id === m.sourceId && current(s))
  )
    return false;
  const a = m.asset;
  return (
    m.kind === "direct" ||
    !!(
      a &&
      a.verifiedVersion === m.version &&
      a.limitation === "incomplete_history" &&
      [a.originalUse, a.rejectedBecause].every(named) &&
      current(a.verification)
    )
  );
}
export const refsOf = (c: Claim) =>
  references(c.source, ...(c.roots ?? []), ...(c.dependencies?.map((d) => d.source) ?? []));
export function assess(t: Target, rows: Claim[], at: number): Assessment {
  const verified = rows.filter((c) => isLiveVerified(c, at));
  if (!verified.length)
    return {
      status: rows.some((c) => c.origin === "hypothesis" || c.origin === "estimate")
        ? "tentative"
        : "open",
      answers: [],
    };
  const priority = verified.reduce((v, c) => Math.max(v, c.priority ?? 0), -Infinity);
  const top = verified.filter((c) => (c.priority ?? 0) === priority);
  const answers = ordered(top.map((c) => c.value));
  if (!t.many && answers.length > 1) return { status: "disputed", answers: [] };
  if (t.many && top.some((c) => c.exhaustive === true)) {
    const bySource = new Map<string, { members: Set<string>; exhaustive: boolean }>();
    for (const c of top) {
      const k = refKey(c.source);
      const entry = bySource.get(k) ?? { members: new Set<string>(), exhaustive: false };
      entry.members.add(canonical(c.value));
      if (c.exhaustive === true) entry.exhaustive = true;
      bySource.set(k, entry);
    }
    for (const entry of bySource.values())
      if (entry.exhaustive && entry.members.size < answers.length)
        return { status: "disputed", answers: [] };
    return { status: "settled", answers };
  }
  return {
    status: t.many && !top.some((c) => c.exhaustive === true) ? "open" : "settled",
    answers,
  };
}
export function truth(n: Proposition, equals?: Requirement["equals"]): Link["state"] {
  if (n.status !== "settled") return "unknown";
  if (!equals) return "satisfied";
  const wanted = n.answers.length ? canonical(equals) : "";
  return n.answers.some((a) => canonical(a) === wanted) ? "satisfied" : "violated";
}
