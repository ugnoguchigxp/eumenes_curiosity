import type { Ref } from "../contracts.js";
import { canonical, compare, key, refKey, references, sorted } from "../identity.js";
import { valid } from "../validate.js";
import { accepts, named, ordered, propositionId, sameScope, validRef } from "./model.js";
import type {
  EvidenceResult,
  Graph,
  Inquiry,
  Inspection,
  Link,
  Method,
  Policy,
  Proposition,
  Query,
  Review,
  Selection,
} from "./types.js";

export function inspectGraph(g: Graph, q: Query): Inspection {
  const max = q.maxNodes ?? Number.MAX_SAFE_INTEGER,
    depth = q.maxDepth ?? Number.MAX_SAFE_INTEGER;
  valid([max, depth].every((n) => Number.isSafeInteger(n) && n >= 0));
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const queue = g.nodes
    .filter((n) =>
      "id" in q
        ? n.id === q.id
        : n.target.subject === q.entity ||
          n.target.object === q.entity ||
          n.answers.some((a) => a.kind === "entity" && a.entityId === q.entity),
    )
    .map((n) => ({ id: n.id, level: 0 }));
  const neighbors = new Map<string, Set<string>>();
  function add(a: string, b: string) {
    const set = neighbors.get(a) ?? new Set<string>();
    set.add(b);
    neighbors.set(a, set);
  }
  for (const l of g.links) {
    if (q.direction !== "in") add(l.from, l.to);
    if (q.direction !== "out") add(l.to, l.from);
  }
  const found = new Set<string>();
  let partial = g.coverage !== "complete";
  for (const { id, level } of queue) {
    if (found.has(id)) continue;
    if (level > depth || found.size >= max) {
      partial = true;
      continue;
    }
    found.add(id);
    for (const other of neighbors.get(id) ?? []) queue.push({ id: other, level: level + 1 });
  }
  const nodes = sorted([...found]).map((id) => byId.get(id)!);
  return {
    nodes,
    partial,
    links: g.links.filter((l) => found.has(l.from) && found.has(l.to)),
    methods: ordered(
      nodes.flatMap((n) => n.methods),
      (m) => m.id,
    ),
  };
}

type Index = {
  lookup: Map<string, Proposition>;
  sources: Map<string, Ref>;
  from: Map<string, Link[]>;
  inputsTo: Map<string, Link[]>;
  parents: Map<string, Set<string>>;
  reach: Map<string, string[]>;
};

// Adjacency is built once per call so that selection stays close to linear.
function index(g: Graph): Index {
  const from = new Map<string, Link[]>(),
    inputsTo = new Map<string, Link[]>(),
    parents = new Map<string, Set<string>>(),
    sources = new Map<string, Ref>();
  for (const s of g.sources) if (!sources.has(s.id)) sources.set(s.id, s);
  for (const l of g.links) {
    const out = from.get(l.from);
    if (out) out.push(l);
    else from.set(l.from, [l]);
    if (l.kind === "input") {
      const into = inputsTo.get(l.to);
      if (into) into.push(l);
      else inputsTo.set(l.to, [l]);
    }
    const set = parents.get(l.to);
    if (set) set.add(l.from);
    else parents.set(l.to, new Set([l.from]));
  }
  return {
    lookup: new Map(g.nodes.map((n) => [n.id, n])),
    sources,
    from,
    inputsTo,
    parents,
    reach: new Map(),
  };
}

// Same traversal as inspectGraph(g, { id, direction: "in" }) without its per-call setup.
function affected(ix: Index, id: string): string[] {
  const cached = ix.reach.get(id);
  if (cached) return cached;
  const found = new Set<string>();
  const queue = [id];
  for (let i = 0; i < queue.length; i++) {
    const next = queue[i]!;
    if (found.has(next)) continue;
    found.add(next);
    for (const other of ix.parents.get(next) ?? []) queue.push(other);
  }
  found.delete(id);
  const result = sorted([...found]);
  ix.reach.set(id, result);
  return result;
}

function context(
  g: Graph,
  n: Proposition,
  method: Method,
  ix: Index,
  links: Link[],
): Inquiry | undefined {
  const dependencies = links
    .filter((l) => l.kind === "input" && l.via === method.id)
    .map((l) => ix.lookup.get(l.to)!);
  if (dependencies.some((d) => !d || d.status !== "settled")) return;
  const inputs = ordered(
    dependencies.map((d) => ({ id: d.id, answers: d.answers })),
    (i) => i.id,
  );
  const source = ix.sources.get(method.sourceId);
  if (!source) return;
  const affects = affected(ix, n.id);
  const inputVersion = canonical([inputs, source.version]);
  const basis = references(
    ...n.basis,
    source,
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
    reasons: n.reasons,
  };
}

