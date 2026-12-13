import { canonical, compare, key, references, sorted, valid } from "../shared.js";
import { affected, buildIndex, type GraphIndex } from "./graph-index.js";
import { ordered, propositionId } from "./model.js";
import { checkPolicy, compareInquiry, rank } from "./ranking.js";
import type {
  AttemptReason,
  Graph,
  HoldReason,
  Inquiry,
  Link,
  Method,
  Policy,
  Proposition,
  PropositionReason,
  Selection,
} from "./types.js";

export type ExecContext = {
  pending?: ReadonlySet<string>;
  completed: Set<string>;
  blocked: Set<string>;
  attempted: Map<string, AttemptReason>;
  costCap: number;
  deadlinePassed: boolean;
};

function context(
  g: Graph,
  n: Proposition,
  method: Method,
  ix: GraphIndex,
  links: Link[],
): Inquiry | undefined {
  const inputLinks = links.filter((l) => l.kind === "input" && l.via === method.id);
  if (method.inputs?.length) {
    const linked = new Set(inputLinks.map((l) => l.to));
    if (method.inputs.some((input) => !linked.has(propositionId(g.scope, input)))) return;
  }
  const dependencies = inputLinks.map((l) => ix.lookup.get(l.to)!);
  if (dependencies.some((d) => !d || d.status !== "settled")) return;
  const inputs = ordered(
    dependencies.map((d) => ({ id: d.id, answers: d.answers })),
    (i) => i.id,
  );
  const source = ix.sources.get(method.sourceId);
  if (!source) return;
  const affects = affected(ix, n.id);
  const inputVersion = canonical([
    inputs,
    source.version,
    ...(method.page ? [method.page] : []),
  ]);
  const basis = references(
    ...n.basis,
    source,
    ...(method.origins ?? []),
    ...(n.verification?.exclude ?? []),
    ...(n.precedents?.flatMap((p) => p.basis) ?? []),
    ...dependencies.flatMap((d) => d.basis),
    ...(method.kind === "reuse" && method.asset ? [method.asset.verification] : []),
  );
  return {
    origin: "curiosity",
    questionId: n.id,
    target: n.target,
    scope: g.scope,
    revision: g.revision,
    method: { ...method, source },
    inputs,
    basis,
    inputVersion,
    operationKey: key(n.id, inputVersion, method.id, method.version, source.id),
    sourceKey: key(n.id, inputVersion, source.id),
    impact: n.impact,
    contrasts: n.contrasts,
    proposals: n.proposals,
    affects,
    ...(n.precedents?.length ? { precedents: n.precedents } : {}),
    reasons: n.verification
      ? sorted<PropositionReason>([...n.reasons, "independent_check"])
      : n.reasons,
  };
}

function activeAttemptReason(
  attempts: Graph["attempts"],
  asOf: number,
  backoff?: number,
): Map<string, AttemptReason> {
  const active = new Map<string, AttemptReason>();
  for (const a of attempts) {
    if (a.reason === "stale") continue;
    if (a.reason === "unavailable") {
      const validRetryAt =
        a.retryAfter !== undefined &&
        (a.recordedAt === undefined || a.retryAfter > a.recordedAt);
      if (validRetryAt && asOf >= a.retryAfter!) continue;
      if (
        !validRetryAt &&
        backoff !== undefined &&
        a.recordedAt !== undefined &&
        asOf >= a.recordedAt + backoff
      )
        continue;
    }
    const prev = active.get(a.sourceKey);
    if (!prev || prev === "unavailable") active.set(a.sourceKey, a.reason);
  }
  return active;
}

export function effectiveExecution(
  g: Graph,
  policy: Policy,
  excludePending?: { operationKey: string; sourceKey: string },
): ExecContext {
  const rawPending = [...(policy.pending ?? []), ...(policy.ledger?.pending ?? [])];
  const pending = excludePending
    ? rawPending.filter(
        (p) => p !== excludePending.operationKey && p !== excludePending.sourceKey,
      )
    : rawPending;
  const completed = new Set([...(policy.completed ?? []), ...(policy.ledger?.completed ?? [])]);
  const blocked = new Set([...g.blocked, ...(policy.ledger?.blocked ?? [])]);
  const allAttempts = [...g.attempts, ...(policy.ledger?.attempts ?? [])].filter(
    (a) => !a.basis.length || a.basis.every((r) => !blocked.has(r.id)),
  );
  const attempted = activeAttemptReason(allAttempts, g.asOf, policy.unavailableBackoff);
  const costCap =
    policy.remainingBudget !== undefined
      ? Math.min(policy.maxCost, policy.remainingBudget)
      : policy.maxCost;
  const deadlinePassed = policy.deadlineAt !== undefined && g.asOf >= policy.deadlineAt;
  return {
    ...(pending.length ? { pending: new Set(pending) } : {}),
    completed,
    blocked,
    attempted,
    costCap,
    deadlinePassed,
  };
}

