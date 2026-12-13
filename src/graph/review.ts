import { canonical, named, refKey, references, valid, validRef } from "../shared.js";
import { buildIndex, type GraphIndex } from "./graph-index.js";
import {
  accepts,
  propositionId,
  sameScope,
  sameTarget,
  validError,
  validTarget,
} from "./model.js";
import { checkPolicy } from "./ranking.js";
import { effectiveExecution, evaluateNode } from "./select.js";
import type {
  EvidenceResult,
  FailureReason,
  Graph,
  Inquiry,
  Policy,
  RejectionReason,
  Review,
} from "./types.js";

const FAILURE_REASONS = new Set<FailureReason>([
  "unavailable",
  "absent",
  "expired",
  "contradiction",
]);

export function reviewIndexed(
  graph: Graph,
  ix: GraphIndex,
  {
    candidate: c,
    policy,
    result: r,
  }: {
    candidate: Inquiry;
    policy: Policy;
    result: EvidenceResult;
  },
): Review {
  valid(
    !!c &&
      typeof c === "object" &&
      named(c.operationKey) &&
      named(c.sourceKey) &&
      named(c.questionId) &&
      !!c.method &&
      validRef(c.method) &&
      validRef(c.method.source) &&
      Number.isFinite(c.method.cost) &&
      c.method.cost >= 0 &&
      validTarget(c.target) &&
      Array.isArray(c.basis),
    "candidate",
  );
  valid(!!policy && typeof policy === "object", "policy");
  valid(Number.isFinite(policy.maxCost) && policy.maxCost >= 0, "policy.maxCost");
  checkPolicy(policy);
  const reject = (reason: RejectionReason, retryAfter?: number): Review => ({
    status: "rejected",
    reason,
    attempt: {
      reason,
      operationKey: c.operationKey,
      sourceKey: c.sourceKey,
      sourceId: c.method.source.id,
      basis: c.basis,
      recordedAt: graph.asOf,
      ...(reason === "unavailable" && retryAfter !== undefined ? { retryAfter } : {}),
    },
  });
  // Local O(deg(c)) viability check: pending self-references and priority shifts
  // do not make the result stale as long as the candidate remains locally viable.
  const rawPending = [...(policy.pending ?? []), ...(policy.ledger?.pending ?? [])];
  const isSelfPending = rawPending.includes(c.operationKey) || rawPending.includes(c.sourceKey);
  const effectivePolicy: Policy = isSelfPending
    ? {
        ...policy,
        ...(policy.remainingChecks === 0 ? { remainingChecks: 1 } : {}),
        ...(policy.remainingBudget !== undefined
          ? { remainingBudget: policy.remainingBudget + c.method.cost }
          : {}),
      }
    : policy;
  const exec = effectiveExecution(graph, effectivePolicy, {
    operationKey: c.operationKey,
    sourceKey: c.sourceKey,
  });
  const isCandidateTarget =
    ix.unresolvedSet.has(c.questionId) || ix.checksSet.has(c.questionId);
  if (!isCandidateTarget) return reject("stale");
  const { option } = evaluateNode(graph, ix, c.questionId, effectivePolicy, exec);
  if (!option || canonical(option) !== canonical(c)) return reject("stale");
  if (
    (effectivePolicy.focus === "practical" && option.impact <= 0) ||
    (effectivePolicy.focus === "epistemic" && option.impact !== 0)
  )
    return reject("stale");
  const inputs = ix.inputsTo.get(c.questionId);
  const node = ix.lookup.get(c.questionId)!;
  if (
    inputs?.length &&
    option.reasons.length &&
    !node.evidence.length &&
    option.reasons.every((reason) => reason === "method_input")
  ) {
    const parentExec = isSelfPending ? effectiveExecution(graph, policy) : exec;
    const bypassed = inputs.every(
      (l) =>
        (ix.unresolvedSet.has(l.from) || ix.checksSet.has(l.from)) &&
        !!evaluateNode(graph, ix, l.from, policy, parentExec).option,
    );
    if (bypassed) return reject("stale");
  }
  if (
    !r?.scope ||
    !validRef(r.method) ||
    !sameScope(graph.scope, r.scope) ||
    r.operationKey !== c.operationKey ||
    refKey(r.method) !== refKey(c.method)
  )
    return reject("mismatch");
  if (r.status === "failed") {
    if (r.retryAfter !== undefined && !Number.isFinite(r.retryAfter)) return reject("mismatch");
    const reason: RejectionReason = FAILURE_REASONS.has(r.reason) ? r.reason : "mismatch";
    const retryAfter =
      reason === "unavailable" && r.retryAfter !== undefined && r.retryAfter > graph.asOf
        ? r.retryAfter
        : undefined;
    return reject(reason, retryAfter);
  }
  if (r.status !== "found") return reject("mismatch");
  const claim = r.claim;
  const exclude = node.verification?.exclude;
  if (
    !claim ||
    !claim.target ||
    !validRef(claim.source) ||
    claim.origin !== "verified" ||
    claim.dependencies !== undefined ||
    !validError(c.target, claim.errorBound) ||
    !named(claim.proof) ||
    !accepts(c.target, claim.value) ||
    (claim.scope && !sameScope(graph.scope, claim.scope)) ||
    refKey(claim.source) !== refKey(c.method.source) ||
    !sameTarget(claim.target, c.target) ||
    propositionId(graph.scope, claim.target) !== c.questionId ||
    !Number.isFinite(claim.observedAt) ||
    claim.observedAt > graph.asOf ||
    (claim.expiresAt !== undefined &&
      (!Number.isFinite(claim.expiresAt) || claim.expiresAt <= graph.asOf)) ||
    (claim.roots !== undefined &&
      (!Array.isArray(claim.roots) ||
        claim.roots.some(
          (r) =>
            !validRef(r) ||
            exec.blocked.has(r.id) ||
            !graph.sources.some((s) => refKey(s) === refKey(r)),
        ))) ||
    (claim.priority !== undefined && !Number.isFinite(claim.priority)) ||
    exclude?.some((e) => claim.roots?.some((root) => root.id === e.id)) ||
    (claim.exhaustive !== undefined &&
      (typeof claim.exhaustive !== "boolean" || !c.target.many))
  )
    return reject("mismatch");
  return {
    status: "proposed",
    claim: c.method.origins?.length
      ? { ...claim, roots: references(...c.method.origins, ...(claim.roots ?? [])) }
      : claim,
  };
}

export function reviewEvidence({
  candidate: c,
  graph,
  policy,
  result: r,
}: {
  candidate: Inquiry;
  graph: Graph;
  policy: Policy;
  result: EvidenceResult;
}): Review {
  return reviewIndexed(graph, buildIndex(graph), { candidate: c, policy, result: r });
}