// Viable options in priority order, plus the held reasons for every unresolved node.
function plan(g: Graph, policy: Policy): { viable: Inquiry[]; held: Selection["held"] } {
  valid(Number.isFinite(policy.maxCost) && policy.maxCost >= 0);
  const held: Selection["held"] = [],
    options: Inquiry[] = [];
  const ix = index(g);
  const attempted = new Map(g.attempts.map((a) => [a.sourceKey, a.reason]));
  for (const id of g.unresolved) {
    const n = ix.lookup.get(id)!;
    let reason = "no_method";
    if (!policy.enabled || !policy.allowed) reason = "disabled";
    else if (g.coverage !== "complete") reason = "incomplete";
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
        if (m.cost > policy.maxCost) {
          reason = "budget";
          continue;
        }
        const c = context(g, n, m, ix, links);
        if (!c) {
          reason = "missing_input";
          continue;
        }
        if (policy.pending?.includes(c.operationKey) || policy.pending?.includes(c.sourceKey)) {
          reason = "pending";
          continue;
        }
        const failure = attempted.get(c.sourceKey);
        if (failure) {
          reason = failure;
          continue;
        }
        if (!c.impact && !c.contrasts.length && !c.affects.length && !n.evidence.length) {
          reason = "no_gain";
          continue;
        }
        options.push(c);
        reason = "lower_priority";
        break;
      }
    }
    held.push({ id, reason });
  }
  // A method's inputs have no independent value if a ready method can
  // already answer the same question without them.
  const ready = new Set(options.map((c) => c.questionId));
  const heldBy = new Map(held.map((h) => [h.id, h]));
  const viable = options.filter((c) => {
    if (!c.reasons.every((r) => r === "method_input")) return true;
    const bypassed = (ix.inputsTo.get(c.questionId) ?? []).every((l) => ready.has(l.from));
    if (bypassed) heldBy.get(c.questionId)!.reason = "alternative_ready";
    return !bypassed;
  });
  viable.sort(
    (a, b) =>
      b.impact - a.impact ||
      b.contrasts.length - a.contrasts.length ||
      b.affects.length - a.affects.length ||
      a.method.cost - b.method.cost ||
      compare(a.questionId, b.questionId),
  );
  return { viable, held };
}

export function selectInquiry(g: Graph, policy: Policy): Selection {
  const { viable, held } = plan(g, policy);
  const candidate = viable[0];
  return {
    remaining: g.unresolved,
    held: held.filter((h) => h.id !== candidate?.questionId),
    ...(candidate ? { candidate } : {}),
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
  const reject = (reason: string): Review => ({
    status: "rejected",
    reason,
    attempt: { reason, operationKey: c.operationKey, sourceKey: c.sourceKey, basis: c.basis },
  });
  // The in-flight inquiry is usually listed as pending by the host, and a
  // higher-priority question may have appeared meanwhile; neither makes the
  // result stale as long as the candidate is still a viable option.
  const pending = policy.pending?.filter((p) => p !== c.operationKey && p !== c.sourceKey);
  const mine = canonical(c);
  const { viable } = plan(graph, { ...policy, ...(pending ? { pending } : {}) });
  // At most one option exists per question; compare identifiers before contents.
  if (!viable.some((o) => o.questionId === c.questionId && canonical(o) === mine))
    return reject("stale");
  if (
    !r?.scope ||
    !validRef(r.method) ||
    !sameScope(graph.scope, r.scope) ||
    r.operationKey !== c.operationKey ||
    refKey(r.method) !== refKey(c.method)
  )
    return reject("mismatch");
  if (r.status === "failed")
    return reject(
      ["unavailable", "absent", "expired", "contradiction"].includes(r.reason)
        ? r.reason
        : "mismatch",
    );
  if (r.status !== "found") return reject("mismatch");
  const claim = r.claim;
  if (
    !claim ||
    !claim.target ||
    !validRef(claim.source) ||
    claim.origin !== "verified" ||
    !named(claim.proof) ||
    !accepts(c.target, claim.value) ||
    (claim.scope && !sameScope(graph.scope, claim.scope)) ||
    refKey(claim.source) !== refKey(c.method.source) ||
    canonical(claim.target) !== canonical(c.target) ||
    propositionId(graph.scope, claim.target) !== c.questionId ||
    !Number.isFinite(claim.observedAt) ||
    claim.observedAt > graph.asOf ||
    (claim.expiresAt !== undefined &&
      (!Number.isFinite(claim.expiresAt) || claim.expiresAt <= graph.asOf)) ||
    (claim.roots !== undefined &&
      (!Array.isArray(claim.roots) ||
        claim.roots.some(
          (r) => !validRef(r) || !graph.sources.some((s) => refKey(s) === refKey(r)),
        ))) ||
    (claim.priority !== undefined && !Number.isFinite(claim.priority)) ||
    (claim.exhaustive !== undefined &&
      (typeof claim.exhaustive !== "boolean" || !c.target.many))
  )
    return reject("mismatch");
  return { status: "proposed", claim };
}
