import { canonical, refKey, references, revision, sorted, valid } from "../shared.js";
import {
  checkPreviousGraph,
  checkWorld,
  named,
  ordered,
  propositionId,
  refsOf,
  sameScope,
  truth,
  validRef,
} from "./model.js";
import type {
  Attempt,
  Claim,
  Graph,
  GraphInput,
  Link,
  Proposition,
  PropositionReason,
  Ref,
  Requirement,
  Target,
  World,
} from "./types.js";

export type Task = { id: string; apply: () => void };
/** Array pairs whose `same` answer is already known, so it is not computed twice. */
export type Known = Map<object, { other: object; equal: boolean }>;

export const expired = (e: { expiresAt?: number }, at: number) =>
  e.expiresAt !== undefined && e.expiresAt <= at;

// The owner still has to supply a fresh, complete slice on every page.
// Its revision binds the content, permissions and eligibility generation.
export function sameWindow(world: World, since: number, attempts?: Attempt[]) {
  const crossed = (at?: number) => at !== undefined && since < at && at <= world.asOf;
  return (
    since < world.asOf &&
    !world.claims.some((c) => crossed(c.observedAt) || crossed(c.expiresAt)) &&
    !world.proposals?.some((p) => crossed(p.recordedAt)) &&
    !world.methods.some((m) => crossed(m.expiresAt)) &&
    !world.edges.some(
      (e) =>
        crossed(e.observedAt) ||
        crossed(e.expiresAt) ||
        (e.observedAt === undefined && since < 0 && 0 <= world.asOf),
    ) &&
    !attempts?.some((a) => crossed(a.retryAfter))
  );
}

function attemptSourceId(a: Attempt): string | undefined {
  if (a.sourceId) return a.sourceId;
  try {
    const parsed: unknown = JSON.parse(a.sourceKey);
    if (Array.isArray(parsed) && parsed.length >= 3 && typeof parsed[2] === "string")
      return parsed[2];
  } catch {
    /* ignore malformed sourceKey */
  }
  return a.basis.length === 1 ? a.basis[0]!.id : undefined;
}

export function validateAttempts(attempts: Attempt[] | undefined, path = "attempts") {
  if (attempts === undefined) return;
  valid(Array.isArray(attempts), path);
  for (const a of attempts) {
    valid(
      a &&
        named(a.sourceKey) &&
        named(a.operationKey) &&
        named(a.reason) &&
        Array.isArray(a.basis) &&
        a.basis.every(validRef),
      path,
    );
    valid(a.recordedAt === undefined || Number.isFinite(a.recordedAt), path + ".recordedAt");
    valid(a.retryAfter === undefined || Number.isFinite(a.retryAfter), path + ".retryAfter");
    valid(a.sourceId === undefined || named(a.sourceId), path + ".sourceId");
  }
}

/** Mutable working state of one reconcileGraph call; never leaves the graph pipeline. */
export class Run {
  readonly world: World;
  readonly old: Graph | undefined;
  readonly blocked: string[];
  readonly isBlocked: (id: string) => boolean;
  /** Memoised `canonical` of objects that are never mutated during this call. */
  readonly canon: (value: object) => string;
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
  /** `same` answers for evidence lists, shared by history and change detection. */
  readonly known: Known = new Map();
  inspected = 0;
  truncated = false;
  expandedTasks = 0;

