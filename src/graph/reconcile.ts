import { canonical, compare, key, refKey, references, sorted } from "../identity.js";
import { valid } from "../validate.js";
import {
  accepts,
  assess,
  checkWorld,
  named,
  ordered,
  propositionId,
  refsOf,
  sameScope,
  truth,
  usable,
  validRef,
} from "./model.js";
import type {
  Graph,
  GraphInput,
  GraphRevision,
  Proposition,
  Claim,
  Target,
  Link,
  Ref,
  Requirement,
  Proposal,
} from "./types.js";

function distinctions(p: Proposal, current: (r: Ref) => boolean) {
  const alternatives = p.alternatives ?? [];
  const trials = (p.trials ?? []).filter(
    (t) => t.comparison === p.comparison && current(t.source),
  );
  if (
    trials.length &&
    (!p.comparison ||
      trials.some((t) => t.outcome !== "unchanged") ||
      new Set(trials.map((t) => t.operationId)).size < 2 ||
      new Set(trials.map((t) => t.hypothesisId)).size !== 1)
  )
    return [];
  if (p.trials?.length && !trials.length) return [];
  const pairs: string[] = [];
  for (const a of alternatives)
    for (const b of alternatives) {
      if (
        a.id >= b.id ||
        !named(a.decision) ||
        !named(b.decision) ||
        a.decision === b.decision ||
        !accepts(p.target, a.prediction) ||
        !accepts(p.target, b.prediction) ||
        canonical(a.prediction) === canonical(b.prediction)
      )
        continue;
      if (
        trials.length &&
        !trials.some((t) => t.hypothesisId === a.id || t.hypothesisId === b.id)
      )
        continue;
      pairs.push(canonical(ordered([a.prediction, b.prediction])));
    }
  return sorted(pairs);
}

function diff(previous: Graph | undefined, graph: Graph): GraphRevision["changes"] {
  const old = new Map(previous?.nodes.map((n) => [n.id, n]));
  const active = new Set(graph.nodes.map((n) => n.id));
  const result: GraphRevision["changes"] = {
    discovered: [],
    settled: [],
    reopened: [],
    changed: [],
    removed: [...old.keys()].filter((k) => !active.has(k)),
    affected: [],
  };
  for (const n of graph.nodes) {
    const prior = old.get(n.id);
    if (!prior) result.discovered.push(n.id);
    else if (canonical(prior) !== canonical(n)) result.changed.push(n.id);
    if (n.status === "settled" && prior?.status !== "settled") result.settled.push(n.id);
    if (n.status !== "settled" && prior?.status === "settled") result.reopened.push(n.id);
  }
  const reverse = new Map<string, Set<string>>();
  const queue = result.changed.concat(result.discovered, result.removed);
  const before = new Set(previous?.links.map(canonical)),
    after = new Set(graph.links.map(canonical));
  for (const l of [...(previous?.links ?? []), ...graph.links]) {
    const incoming = reverse.get(l.to) ?? new Set();
    incoming.add(l.from);
    reverse.set(l.to, incoming);
    if (!before.has(canonical(l)) || !after.has(canonical(l))) queue.push(l.from);
  }
  const seen = new Set<string>();
  for (const id of queue) {
    if (seen.has(id)) continue;
    seen.add(id);
    for (const parent of reverse.get(id) ?? []) queue.push(parent);
  }
  result.affected = sorted([...seen].filter((k) => active.has(k)));
  return result;
}

