import { canonical, compare, key, references } from "../identity.js";
import { valid } from "../validate.js";
import type {
  Answer,
  Assessment,
  Claim,
  GraphScope,
  Target,
  Ref,
  Method,
  World,
  Proposition,
  Requirement,
  Link,
} from "./types.js";

export const named = (x: unknown) =>
  typeof x === "string" &&
  // A printable ASCII first character is never whitespace, so skip trimming.
  ((x.charCodeAt(0) > 32 && x.charCodeAt(0) < 127) || !!x.trim());
export function validRef(r: Ref) {
  return !!r && named(r.id) && named(r.version);
}
const TARGET_KINDS = ["boolean", "string", "entity", "number"];
export const sameScope = (a: GraphScope, b: GraphScope) =>
  a.principal === b.principal && a.scope === b.scope;
export function targetKey(t: Target) {
  valid(t, "target");
  valid(named(t.subject), "target.subject");
  valid(named(t.predicate), "target.predicate");
  valid(TARGET_KINDS.includes(t.kind), "target.kind");
  valid(t.condition === undefined || named(t.condition), "target.condition");
  valid(t.period === undefined || named(t.period), "target.period");
  valid(t.object === undefined || named(t.object), "target.object");
  valid(t.kind === "number" ? named(t.unit) : t.unit === undefined, "target.unit");
  valid(t.object === undefined || t.kind === "boolean", "target.object");
  valid(t.many === undefined || typeof t.many === "boolean", "target.many");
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
  valid(w.scope, "world.scope");
  valid(named(w.scope.principal), "world.scope.principal");
  valid(named(w.scope.scope), "world.scope.scope");
  valid(named(w.revision), "world.revision");
  valid(Number.isFinite(w.asOf), "world.asOf");
  valid(
    ["complete", "partial", "denied", "unavailable"].includes(w.coverage),
    "world.coverage",
  );
  for (const [field, list] of [
    ["world.sources", w.sources],
    ["world.methods", w.methods],
    ["world.edges", w.edges],
  ] as const)
    valid(list.every(validRef) && new Set(list.map((r) => r.id)).size === list.length, field);
  for (const c of w.claims) {
    targetKey(c.target);
    valid(accepts(c.target, c.value), "claim.value");
    valid(validRef(c.source), "claim.source");
    valid(named(c.proof), "claim.proof");
    valid(Number.isFinite(c.observedAt), "claim.observedAt");
    valid(["verified", "estimate", "hypothesis", "derived"].includes(c.origin), "claim.origin");
    valid(c.expiresAt === undefined || Number.isFinite(c.expiresAt), "claim.expiresAt");
    valid(c.priority === undefined || Number.isFinite(c.priority), "claim.priority");
    valid(!c.roots || c.roots.every(validRef), "claim.roots");
    valid(c.exhaustive === undefined || typeof c.exhaustive === "boolean", "claim.exhaustive");
  }
  for (const e of w.edges) {
    valid([e.from, e.to, e.relation].every(named), "edge.from/to/relation");
    valid(validRef(e.source), "edge.source");
    valid(
      e.impact === undefined || (Number.isFinite(e.impact) && e.impact >= 0),
      "edge.impact",
    );
    valid(e.expiresAt === undefined || Number.isFinite(e.expiresAt), "edge.expiresAt");
    for (const r of [...(e.requires ?? []), ...(e.condition ? [e.condition] : [])]) {
      targetKey(r.target);
      valid(!r.equals || accepts(r.target, r.equals), "edge.requirement.equals");
    }
  }
  valid(w.proposals === undefined || Array.isArray(w.proposals), "world.proposals");
  for (const p of w.proposals ?? []) {
    valid(p && Array.isArray(p.basis) && p.basis.every(validRef), "proposal.basis");
    targetKey(p.anchor);
    targetKey(p.target);
    valid(p.assumption === undefined || accepts(p.target, p.assumption), "proposal.assumption");
    valid(p.comparison === undefined || named(p.comparison), "proposal.comparison");
    valid(
      p.alternatives === undefined ||
        (Array.isArray(p.alternatives) &&
          p.alternatives.every(
            (a) => a && named(a.id) && named(a.decision) && accepts(p.target, a.prediction),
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
    valid([m.scope, m.predicate, m.sourceId].every(named), "method.scope/predicate/sourceId");
    valid(Number.isFinite(m.cost) && m.cost >= 0, "method.cost");
    valid(m.expiresAt === undefined || Number.isFinite(m.expiresAt), "method.expiresAt");
    valid(["direct", "reuse"].includes(m.kind), "method.kind");
    valid(typeof m.permitted === "boolean", "method.permitted");
    m.inputs?.forEach(targetKey);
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
export const refsOf = (c: Claim) => references(c.source, ...(c.roots ?? []));
export function assess(t: Target, rows: Claim[], at: number): Assessment {
  const verified = rows.filter(
    (c) =>
      (c.origin === "verified" || (c.origin === "derived" && !!c.roots?.length)) &&
      c.observedAt <= at &&
      (c.expiresAt === undefined || c.expiresAt > at),
  );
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