  constructor(input: GraphInput) {
    valid(!!input && typeof input === "object", "input");
    const { world, previous, changes, limits, attempts, ledger, resumeClock } = input;
    checkWorld(world);
    if (previous !== undefined) checkPreviousGraph(previous);
    valid(changes === undefined || (!!changes && typeof changes === "object"), "changes");
    for (const [field, list] of [
      ["changes.forgotten", changes?.forgotten],
      ["changes.revoked", changes?.revoked],
      ["changes.recovered", changes?.recovered],
    ] as const)
      valid(list === undefined || Array.isArray(list), field);
    valid(limits === undefined || (!!limits && typeof limits === "object"), "limits");
    if (ledger !== undefined) {
      valid(ledger && typeof ledger === "object", "ledger");
      for (const [field, list] of [
        ["ledger.pending", ledger.pending],
        ["ledger.completed", ledger.completed],
        ["ledger.blocked", ledger.blocked],
      ] as const)
        valid(list === undefined || (Array.isArray(list) && list.every(named)), field);
      validateAttempts(ledger.attempts, "ledger.attempts");
    }
    this.world = world;
    this.old = previous && sameScope(previous.scope, world.scope) ? previous : undefined;
    const old = this.old;
    this.blocked = sorted([
      ...(old?.blocked ?? []),
      ...(changes?.forgotten ?? []),
      ...(changes?.revoked ?? []),
      ...(ledger?.blocked ?? []),
    ]);
    const blocked = this.blocked;
    const blockedIds = new Set(blocked);
    this.isBlocked = (id: string) => blockedIds.has(id);
    const canons = new Map<object, string>();
    this.canon = (value: object) => {
      let text = canons.get(value);
      if (text === undefined) canons.set(value, (text = canonical(value)));
      return text;
    };
    this.readable = world.coverage === "complete" || world.coverage === "partial";
    const readable = this.readable;
    this.sources = ordered(
      world.sources.filter((r) => readable && !blockedIds.has(r.id)),
      refKey,
    );
    const sources = this.sources;
    const allowed = new Map<string, Set<string>>();
    for (const r of sources) {
      const versions = allowed.get(r.id) ?? new Set<string>();
      versions.add(r.version);
      allowed.set(r.id, versions);
    }
    // Every allowed ref is a valid ref, so a hit already proves `validRef(r)`.
    this.current = (r: Ref) => !!r && !!allowed.get(r.id)?.has(r.version);
    this.prior = new Map<string, Proposition>();
    for (const n of old?.nodes ?? []) this.prior.set(n.id, n);
    const recovered = sorted(changes?.recovered ?? []);
    valid(recovered.every(named), "changes.recovered");
    const recoveredIds = new Set(recovered);
    validateAttempts(attempts, "attempts");
    this.limit = limits?.maxNodes ?? Number.MAX_SAFE_INTEGER;
    valid(Number.isSafeInteger(this.limit) && this.limit >= 0, "limits.maxNodes");
    valid(blocked.every(named), "changes.forgotten/revoked");
    const allAttempts = [
      ...(old?.attempts ?? []),
      ...(attempts ?? []),
      ...(ledger?.attempts ?? []),
    ];
    this.graph = {
      scope: { ...world.scope },
      revision: world.revision,
      asOf: world.asOf,
      coverage: world.coverage,
      ...(readable && world.coverageReasons?.length
        ? { coverageReasons: sorted(world.coverageReasons) }
        : {}),
      sources,
      blocked,
      nodes: [],
      links: [],
      unresolved: [],
      attempts: ordered(
        allAttempts.filter((a) => {
          if (!readable || !a.basis.length || a.basis.some((r) => blockedIds.has(r.id)))
            return false;
          if (a.reason === "stale") return false;
          if (a.reason === "unavailable") {
            if (
              a.retryAfter !== undefined &&
              (a.recordedAt === undefined || a.retryAfter > a.recordedAt) &&
              world.asOf >= a.retryAfter
            )
              return false;
            if (recoveredIds.size > 0) {
              const sid = attemptSourceId(a);
              if (sid && recoveredIds.has(sid)) return false;
            }
          }
          return true;
        }),
        this.canon,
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
      (!old.cursor || (old.cursor.expanded >= 0 && old.cursor.offset >= 0)) &&
      (old.asOf === world.asOf ||
        (resumeClock === true && sameWindow(world, old.asOf, allAttempts))) &&
      canonical(old.blocked) === canonical(blocked) &&
      canonical(old.sources) === canonical(sources) &&
      old.nodes.every((n) => n.basis.length && n.basis.every(current))
        ? old
        : undefined;
  }

  private readonly ids = new Map<Target, string>();
  /** A target object is never mutated during a call, so its ID is computed once. */
  idOf(t: Target) {
    let id = this.ids.get(t);
    if (id === undefined) this.ids.set(t, (id = propositionId(this.world.scope, t)));
    return id;
  }

  /** Admit a proposition into this page, or report that the page is full. */
  fits(t: Target) {
    return this.fitsId(this.idOf(t));
  }

  fitsId(id: string) {
    if (this.nodes.has(id) || (this.resume && this.prior.has(id))) return true;
    if (this.inspected < this.limit) {
      this.inspected++;
      return true;
    }
    this.truncated = true;
    return false;
  }

  ensure(t: Target, id = this.idOf(t)) {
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

  add(c: Claim, id?: string) {
    const node = this.ensure(c.target, id);
    node.evidence.push(c);
    node.basis =
      node.basis.length || c.roots?.length || c.dependencies?.length
        ? references(...node.basis, ...refsOf(c))
        : [revision(c.source)];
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

  need(t: Target, why: PropositionReason, basis: Ref[], impact = 0) {
    const node = this.ensure(t);
    node.basis = references(...node.basis, ...basis);
    node.reasons.push(why);
    node.impact = Math.max(node.impact, impact);
    return node;
  }
}
