import type { Attempt, Candidate, Hold, Method, Question, Snapshot } from "./contracts.js";
import { compare, key, refKey, references, revision, sourceKey } from "./identity.js";

function eligible(
  s: Snapshot,
  p: Question["check"]["point"],
  m: Method,
  blocked: Set<string>,
): Hold | undefined {
  if (
    !m.permitted ||
    m.scope !== s.context.scope ||
    !m.events.includes(p.event) ||
    m.unit !== s.context.unit ||
    m.capability !== "exact_lookup" ||
    m.output !== "number" ||
    !(m.input === "trace_and_ordinal" || (p.ordinal === undefined && m.input === "trace"))
  )
    return "no_method";
  if (blocked.has(m.sourceId)) return "forgotten";
  if (m.expiresAt !== undefined && s.asOf >= m.expiresAt) return "expired";
  if (!s.sources.some((r) => r.id === m.sourceId)) return "stale";
  if (m.kind === "reuse") {
    const a = m.asset;
    // Exhaustive coverage is immaterial for a positive exact lookup. A miss
    // remains unknown and can never stand for proof of absence.
    if (
      !a ||
      a.limitation !== "incomplete_history" ||
      a.verifiedVersion !== m.version ||
      blocked.has(a.verification.id) ||
      !s.sources.some((r) => refKey(r) === refKey(a.verification))
    )
      return "no_method";
  }
}
const HOLD_PRIORITY: Partial<Record<Hold, number>> = {
  no_method: 0,
  stale: 1,
  expired: 2,
  forgotten: 3,
  budget: 4,
};
const holdRank = (h: Hold) => HOLD_PRIORITY[h] ?? 5;

export function choose(
  s: Snapshot,
  questions: Question[],
  maxCost: number,
  blocked: Set<string>,
  attempts: Attempt[],
) {
  const candidates: Candidate[] = [];
  const byOperation = new Map(attempts.map((a) => [a.operationKey, a.reason]));
  const bySource = new Map(attempts.map((a) => [a.sourceKey, a.reason]));
  let hold: { question: Question; reason: Hold } | undefined;
  const methods = [...s.methods].sort(
    (a, b) =>
      Number(a.kind === "reuse") - Number(b.kind === "reuse") ||
      a.cost - b.cost ||
      compare(a.id, b.id),
  );
  for (const q of questions) {
    let reason: Hold = "no_method";
    const bump = (next: Hold) => {
      if (holdRank(next) > holdRank(reason)) reason = next;
    };
    if (!q.impact || !q.updates.length) {
      hold ??= { question: q, reason: "no_impact" };
      continue;
    }
    if (q.check.min > q.check.max) {
      hold ??= { question: q, reason: "contradiction" };
      continue;
    }
    // Index prior operations before ranking methods. An alias may sort first.
    const operation = (m: Method) => key(q.questionId, q.inputVersion, m.id, m.version);
    const attemptedSources = new Map<string, Hold>();
    for (const m of methods) {
      const failure = bySource.get(sourceKey(q, m.sourceId)) ?? byOperation.get(operation(m));
      if (failure) attemptedSources.set(m.sourceId, failure);
    }
    for (const m of methods) {
      const failure = eligible(s, q.check.point, m, blocked);
      if (failure) {
        if (failure !== "no_method") bump(failure);
        continue;
      }
      if (m.cost > maxCost) {
        bump("budget");
        continue;
      }
      const source = s.sources.find((r) => r.id === m.sourceId)!;
      const operationKey = operation(m);
      const previous = attemptedSources.get(m.sourceId);
      if (previous) {
        bump(previous);
        continue;
      }
      const reuse = m.kind === "reuse" ? m.asset : undefined;
      candidates.push({
        ...q,
        operationKey,
        method: { ...revision(m), source: revision(source), kind: m.kind, cost: m.cost },
        evidence: references(...q.evidence, source, ...(reuse ? [reuse.verification] : [])),
        ...(reuse
          ? {
              reuse: {
                ...reuse,
                verification: revision(reuse.verification),
                step: "lookup_recorded_event",
                rejectIf: "exact_record_missing",
              },
            }
          : {}),
      });
      break;
    }
    hold ??= { question: q, reason };
  }
  const cost = (c: Candidate) =>
    c.updates.length ? c.method.cost / c.updates.length : Infinity;
  candidates.sort(
    (a, b) => b.impact - a.impact || cost(a) - cost(b) || compare(a.questionId, b.questionId),
  );
  return { candidate: candidates[0], hold };
}