const REASON_PRIORITY: Record<string, number> = {
  no_method: 0,
  no_gain: 1,
  budget: 2,
  missing_input: 4,
  completed: 5,
  pending: 6,
};
const reasonRank = (r: string) => REASON_PRIORITY[r] ?? 3;

export function evaluateNode(
  g: Graph,
  ix: GraphIndex,
  id: string,
  policy: Policy,
  exec: ExecContext,
): { option?: Inquiry; reason: HoldReason } {
  const n = ix.lookup.get(id);
  if (!n) return { reason: "no_method" };
  let reason: HoldReason = "no_method";
  const bump = (next: HoldReason) => {
    if (reasonRank(next) > reasonRank(reason)) reason = next;
  };
  if (!policy.enabled || !policy.allowed) reason = "disabled";
  else if (g.coverage !== "complete") reason = "incomplete";
  else if (exec.deadlinePassed) reason = "deadline";
  else if (policy.remainingChecks === 0) reason = "budget";
  else if (
    n.reasons.includes("prediction") &&
    n.reasons.every((r) => r === "prediction") &&
    !n.evidence.length
  )
    reason = "no_gain";
  else if (n.reasons.includes("conditional")) reason = "condition";
  else {
    const links = ix.from.get(id) ?? [];
    const choices = [...n.methods].sort(
      (a, b) =>
        Number(a.kind === "reuse") - Number(b.kind === "reuse") ||
        a.cost - b.cost ||
        compare(a.id, b.id),
    );
    for (const m of choices) {
      if (
        exec.blocked.has(m.sourceId) ||
        m.origins?.some((o) => exec.blocked.has(o.id)) ||
        (m.kind === "reuse" && m.asset && exec.blocked.has(m.asset.verification.id))
      )
        continue;
      if (m.cost > exec.costCap) {
        bump("budget");
        continue;
      }
      const c = context(g, n, m, ix, links);
      if (!c) {
        bump("missing_input");
        continue;
      }
      if (exec.pending?.has(c.operationKey) || exec.pending?.has(c.sourceKey)) {
        bump("pending");
        continue;
      }
      if (exec.completed.has(c.sourceKey)) {
        bump("completed");
        continue;
      }
      const failure = exec.attempted.get(c.sourceKey);
      if (failure) {
        bump(failure);
        continue;
      }
      if (!c.impact && !c.contrasts.length && !c.affects.length && !n.evidence.length) {
        bump("no_gain");
        continue;
      }
      return { option: c, reason: "lower_priority" };
    }
  }
  return { reason };
}

// Viable options in priority order, plus the held reasons for every unresolved node.
function plan(
  g: Graph,
  ix: GraphIndex,
  policy: Policy,
): { viable: Inquiry[]; held: Selection["held"] } {
  valid(!!policy && typeof policy === "object", "policy");
  valid(Number.isFinite(policy.maxCost) && policy.maxCost >= 0, "policy.maxCost");
  checkPolicy(policy);
  const exec = effectiveExecution(g, policy);
  const held: Selection["held"] = [],
    options: Inquiry[] = [];
  for (const id of new Set([...g.unresolved, ...ix.checks])) {
    const result = evaluateNode(g, ix, id, policy, exec);
    if (result.option) options.push(result.option);
    held.push({ id, reason: result.reason });
  }
  // A method's inputs have no independent value if a ready method can
  // already answer the same question without them.
  const ready = new Set(options.map((c) => c.questionId));
  const heldBy = new Map(held.map((h) => [h.id, h]));
  const viable = options.filter((c) => {
    const inputs = ix.inputsTo.get(c.questionId);
    if (
      !inputs?.length ||
      !c.reasons.length ||
      ix.lookup.get(c.questionId)!.evidence.length ||
      !c.reasons.every((r) => r === "method_input")
    )
      return true;
    const bypassed = inputs.every((l) => ready.has(l.from));
    if (bypassed) heldBy.get(c.questionId)!.reason = "alternative_ready";
    return !bypassed;
  });
  const focused =
    policy.focus === "practical" || policy.focus === "epistemic"
      ? viable.filter((c) => {
          const keep = policy.focus === "practical" ? c.impact > 0 : c.impact === 0;
          if (!keep) heldBy.get(c.questionId)!.reason = "focus";
          return keep;
        })
      : viable;
  focused.sort(compareInquiry);
  return { viable: focused, held };
}

export function selectIndexed(g: Graph, ix: GraphIndex, policy: Policy): Selection {
  const { viable, held } = plan(g, ix, policy);
  const { candidate, ranking } = rank(g, viable, policy);
  return {
    remaining: g.unresolved,
    held: held.filter((h) => h.id !== candidate?.questionId),
    ...(candidate ? { candidate } : {}),
    ...(ranking ? { ranking } : {}),
  };
}

export function selectInquiry(g: Graph, policy: Policy): Selection {
  return selectIndexed(g, buildIndex(g), policy);
}
