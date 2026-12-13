import { canonical, compare, key, refKey, sorted, valid } from "../shared.js";
import { selectInquiry } from "./select.js";
import {
  checkPreviousGraph,
  checkWorld,
  manyEntityKey,
  memberTarget,
  named,
  ordered,
  propositionId,
  sameScope,
  targetKey,
  usable,
} from "./model.js";
import { checkPolicy, compareInquiryPriority } from "./ranking.js";
import { reconcileGraph } from "./reconcile.js";
import { edgeRequirements, relationshipTarget } from "./relations.js";
import { linkKey } from "./diff.js";
import { sameWindow } from "./run.js";
import type {
  Graph,
  GraphRevision,
  IncrementalInput,
  IncrementalRevision,
  Inquiry,
  Method,
  PartitionedResult,
  PartitionWorld,
  Policy,
  Proposal,
  Selection,
  Target,
  World,
} from "./types.js";

/** Reconcile independent scoped partitions so partial input in one does not stall others. */
export function reconcilePartitioned(inputs: PartitionWorld[]): PartitionedResult {
  valid(Array.isArray(inputs), "partitions");
  const seen = new Set<string>();
  for (const item of inputs) {
    valid(item && named(item.partitionId), "partitions.partitionId");
    valid(!seen.has(item.partitionId), "partitions.partitionId");
    seen.add(item.partitionId);
  }
  const orderedInputs = [...inputs].sort((a, b) => compare(a.partitionId, b.partitionId));
  const partitions: Record<string, GraphRevision> = {};
  const byId = new Map<string, GraphRevision>();
  const completePartitions: string[] = [];
  const incompletePartitions: string[] = [];
  for (const item of orderedInputs) {
    const { partitionId, ...graphInput } = item;
    const rev = reconcileGraph(graphInput);
    Object.defineProperty(partitions, partitionId, {
      value: rev,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    byId.set(partitionId, rev);
    if (rev.graph.coverage === "complete") completePartitions.push(partitionId);
    else incompletePartitions.push(partitionId);
  }
  return {
    partitions,
    completePartitions,
    incompletePartitions,
    select(policy: Policy) {
      valid(!!policy && typeof policy === "object", "policy");
      valid(Number.isFinite(policy.maxCost) && policy.maxCost >= 0, "policy.maxCost");
      checkPolicy(policy);
      const candidates: {
        partitionId: string;
        candidate: Inquiry;
        ranking?: Selection["ranking"];
        held: Selection["held"];
      }[] = [];
      const allRemaining: string[] = [];
      const allHeld: Selection["held"] = [];
      for (const pid of completePartitions) {
        const sel = selectInquiry(byId.get(pid)!.graph, policy);
        allRemaining.push(...sel.remaining);
        allHeld.push(...sel.held);
        if (sel.candidate) {
          candidates.push({
            partitionId: pid,
            candidate: sel.candidate,
            ...(sel.ranking ? { ranking: sel.ranking } : {}),
            held: sel.held,
          });
        }
      }
      if (!candidates.length) {
        return {
          selection: {
            remaining: sorted(allRemaining),
            held: ordered(allHeld, (h) => key(h.id, h.reason)),
          },
        };
      }
      candidates.sort(
        (a, b) =>
          compareInquiryPriority(a.candidate, b.candidate) ||
          compare(a.partitionId, b.partitionId) ||
          compare(a.candidate.questionId, b.candidate.questionId),
      );
      const winner = candidates[0]!;
      const held = allHeld.filter((h) => h.id !== winner.candidate.questionId);
      for (const other of candidates.slice(1)) {
        held.push({ id: other.candidate.questionId, reason: "lower_priority" });
      }
      return {
        partitionId: winner.partitionId,
        selection: {
          candidate: winner.candidate,
          ...(winner.ranking ? { ranking: winner.ranking } : {}),
          remaining: sorted(allRemaining),
          held: ordered(held, (h) => key(h.id, h.reason)),
        },
      };
    },
  };
}

/** Recompute only the connected dependency closure touched by changed sources or propositions. */
export function reconcileIncremental(input: IncrementalInput): IncrementalRevision {
  valid(!!input && typeof input === "object", "input");
  const { world, previous, changes, limits, attempts, ledger, resumeClock } = input;
  checkWorld(world);
  checkPreviousGraph(previous);
  valid(
    input.changedSources === undefined ||
      (Array.isArray(input.changedSources) && input.changedSources.every(named)),
    "changedSources",
  );
  valid(
    input.changedPropositions === undefined ||
      (Array.isArray(input.changedPropositions) && input.changedPropositions.every(named)),
    "changedPropositions",
  );

  const fullFallback = (): IncrementalRevision => {
    const res = reconcileGraph({
      world,
      previous,
      changes,
      limits,
      attempts,
      ledger,
      resumeClock,
    });
    return { ...res, mode: "full", recomputedCount: res.graph.nodes.length };
  };

  if (
    previous.coverage !== "complete" ||
    world.coverage !== "complete" ||
    !sameScope(previous.scope, world.scope) ||
    limits !== undefined ||
    changes?.forgotten?.length ||
    changes?.revoked?.length ||
    ledger?.blocked?.length ||
    world.asOf < previous.asOf ||
    (world.asOf > previous.asOf &&
      !sameWindow(world, previous.asOf, [
        ...previous.attempts,
        ...(attempts ?? []),
        ...(ledger?.attempts ?? []),
      ]))
  ) {
    return fullFallback();
  }

  const dirtySources = new Set<string>([
    ...(input.changedSources ?? []),
    ...(changes?.recovered ?? []),
  ]);
  const prevSourceById = new Map(previous.sources.map((s) => [s.id, refKey(s)]));
  const currSourceById = new Map(world.sources.map((s) => [s.id, refKey(s)]));
  for (const [id, rk] of currSourceById)
    if (prevSourceById.get(id) !== rk) dirtySources.add(id);
  for (const id of prevSourceById.keys()) if (!currSourceById.has(id)) dirtySources.add(id);

  const dirtyProps = new Set<string>(input.changedPropositions ?? []);

  // Check if any unflagged method changed or disappeared compared to previous nodes.
  const prevMethodsById = new Map<string, Method>();
  for (const n of previous.nodes) for (const m of n.methods) prevMethodsById.set(m.id, m);
  const currMethodsById = new Map<string, Method>();
  for (const m of world.methods) currMethodsById.set(m.id, m);
  for (const [id, m] of prevMethodsById) {
    if (dirtySources.has(m.sourceId)) continue;
    const curr = currMethodsById.get(id);
    if (!curr || canonical(curr) !== canonical(m)) return fullFallback();
  }
  const prevBlocked = new Set(previous.blocked);
  const allowed = new Map<string, Set<string>>();
  for (const r of world.sources) {
    if (prevBlocked.has(r.id)) continue;
    const versions = allowed.get(r.id) ?? new Set<string>();
    versions.add(r.version);
    allowed.set(r.id, versions);
  }
  const currentRef = (r: { id: string; version: string }) =>
    !!r && !!allowed.get(r.id)?.has(r.version);
  for (const [id, m] of currMethodsById) {
    if (dirtySources.has(m.sourceId) || prevMethodsById.has(id)) continue;
    for (const n of previous.nodes) {
      if (
        (n.status === "settled" && !n.verification) ||
        (n.reasons.includes("prediction") &&
          n.reasons.every((r) => r === "prediction") &&
          !n.evidence.length) ||
        n.reasons.includes("inapplicable")
      )
        continue;
      if (usable(m, n.target, world, currentRef)) dirtyProps.add(n.id);
    }
  }

  const targetById = new Map<string, Target>();
  const ids = new Map<string, string>();
  const idOf = (t: Target): string => {
    const tk = canonical(t);
    let id = ids.get(tk);
    if (id === undefined) {
      id = propositionId(world.scope, t);
      ids.set(tk, id);
    }
    if (!targetById.has(id)) targetById.set(id, t);
    return id;
  };
  for (const n of previous.nodes) targetById.set(n.id, n.target);

  const adj = new Map<string, Set<string>>();
  const connect = (a: string, b: string) => {
    let sa = adj.get(a);
    if (!sa) adj.set(a, (sa = new Set()));
    sa.add(b);
    let sb = adj.get(b);
    if (!sb) adj.set(b, (sb = new Set()));
    sb.add(a);
  };
  const connectStar = (group: Iterable<string>) => {
    const arr = [...group];
    if (arr.length < 2) return;
    const head = arr[0]!;
    for (let i = 1; i < arr.length; i++) connect(head, arr[i]!);
  };

  for (const l of previous.links) connect(l.from, l.to);

  const manyGroups = new Map<string, Set<string>>();
  const registerManyGroup = (t: Target, id: string) => {
    if ((t.many && t.kind === "entity") || (t.kind === "boolean" && t.object !== undefined)) {
      const k = manyEntityKey(t);
      let s = manyGroups.get(k);
      if (!s) manyGroups.set(k, (s = new Set()));
      s.add(id);
    }
  };
  for (const n of previous.nodes) registerManyGroup(n.target, n.id);

  const seeds = new Set<string>(dirtyProps);
  for (const n of previous.nodes) {
    if (
      n.basis.some((r) => dirtySources.has(r.id)) ||
      n.evidence.some(
        (c) =>
          dirtySources.has(c.source.id) ||
          c.roots?.some((r) => dirtySources.has(r.id)) ||
          c.dependencies?.some((d) => dirtySources.has(d.source.id)),
      )
    )
      seeds.add(n.id);
  }
  for (const c of world.claims) {
    const cid = idOf(c.target);
    registerManyGroup(c.target, cid);
    if (c.target.many && c.value.kind === "entity") {
      const mid = idOf(memberTarget(c.target, c.value.entityId));
      connect(cid, mid);
    }
    if (c.dependencies) for (const d of c.dependencies) connect(cid, idOf(d.target));
    if (
      dirtySources.has(c.source.id) ||
      c.roots?.some((r) => dirtySources.has(r.id)) ||
      c.dependencies?.some((d) => dirtySources.has(d.source.id))
    )
      seeds.add(cid);
  }
  for (const group of manyGroups.values()) connectStar(group);

  for (const e of world.edges) {
    const relTarget = relationshipTarget(world.scope, e, idOf);
    const relId = idOf(relTarget);
    if (e.condition) connect(relId, idOf(e.condition.target));
    for (const req of edgeRequirements(e)) connect(relId, idOf(req.target));
    if (dirtySources.has(e.source.id)) seeds.add(relId);
  }

  // Proposals, case assessments, and explicit derivations closure.
  const prevProposals = new Map<string, Proposal>();
  for (const n of previous.nodes)
    for (const p of n.proposals) prevProposals.set(canonical(p), p);
  const currProposals = new Map<string, Proposal>();
  for (const p of world.proposals ?? []) currProposals.set(canonical(p), p);

  const caseGroups = new Map<string, Set<string>>();
  const learningGroups = new Map<string, Set<string>>();
  const analogyGroups = new Map<string, Set<string>>();
  const addGroup = (map: Map<string, Set<string>>, groupKey: string, nodeId: string) => {
    let s = map.get(groupKey);
    if (!s) map.set(groupKey, (s = new Set()));
    s.add(nodeId);
  };
  for (const p of [...prevProposals.values(), ...currProposals.values()]) {
    const tid = idOf(p.target);
    const aid = idOf(p.anchor);
    connect(tid, aid);
    for (const d of p.premises ?? []) connect(tid, idOf(d.target));
    if (p.caseRef) addGroup(caseGroups, refKey(p.caseRef), tid);
    if (p.learningKey && p.target.period)
      addGroup(
        learningGroups,
        key(p.learningKey, targetKey({ ...p.target, period: undefined })),
        tid,
      );
    if (p.analogyKey)
      addGroup(
        analogyGroups,
        key(p.analogyKey, p.target.kind, p.target.unit ?? null, !!p.target.many),
        tid,
      );
    if (
      p.basis.some((r) => dirtySources.has(r.id)) ||
      p.premises?.some((d) => dirtySources.has(d.source.id)) ||
      p.trials?.some((t) => dirtySources.has(t.source.id))
    )
      seeds.add(tid);
  }
  for (const [pk, p] of prevProposals) if (!currProposals.has(pk)) seeds.add(idOf(p.target));
  for (const [pk, p] of currProposals) if (!prevProposals.has(pk)) seeds.add(idOf(p.target));
  for (const group of caseGroups.values()) connectStar(group);
  for (const group of learningGroups.values()) connectStar(group);
  for (const group of analogyGroups.values()) connectStar(group);

  for (const group of previous.assessments ?? []) {
    connectStar(group.observations.map((o) => o.questionId));
    if (group.basis.some((r) => dirtySources.has(r.id)))
      for (const o of group.observations) seeds.add(o.questionId);
  }

  const prevDerivPairs = new Set(
    previous.links.filter((l) => l.kind === "derived").map((l) => key(l.from, l.to)),
  );
  const currDerivPairs = new Set<string>();
  for (const d of world.derivations ?? []) {
    const fromId = idOf(d.from);
    const toId = idOf(d.to);
    connect(fromId, toId);
    const pair = key(fromId, toId);
    currDerivPairs.add(pair);
    if (!prevDerivPairs.has(pair)) {
      seeds.add(fromId);
      seeds.add(toId);
    }
  }
  for (const l of previous.links) {
    if (l.kind === "derived" && !currDerivPairs.has(key(l.from, l.to))) {
      seeds.add(l.from);
      seeds.add(l.to);
    }
  }

  if (!seeds.size && !dirtySources.size) return fullFallback();

  const byPredicate = new Map<string, Method[]>();
  for (const m of world.methods) {
    const list = byPredicate.get(m.predicate) ?? [];
    list.push(m);
    byPredicate.set(m.predicate, list);
    if (dirtySources.has(m.sourceId) || m.origins?.some((o) => dirtySources.has(o.id))) {
      for (const [nid, t] of targetById) {
        if (t.predicate === m.predicate && (m.subject === undefined || t.subject === m.subject))
          seeds.add(nid);
      }
    }
  }

  const component = new Set<string>();
  const queue = [...seeds];
  for (let i = 0; i < queue.length; i++) {
    const u = queue[i]!;
    if (component.has(u)) continue;
    component.add(u);
    for (const v of adj.get(u) ?? []) if (!component.has(v)) queue.push(v);
    const t = targetById.get(u);
    if (t) {
      for (const m of byPredicate.get(t.predicate) ?? []) {
        if (!usable(m, t, world, currentRef)) continue;
        for (const inp of m.inputs ?? []) {
          const inId = idOf(inp);
          if (!component.has(inId)) queue.push(inId);
        }
      }
    }
  }

  if (!component.size || component.size >= previous.nodes.length) return fullFallback();

  const subWorld: World = {
    ...world,
    claims: world.claims.filter((c) => component.has(idOf(c.target))),
    edges: world.edges.filter((e) =>
      component.has(idOf(relationshipTarget(world.scope, e, idOf))),
    ),
    ...(world.proposals
      ? { proposals: world.proposals.filter((p) => component.has(idOf(p.target))) }
      : {}),
    ...(world.derivations
      ? { derivations: world.derivations.filter((d) => component.has(idOf(d.from))) }
      : {}),
  };
  const subAssessments = (previous.assessments ?? []).filter((a) =>
    a.observations.some((o) => component.has(o.questionId)),
  );
  const subPrevious: Graph = {
    ...previous,
    nodes: previous.nodes.filter((n) => component.has(n.id)),
    links: previous.links.filter((l) => component.has(l.from) && component.has(l.to)),
    assessments: subAssessments.length ? subAssessments : undefined,
    assessmentHistory: undefined,
  };
  const sub = reconcileGraph({
    world: subWorld,
    previous: subPrevious,
    changes,
    attempts,
    ledger,
    resumeClock,
  });

  const mergedMap = new Map<string, Graph["nodes"][number]>();
  for (const n of previous.nodes) if (!component.has(n.id)) mergedMap.set(n.id, n);
  for (const n of sub.graph.nodes) mergedMap.set(n.id, n);
  const allIds = [...mergedMap.keys()];
  const nodes = (
    allIds.every((id) => typeof id === "string") ? allIds.sort() : allIds.sort(compare)
  ).map((id) => mergedMap.get(id)!);
  const untouchedLinks = previous.links.filter(
    (l) => !component.has(l.from) && !component.has(l.to),
  );
  const links = ordered([...untouchedLinks, ...sub.graph.links], linkKey);
  const unresolved = nodes
    .filter((n) => n.status !== "settled" && !n.reasons.includes("inapplicable"))
    .map((n) => n.id);
  const untouchedAssessments = (previous.assessments ?? []).filter(
    (a) => !a.observations.some((o) => component.has(o.questionId)),
  );
  const assessments = ordered(
    [...untouchedAssessments, ...(sub.graph.assessments ?? [])],
    (a) => refKey(a.caseRef),
  );
  const assessmentHistory = [
    ...(previous.assessmentHistory ?? []),
    ...(sub.graph.assessmentHistory ?? []),
  ];
  const graph: Graph = {
    ...sub.graph,
    nodes,
    links,
    unresolved,
    ...(assessments.length ? { assessments } : {}),
    ...(assessmentHistory.length ? { assessmentHistory } : {}),
  };
  if (!assessments.length) delete graph.assessments;
  if (!assessmentHistory.length) delete graph.assessmentHistory;

  return {
    graph,
    changes: sub.changes,
    inspected: sub.inspected,
    mode: "incremental",
    recomputedCount: sub.graph.nodes.length,
  };
}
