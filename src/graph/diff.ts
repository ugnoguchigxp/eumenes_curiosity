import { canonical, sorted } from "../shared.js";
import { ordered } from "./model.js";
import { expired, type Known, type Run } from "./run.js";
import type { Claim, Graph, GraphRevision, Link } from "./types.js";

/**
 * True only when `canonical(a) === canonical(b)` is certain. Plain JSON data is
 * compared structurally; anything else answers false so callers fall back to the
 * canonical strings.
 */
function same(a: unknown, b: unknown, known?: Known): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i], known)) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  if (typeof x.toJSON === "function" || typeof y.toJSON === "function") return false;
  const xKeys = Object.keys(x);
  const yKeys = Object.keys(y);
  if (xKeys.length !== yKeys.length) return false;
  for (const k of xKeys) {
    if (!Object.hasOwn(y, k)) return false;
    const seen = known && k === "evidence" ? known.get(x[k] as object) : undefined;
    if (seen && seen.other === y[k]) {
      if (!seen.equal) return false;
    } else if (!same(x[k], y[k])) return false;
  }
  return true;
}

const equalJson = (a: unknown, b: unknown, known?: Known) =>
  same(a, b, known) || canonical(a) === canonical(b);

const LINK_KEYS = new Set(["from", "to", "kind", "state", "via", "equals"]);
function plainKeys(l: object) {
  for (const k of Object.keys(l)) if (!LINK_KEYS.has(k)) return false;
  return true;
}

/** `canonical(link)` without re-walking the object for the usual link shape. */
export function linkKey(l: Link): string {
  const { from, to, kind, state, via, equals } = l;
  if (
    typeof from === "string" &&
    typeof to === "string" &&
    typeof kind === "string" &&
    typeof state === "string" &&
    (via === undefined || typeof via === "string") &&
    (equals === undefined || (equals !== null && typeof equals === "object")) &&
    Object.getPrototypeOf(l) === Object.prototype &&
    plainKeys(l)
  ) {
    const eq = equals === undefined ? "" : canonical(equals);
    if (typeof eq === "string")
      return (
        "{" +
        (equals === undefined ? "" : `"equals":${eq},`) +
        `"from":${JSON.stringify(from)},"kind":${JSON.stringify(kind)},` +
        `"state":${JSON.stringify(state)},"to":${JSON.stringify(to)}` +
        (via === undefined ? "" : `,"via":${JSON.stringify(via)}`) +
        "}"
      );
  }
  return canonical(l);
}

export function preserveCases(run: Run) {
  const { old, graph } = run;
  if (!old || !run.readable) return;
  const allowed = (a: NonNullable<Graph["assessments"]>[number]) =>
    a.basis.every((r) => !run.isBlocked(r.id));
  const history = (old.assessmentHistory ?? []).filter((h) => allowed(h.assessment));
  for (const a of old.assessments ?? []) {
    if (!allowed(a)) continue;
    if (!graph.assessments?.some((b) => equalJson(a, b)))
      history.push({ asOf: old.asOf, assessment: a });
  }
  if (history.length) graph.assessmentHistory = history;
}

function sameEvidence(run: Run, before: Claim[], now: Claim[]) {
  const equal = same(before, now);
  run.known.set(before, { other: now, equal });
  return equal;
}

/** Seal each node: order evidence, carry forward history, and settle its reasons. */
export function sealNodes(run: Run) {
  const { world, old, isBlocked } = run;
  for (const n of run.nodes.values()) {
    n.evidence = ordered(n.evidence, run.canon);
    const before = run.prior.get(n.id);
    if (before) {
      n.history = before.history.filter((h) => h.evidence.every((r) => !isBlocked(r.id)));
      if (
        before.evidence.length &&
        before.basis.every((r) => !isBlocked(r.id)) &&
        !(
          same(before.status, n.status) &&
          same(before.answers, n.answers) &&
          sameEvidence(run, before.evidence, n.evidence)
        ) &&
        canonical([before.status, before.answers, before.evidence]) !==
          canonical([n.status, n.answers, n.evidence])
      ) {
        n.history = [
          ...n.history,
          {
            asOf: old!.asOf,
            status: before.status,
            answers: before.answers,
            evidence: before.basis,
          },
        ];
      }
    }
    if (n.status === "disputed") n.reasons.push("conflict");
    if (n.evidence.some((c) => expired(c, world.asOf))) n.reasons.push("expired");
    n.reasons = sorted(n.reasons);
    n.contrasts = sorted(n.contrasts);
    n.proposals = ordered(n.proposals, run.canon);
  }
}

export function diff({ old, prior, graph, nodes, known }: Run): GraphRevision["changes"] {
  const result: GraphRevision["changes"] = {
    discovered: [],
    settled: [],
    reopened: [],
    changed: [],
    removed: [...prior.keys()].filter((k) => !nodes.has(k)),
    affected: [],
  };
  for (const n of graph.nodes) {
    const previous = prior.get(n.id);
    if (!previous) result.discovered.push(n.id);
    else if (!equalJson(previous, n, known)) result.changed.push(n.id);
    if (n.status === "settled" && previous?.status !== "settled") result.settled.push(n.id);
    if (n.status !== "settled" && previous?.status === "settled") result.reopened.push(n.id);
  }
  if (!old) {
    // Every node is new, so following dependencies cannot add any affected IDs.
    result.affected = [...result.discovered];
    return result;
  }
  const reverse = new Map<string, string[]>();
  const queue = result.changed.concat(result.discovered, result.removed);
  if (!equalJson(old.assessments ?? [], graph.assessments ?? [])) {
    for (const group of [...(old.assessments ?? []), ...(graph.assessments ?? [])])
      for (const obs of group.observations) queue.push(obs.questionId);
  }
  const previousLinks = old.links ?? [];
  const beforeKeys = previousLinks.map(linkKey);
  const afterKeys = graph.links.map(linkKey);
  const before = new Set(beforeKeys),
    after = new Set(afterKeys);
  const visit = (l: Link, k: string) => {
    const incoming = reverse.get(l.to);
    if (incoming) incoming.push(l.from);
    else reverse.set(l.to, [l.from]);
    if (!before.has(k) || !after.has(k)) queue.push(l.from);
  };
  previousLinks.forEach((l, i) => visit(l, beforeKeys[i]!));
  graph.links.forEach((l, i) => visit(l, afterKeys[i]!));
  const seen = new Set<string>();
  for (const id of queue) {
    if (seen.has(id)) continue;
    seen.add(id);
    for (const parent of reverse.get(id) ?? []) queue.push(parent);
  }
  result.affected = sorted([...seen].filter((k) => nodes.has(k)));
  return result;
}