/** World is the complete authorized slice, not an incremental bag of facts. */
export function reconcileGraph({
  world: w,
  previous,
  changes,
  limits,
  attempts,
}: GraphInput): GraphRevision {
  checkWorld(w);
  const old = previous && sameScope(previous.scope, w.scope) ? previous : undefined;
  const blocked = sorted([
    ...(old?.blocked ?? []),
    ...(changes?.forgotten ?? []),
    ...(changes?.revoked ?? []),
  ]);
  const readable = w.coverage === "complete" || w.coverage === "partial";
  const sources = ordered(
    w.sources.filter((r) => readable && !blocked.includes(r.id)),
    refKey,
  );
  const allowed = new Set(sources.map(refKey));
  const current = (r: Ref) => validRef(r) && allowed.has(refKey(r));
  const idOf = (t: Target) => propositionId(w.scope, t);
  const map = new Map<string, Proposition>();
  const prior = new Map(old?.nodes.map((n) => [n.id, n]));
  const links: Link[] = [];
  const limit = limits?.maxNodes ?? Number.MAX_SAFE_INTEGER;
  valid(Number.isSafeInteger(limit) && limit >= 0 && blocked.every(named));
  const graph: Graph = {
    scope: { ...w.scope },
    revision: w.revision,
    asOf: w.asOf,
    coverage: w.coverage,
    sources,
    blocked,
    nodes: [],
    links: [],
    unresolved: [],
    attempts: ordered(
      [...(old?.attempts ?? []), ...(attempts ?? [])].filter(
        (a) => readable && a.basis.length && a.basis.every((r) => !blocked.includes(r.id)),
      ),
    ),
  };
  const full = w.coverage === "complete";
  // The input revision identifies an immutable, authorized snapshot. Count
  // distinct new propositions, including facts and method inputs, per page.
  const resume =
    full &&
    old?.revision === w.revision &&
    (old.coverage === "complete" || old.cursor?.revision === w.revision) &&
    old.asOf === w.asOf &&
    canonical(old.blocked) === canonical(blocked) &&
    canonical(old.sources) === canonical(sources) &&
    old.nodes.every((n) => n.basis.length && n.basis.every(current))
      ? old
      : undefined;
  let inspected = 0,
    truncated = false,
    expandedTasks = 0;
  function fits(t: Target) {
    const id = idOf(t);
    if (map.has(id) || (resume && prior.has(id))) return true;
    if (inspected < limit) {
      inspected++;
      return true;
    }
    truncated = true;
    return false;
  }
  function ensure(t: Target) {
    const id = idOf(t);
    let n = map.get(id);
    if (!n) {
      n = {
        id,
        target: t,
        status: "open",
        answers: [],
        history: [],
        basis: [],
        evidence: [],
        reasons: [],
        impact: 0,
        contrasts: [],
        proposals: [],
        methods: [],
      };
      map.set(id, n);
    }
    return n;
  }
  function add(c: Claim) {
    const n = ensure(c.target);
    n.evidence.push(c);
    n.basis = references(...n.basis, ...refsOf(c));
  }
  function connect(
    from: Proposition,
    to: Proposition,
    kind: Link["kind"],
    via?: string,
    equals?: Requirement["equals"],
  ) {
    links.push({
      from: from.id,
      to: to.id,
      kind,
      state: truth(to, equals),
      ...(via ? { via } : {}),
      ...(equals ? { equals } : {}),
    });
  }
  for (const c of ordered(w.claims)) {
    if (
      (c.scope && !sameScope(w.scope, c.scope)) ||
      !refsOf(c).every(current) ||
      c.observedAt > w.asOf ||
      !fits(c.target)
    )
      continue;
    add(c);
    if (c.target.many && c.value.kind === "entity") {
      const { many: _, ...base } = c.target;
      const member = { ...base, kind: "boolean" as const, object: c.value.entityId };
      if (fits(member)) add({ ...c, target: member, value: { kind: "boolean", value: true } });
    }
  }
  for (const n of map.values()) Object.assign(n, assess(n.target, n.evidence, w.asOf));
  for (const n of map.values())
    if (n.target.many)
      for (const a of n.answers)
        if (a.kind === "entity") {
          const member = map.get(
            idOf({ ...n.target, many: false, object: a.entityId, kind: "boolean" }),
          );
          if (member) connect(n, member, "member");
        }
  const edges = ordered(
    w.edges.filter((e) => current(e.source)),
    (e) => e.id,
  );
  const relationship = (e: (typeof edges)[number]): Target => ({
    subject: e.from,
    predicate: e.relation,
    object: e.to,
    kind: "boolean",
    ...(e.period ? { period: e.period } : {}),
    ...(e.condition
      ? { condition: canonical([idOf(e.condition.target), e.condition.equals ?? null]) }
      : {}),
  });
  const disputed = new Set<string>();
  // Store relations as first-class propositions even with no retrieval method.
  for (const e of edges) {
    const target = relationship(e);
    if (!fits(target)) continue;
    const n = ensure(target);
    const condition = e.condition ? map.get(idOf(e.condition.target)) : undefined;
    const applies =
      !e.condition || (condition && truth(condition, e.condition.equals) === "satisfied");
    const adopted =
      applies &&
      (!e.status || e.status === "active") &&
      (!e.freshness || e.freshness === "fresh");
    add({
      target,
      value: { kind: "boolean", value: true },
      origin: adopted ? "verified" : "hypothesis",
      source: e.source,
      observedAt: 0,
      proof: key(e.id, e.version),
    });
    Object.assign(n, assess(n.target, n.evidence, w.asOf));
    if (e.status === "disputed") disputed.add(n.id);
    if (disputed.has(n.id)) {
      n.status = "disputed";
      n.answers = [];
    }
  }
  function need(t: Target, why: string, basis: Ref[], impact = 0) {
    const n = ensure(t);
    n.basis = references(...n.basis, ...basis);
    n.reasons.push(why);
    n.impact = Math.max(n.impact, impact);
    return n;
  }
  const tasks: { id: string; apply: () => void }[] = [];
  for (const e of edges) {
    const parentId = idOf(relationship(e));
    if (!map.has(parentId)) continue;
    tasks.push({
      id: key("edge", e.id),
      apply() {
        // The validated cursor prefix can replace the object for this ID.
        // Attach the condition and its hold to the active record.
        const parent = map.get(parentId)!;
        if (e.condition) {
          if (!fits(e.condition.target)) return;
          const test =
            map.get(idOf(e.condition.target)) ??
            need(e.condition.target, "condition", [e.source], e.impact);
          connect(parent, test, "condition", e.id, e.condition.equals);
          const state = truth(test, e.condition.equals);
          if (state !== "satisfied") {
            parent.reasons.push(state === "violated" ? "inapplicable" : "conditional");
            return;
          }
        }
        if (
          (e.status !== undefined && e.status !== "active") ||
          (e.freshness !== undefined && e.freshness !== "fresh") ||
          parent.status !== "settled" ||
          !parent.answers.some((a) => a.kind === "boolean" && a.value)
        )
          return;
        const requested: Requirement[] =
          e.requires ??
          (e.relation === "depends_on"
            ? [
                {
                  target: {
                    subject: e.to,
                    predicate: "available",
                    kind: "boolean",
                    ...(e.period ? { period: e.period } : {}),
                  },
                  equals: { kind: "boolean", value: true },
                },
              ]
            : []);
        for (const r of requested) {
          if (!fits(r.target)) return;
          const child = need(r.target, "dependency", [e.source], e.impact);
          connect(parent, child, "requires", e.id, r.equals);
        }
      },
    });
  }
  for (const p of ordered(w.proposals ?? [])) {
    if (!p.basis.length || !p.basis.every(current) || p.trials?.some((t) => !current(t.source)))
      continue;
    const anchor = map.get(idOf(p.anchor));
    if (
      !anchor ||
      anchor.status !== "settled" ||
      !p.basis.some((b) =>
        anchor.evidence.some(
          (c) =>
            (c.origin === "verified" || (c.origin === "derived" && !!c.roots?.length)) &&
            (c.expiresAt === undefined || c.expiresAt > w.asOf) &&
            anchor.answers.some((a) => canonical(a) === canonical(c.value)) &&
            refsOf(c).some((r) => refKey(r) === refKey(b)),
        ),
      )
    )
      continue;
    tasks.push({
      id: key("proposal", idOf(p.target), anchor.id, canonical(p)),
      apply() {
        const pairs = distinctions(p, current);
        if (!pairs.length && !p.assumption) return;
        if (p.assumption && !accepts(p.target, p.assumption)) return;
        if (!fits(p.target)) return;
        const n = need(
          p.target,
          pairs.length ? "untested_alternative" : "implicit_premise",
          p.basis,
        );
        n.contrasts.push(...pairs);
        n.proposals.push(p);
        if (p.assumption) {
          add({
            target: p.target,
            source: p.basis[0]!,
            roots: p.basis,
            origin: "hypothesis",
            proof: "proposed",
            observedAt: 0,
            value: p.assumption,
          });
          if (n.status === "open" && !n.answers.length) n.status = "tentative";
        }
        connect(anchor, n, "assumes", undefined, p.assumption);
      },
    });
  }
  if (full && !truncated) {
    const sortedTasks = tasks.sort((a, b) => compare(a.id, b.id));
    if (resume && resume.cursor?.expanded) {
      expandedTasks = resume.cursor.expanded;
      for (const n of resume.nodes)
        map.set(n.id, {
          ...n,
          methods: [],
          reasons: [...n.reasons],
          contrasts: [...n.contrasts],
          proposals: [...n.proposals],
          evidence: [...n.evidence],
        });
      links.push(...resume.links);
    }
    for (; expandedTasks < sortedTasks.length; expandedTasks++) {
      sortedTasks[expandedTasks]!.apply();
      if (truncated) break;
    }
  }
  // Prerequisites are edges of a method, not unconditional requirements of its target.
  const queue = [...map.values()];
  const expanded = new Set<string>();
  for (const n of queue) {
    if (truncated) break;
    if (expanded.has(n.id)) continue;
    expanded.add(n.id);
    if (
      n.status === "settled" ||
      n.reasons.includes("inapplicable") ||
      graph.coverage !== "complete"
    )
      continue;
    n.methods = ordered(
      w.methods.filter((m) => usable(m, n.target, w, current)),
      (m) => m.id,
    );
    for (const m of n.methods)
      for (const input of m.inputs ?? []) {
        if (!fits(input)) break;
        const dep = need(
          input,
          "method_input",
          [sources.find((r) => r.id === m.sourceId)!],
          n.impact,
        );
        connect(n, dep, "input", m.id);
        if (!expanded.has(dep.id)) queue.push(dep);
      }
  }
  if (truncated) {
    graph.coverage = "partial";
    if (full)
      graph.cursor = { revision: w.revision, offset: map.size, expanded: expandedTasks };
  }
  for (const n of map.values()) {
    n.evidence = ordered(n.evidence);
    const before = prior.get(n.id);
    if (before) {
      n.history = before.history.filter((h) =>
        h.evidence.every((r) => !blocked.includes(r.id)),
      );
      if (
        before.evidence.length &&
        before.basis.every((r) => !blocked.includes(r.id)) &&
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
    if (n.evidence.some((c) => c.expiresAt !== undefined && c.expiresAt <= w.asOf))
      n.reasons.push("expired");
    n.reasons = sorted(n.reasons);
    n.contrasts = sorted(n.contrasts);
    n.proposals = ordered(n.proposals);
  }
  graph.nodes = ordered([...map.values()], (n) => n.id);
  graph.links = ordered(links);
  graph.unresolved = graph.nodes
    .filter((n) => n.status !== "settled" && !n.reasons.includes("inapplicable"))
    .map((n) => n.id);
  graph.links = graph.links.map((l) => ({ ...l, state: truth(map.get(l.to)!, l.equals) }));
  const delta = diff(old, graph);
  if (!readable || changes?.forgotten?.length || changes?.revoked?.length) delta.removed = [];
  return { graph, changes: delta, inspected };
}
