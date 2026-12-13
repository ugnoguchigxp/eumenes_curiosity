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
  Relationship,
  World,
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

type Task = { id: string; apply: () => void };
const expired = (e: { expiresAt?: number }, at: number) =>
  e.expiresAt !== undefined && e.expiresAt <= at;

/** Mutable working state of one reconcileGraph call; never leaves this module. */
class Run {
  readonly world: World;
  readonly old: Graph | undefined;
  readonly blocked: string[];
  readonly readable: boolean;
  readonly full: boolean;
  readonly sources: Ref[];
  readonly current: (r: Ref) => boolean;
  readonly nodes = new Map<string, Proposition>();
  readonly prior: Map<string, Proposition>;
  readonly links: Link[] = [];
  readonly limit: number;
  readonly graph: Graph;
  /** Non-undefined only when a validated cursor prefix of `old` may be reused. */
  readonly resume: Graph | undefined;
  inspected = 0;
  truncated = false;
  expandedTasks = 0;

  constructor({ world, previous, changes, limits, attempts }: GraphInput) {
    checkWorld(world);
    this.world = world;
    this.old = previous && sameScope(previous.scope, world.scope) ? previous : undefined;
    const old = this.old;
    this.blocked = sorted([
      ...(old?.blocked ?? []),
      ...(changes?.forgotten ?? []),
      ...(changes?.revoked ?? []),
    ]);
    const blocked = this.blocked;
    this.readable = world.coverage === "complete" || world.coverage === "partial";
    const readable = this.readable;
    this.sources = ordered(
      world.sources.filter((r) => readable && !blocked.includes(r.id)),
      refKey,
    );
    const sources = this.sources;
    const allowed = new Set(sources.map(refKey));
    this.current = (r: Ref) => validRef(r) && allowed.has(refKey(r));
    this.prior = new Map(old?.nodes.map((n) => [n.id, n]));
    this.limit = limits?.maxNodes ?? Number.MAX_SAFE_INTEGER;
    valid(Number.isSafeInteger(this.limit) && this.limit >= 0, "limits.maxNodes");
    valid(blocked.every(named), "changes.forgotten/revoked");
    this.graph = {
      scope: { ...world.scope },
      revision: world.revision,
      asOf: world.asOf,
      coverage: world.coverage,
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
    this.full = world.coverage === "complete";
    // The input revision identifies an immutable, authorized snapshot. Count
    // distinct new propositions, including facts and method inputs, per page.
    const current = this.current;
    this.resume =
      this.full &&
      old?.revision === world.revision &&
      (old.coverage === "complete" || old.cursor?.revision === world.revision) &&
      old.asOf === world.asOf &&
      canonical(old.blocked) === canonical(blocked) &&
      canonical(old.sources) === canonical(sources) &&
      old.nodes.every((n) => n.basis.length && n.basis.every(current))
        ? old
        : undefined;
  }

  idOf(t: Target) {
    return propositionId(this.world.scope, t);
  }

  /** Admit a proposition into this page, or report that the page is full. */
  fits(t: Target) {
    const id = this.idOf(t);
    if (this.nodes.has(id) || (this.resume && this.prior.has(id))) return true;
    if (this.inspected < this.limit) {
      this.inspected++;
      return true;
    }
    this.truncated = true;
    return false;
  }

  ensure(t: Target) {
    const id = this.idOf(t);
    let node = this.nodes.get(id);
    if (!node) {
      node = {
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
      this.nodes.set(id, node);
    }
    return node;
  }

  add(c: Claim) {
    const node = this.ensure(c.target);
    node.evidence.push(c);
    node.basis = references(...node.basis, ...refsOf(c));
  }

  connect(
    from: Proposition,
    to: Proposition,
    kind: Link["kind"],
    via?: string,
    equals?: Requirement["equals"],
  ) {
    this.links.push({
      from: from.id,
      to: to.id,
      kind,
      state: truth(to, equals),
      ...(via ? { via } : {}),
      ...(equals ? { equals } : {}),
    });
  }

  need(t: Target, why: string, basis: Ref[], impact = 0) {
    const node = this.ensure(t);
    node.basis = references(...node.basis, ...basis);
    node.reasons.push(why);
    node.impact = Math.max(node.impact, impact);
    return node;
  }
}

/** Facts, plus the members of every "many" fact as boolean propositions. */
function ingestClaims(run: Run) {
  const { world } = run;
  for (const c of ordered(world.claims)) {
    if (
      (c.scope && !sameScope(world.scope, c.scope)) ||
      !refsOf(c).every(run.current) ||
      c.observedAt > world.asOf ||
      !run.fits(c.target)
    )
      continue;
    run.add(c);
    if (c.target.many && c.value.kind === "entity") {
      const { many: _, ...base } = c.target;
      const member = { ...base, kind: "boolean" as const, object: c.value.entityId };
      if (run.fits(member))
        run.add({ ...c, target: member, value: { kind: "boolean", value: true } });
    }
  }
  for (const n of run.nodes.values())
    Object.assign(n, assess(n.target, n.evidence, world.asOf));
  for (const n of run.nodes.values())
    if (n.target.many)
      for (const a of n.answers)
        if (a.kind === "entity") {
          const member = run.nodes.get(
            run.idOf({ ...n.target, many: false, object: a.entityId, kind: "boolean" }),
          );
          if (member) run.connect(n, member, "member");
        }
}

const relationshipTarget = (run: Run, e: Relationship): Target => ({
  subject: e.from,
  predicate: e.relation,
  object: e.to,
  kind: "boolean",
  ...(e.period ? { period: e.period } : {}),
  ...(e.condition
    ? { condition: canonical([run.idOf(e.condition.target), e.condition.equals ?? null]) }
    : {}),
});

/** Store relations as first-class propositions even with no retrieval method. */
function ingestRelationships(run: Run, edges: Relationship[]) {
  const { world } = run;
  const disputed = new Set<string>();
  for (const e of edges) {
    const target = relationshipTarget(run, e);
    if (!run.fits(target)) continue;
    const node = run.ensure(target);
    const condition = e.condition ? run.nodes.get(run.idOf(e.condition.target)) : undefined;
    const applies =
      !e.condition || (condition && truth(condition, e.condition.equals) === "satisfied");
    const adopted =
      applies &&
      (!e.status || e.status === "active") &&
      (!e.freshness || e.freshness === "fresh");
    run.add({
      target,
      value: { kind: "boolean", value: true },
      origin: adopted ? "verified" : "hypothesis",
      source: e.source,
      observedAt: 0,
      proof: key(e.id, e.version),
      ...(e.expiresAt !== undefined ? { expiresAt: e.expiresAt } : {}),
    });
    Object.assign(node, assess(node.target, node.evidence, world.asOf));
    if (e.status === "disputed") disputed.add(node.id);
    if (disputed.has(node.id)) {
      node.status = "disputed";
      node.answers = [];
    }
  }
}

/** One task per stored relationship: attach its condition, then its requirements. */
function edgeTasks(run: Run, edges: Relationship[]): Task[] {
  const { world } = run;
  const tasks: Task[] = [];
  for (const e of edges) {
    const parentId = run.idOf(relationshipTarget(run, e));
    if (!run.nodes.has(parentId)) continue;
    tasks.push({
      id: key("edge", e.id),
      apply() {
        // The validated cursor prefix can replace the object for this ID.
        // Attach the condition and its hold to the active record.
        const parent = run.nodes.get(parentId)!;
        if (e.condition) {
          if (!run.fits(e.condition.target)) return;
          const test =
            run.nodes.get(run.idOf(e.condition.target)) ??
            run.need(e.condition.target, "condition", [e.source], e.impact);
          run.connect(parent, test, "condition", e.id, e.condition.equals);
          const state = truth(test, e.condition.equals);
          if (state !== "satisfied") {
            parent.reasons.push(state === "violated" ? "inapplicable" : "conditional");
            return;
          }
        }
        if (
          (e.status !== undefined && e.status !== "active") ||
          (e.freshness !== undefined && e.freshness !== "fresh") ||
          expired(e, world.asOf) ||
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
          if (!run.fits(r.target)) return;
          const child = run.need(r.target, "dependency", [e.source], e.impact);
          run.connect(parent, child, "requires", e.id, r.equals);
        }
      },
    });
  }
  return tasks;
}

/** One task per interpretation whose basis is still current and anchored on a settled fact. */
function proposalTasks(run: Run): Task[] {
  const { world } = run;
  const tasks: Task[] = [];
  for (const p of ordered(world.proposals ?? [])) {
    if (
      !p.basis.length ||
      !p.basis.every(run.current) ||
      p.trials?.some((t) => !run.current(t.source))
    )
      continue;
    const anchor = run.nodes.get(run.idOf(p.anchor));
    if (
      !anchor ||
      anchor.status !== "settled" ||
      !p.basis.some((b) =>
        anchor.evidence.some(
          (c) =>
            (c.origin === "verified" || (c.origin === "derived" && !!c.roots?.length)) &&
            (c.expiresAt === undefined || c.expiresAt > world.asOf) &&
            anchor.answers.some((a) => canonical(a) === canonical(c.value)) &&
            refsOf(c).some((r) => refKey(r) === refKey(b)),
        ),
      )
    )
      continue;
    tasks.push({
      id: key("proposal", run.idOf(p.target), anchor.id, canonical(p)),
      apply() {
        const pairs = distinctions(p, run.current);
        if (!pairs.length && !p.assumption) return;
        if (p.assumption && !accepts(p.target, p.assumption)) return;
        if (!run.fits(p.target)) return;
        const node = run.need(
          p.target,
          pairs.length ? "untested_alternative" : "implicit_premise",
          p.basis,
        );
        node.contrasts.push(...pairs);
        node.proposals.push(p);
        if (p.assumption) {
          run.add({
            target: p.target,
            source: p.basis[0]!,
            roots: p.basis,
            origin: "hypothesis",
            proof: "proposed",
            observedAt: 0,
            value: p.assumption,
          });
          if (node.status === "open" && !node.answers.length) node.status = "tentative";
        }
        run.connect(anchor, node, "assumes", undefined, p.assumption);
      },
    });
  }
  return tasks;
}

/**
 * Run tasks in stable ID order. `expandedTasks` is the cursor: tasks before it were
 * applied by earlier pages, whose nodes and links are restored from `resume`.
 */
function expandTasks(run: Run, tasks: Task[]) {
  if (!run.full || run.truncated) return;
  const sortedTasks = tasks.sort((a, b) => compare(a.id, b.id));
  const { resume } = run;
  if (resume && resume.cursor?.expanded) {
    run.expandedTasks = resume.cursor.expanded;
    for (const n of resume.nodes)
      run.nodes.set(n.id, {
        ...n,
        methods: [],
        reasons: [...n.reasons],
        contrasts: [...n.contrasts],
        proposals: [...n.proposals],
        evidence: [...n.evidence],
      });
    run.links.push(...resume.links);
  }
  for (; run.expandedTasks < sortedTasks.length; run.expandedTasks++) {
    sortedTasks[run.expandedTasks]!.apply();
    if (run.truncated) break;
  }
}

/** Prerequisites are edges of a method, not unconditional requirements of its target. */
function expandMethods(run: Run) {
  const { world, sources } = run;
  const queue = [...run.nodes.values()];
  const expanded = new Set<string>();
  for (const n of queue) {
    if (run.truncated) break;
    if (expanded.has(n.id)) continue;
    expanded.add(n.id);
    if (
      n.status === "settled" ||
      n.reasons.includes("inapplicable") ||
      run.graph.coverage !== "complete"
    )
      continue;
    n.methods = ordered(
      world.methods.filter((m) => usable(m, n.target, world, run.current)),
      (m) => m.id,
    );
    for (const m of n.methods)
      for (const input of m.inputs ?? []) {
        if (!run.fits(input)) break;
        const dep = run.need(
          input,
          "method_input",
          [sources.find((r) => r.id === m.sourceId)!],
          n.impact,
        );
        run.connect(n, dep, "input", m.id);
        if (!expanded.has(dep.id)) queue.push(dep);
      }
  }
}

/** Seal each node: order evidence, carry forward history, and settle its reasons. */
function sealNodes(run: Run) {
  const { world, old, blocked } = run;
  for (const n of run.nodes.values()) {
    n.evidence = ordered(n.evidence);
    const before = run.prior.get(n.id);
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
    if (n.evidence.some((c) => expired(c, world.asOf))) n.reasons.push("expired");
    n.reasons = sorted(n.reasons);
    n.contrasts = sorted(n.contrasts);
    n.proposals = ordered(n.proposals);
  }
}

/** World is the complete authorized slice, not an incremental bag of facts. */
export function reconcileGraph(input: GraphInput): GraphRevision {
  const run = new Run(input);
  const { world, graph, old } = run;
  const { changes } = input;
  ingestClaims(run);
  const edges = ordered(
    world.edges.filter((e) => run.current(e.source)),
    (e) => e.id,
  );
  ingestRelationships(run, edges);
  expandTasks(run, [...edgeTasks(run, edges), ...proposalTasks(run)]);
  expandMethods(run);
  if (run.truncated) {
    graph.coverage = "partial";
    if (run.full)
      graph.cursor = {
        revision: world.revision,
        offset: run.nodes.size,
        expanded: run.expandedTasks,
      };
  }
  sealNodes(run);
  graph.nodes = ordered([...run.nodes.values()], (n) => n.id);
  graph.links = ordered(run.links);
  graph.unresolved = graph.nodes
    .filter((n) => n.status !== "settled" && !n.reasons.includes("inapplicable"))
    .map((n) => n.id);
  graph.links = graph.links.map((l) => ({
    ...l,
    state: truth(run.nodes.get(l.to)!, l.equals),
  }));
  const delta = diff(old, graph);
  if (!run.readable || changes?.forgotten?.length || changes?.revoked?.length)
    delta.removed = [];
  return { graph, changes: delta, inspected: run.inspected };
}
