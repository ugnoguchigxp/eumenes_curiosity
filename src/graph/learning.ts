import { canonical, compare, key, references, refKey, sorted } from "../shared.js";
import { assess, isLiveVerified, ordered, refsOf, targetKey } from "./model.js";
import type {
  Answer,
  CaseAssessment,
  Claim,
  Graph,
  Hypothesis,
  PredictionAssessment,
  Proposal,
  Proposition,
  Ref,
  Method,
} from "./types.js";

// Only a settled, live and specifically identified premise can support a
// derivation. A cycle without an independently grounded starting point drops out.
export function groundedClaims(input: Claim[], at: number): Claim[] {
  if (!input.some((c) => c.dependencies)) return input;
  const byTarget = new Map<string, Claim[]>();
  const save = (c: Claim) => {
    const id = targetKey(c.target);
    const group = byTarget.get(id) ?? [];
    group.push(c);
    byTarget.set(id, group);
  };
  for (const c of input) if (!c.dependencies) save(c);
  let pending = input.filter((c) => c.dependencies);
  const targets = new Map<string, number>();
  for (const c of pending) {
    const id = targetKey(c.target);
    targets.set(id, (targets.get(id) ?? 0) + 1);
  }
  const premiseKey = (target: Claim["target"], source: Ref, proof: string, value: Answer) =>
    key(targetKey(target), refKey(source), proof, canonical(value));
  while (pending.length) {
    const deferred: Claim[] = [];
    for (const c of pending) {
      if (c.dependencies!.some((d) => targets.has(targetKey(d.target)))) {
        deferred.push(c);
        continue;
      }
      const id = targetKey(c.target);
      const left = targets.get(id)! - 1;
      if (left) targets.set(id, left);
      else targets.delete(id);
      const roots: Ref[] = [...c.roots!];
      const valid = c.dependencies!.every((d) => {
        const rows = byTarget.get(targetKey(d.target)) ?? [];
        const outcome = assess(d.target, rows, at);
        if (
          outcome.status !== "settled" ||
          !outcome.answers.some((a) => canonical(a) === canonical(d.value))
        )
          return false;
        const source = rows.find(
          (r) =>
            r.proof === d.proof &&
            refKey(r.source) === refKey(d.source) &&
            canonical(r.value) === canonical(d.value) &&
            isLiveVerified(r, at),
        );
        if (!source) return false;
        roots.push(...refsOf(source));
        return true;
      });
      if (valid) save({ ...c, roots: references(...roots) });
    }
    if (deferred.length === pending.length) {
      // Prune ungrounded cycles or unsatisfied derivations without dropping valid
      // claims that share a target with a cycle.
      const reachable = new Set<string>();
      for (const rows of byTarget.values())
        for (const r of rows)
          if (isLiveVerified(r, at))
            reachable.add(premiseKey(r.target, r.source, r.proof, r.value));
      const groundable = new Set<Claim>();
      let grew = true;
      while (grew) {
        grew = false;
        for (const c of pending) {
          if (groundable.has(c)) continue;
          if (
            c.dependencies!.every((d) =>
              reachable.has(premiseKey(d.target, d.source, d.proof, d.value)),
            )
          ) {
            groundable.add(c);
            if (isLiveVerified(c, at))
              reachable.add(premiseKey(c.target, c.source, c.proof, c.value));
            grew = true;
          }
        }
      }
      if (groundable.size === pending.length) {
        // Resolve well-founded claims stalled only by a target-level wait cycle
        // when no pending claims on their dependency targets can disrupt settling.
        const pendingByTarget = new Map<string, Claim[]>();
        for (const c of pending) {
          const id = targetKey(c.target);
          const group = pendingByTarget.get(id) ?? [];
          group.push(c);
          pendingByTarget.set(id, group);
        }
        const settledWith = (target: Claim["target"], rows: Claim[], value: Answer) => {
          const out = assess(target, rows, at);
          return (
            out.status === "settled" &&
            out.answers.some((a) => canonical(a) === canonical(value))
          );
        };
        const depStable = (d: NonNullable<Claim["dependencies"]>[number]) => {
          const depId = targetKey(d.target);
          const rows = byTarget.get(depId) ?? [];
          if (!settledWith(d.target, rows, d.value)) return false;
          if (
            !rows.some(
              (r) =>
                r.proof === d.proof &&
                refKey(r.source) === refKey(d.source) &&
                canonical(r.value) === canonical(d.value) &&
                isLiveVerified(r, at),
            )
          )
            return false;
          const extra = pendingByTarget.get(depId) ?? [];
          if (!extra.length) return true;
          return (
            extra.every((p) => settledWith(d.target, [...rows, p], d.value)) &&
            settledWith(d.target, [...rows, ...extra], d.value)
          );
        };
        const safe = pending.filter((c) => c.dependencies!.every(depStable));
        if (!safe.length) break;
        const safeSet = new Set(safe);
        for (const c of safe) {
          const roots: Ref[] = [...c.roots!];
          for (const d of c.dependencies!) {
            const rows = byTarget.get(targetKey(d.target)) ?? [];
            const source = rows.find(
              (r) =>
                r.proof === d.proof &&
                refKey(r.source) === refKey(d.source) &&
                canonical(r.value) === canonical(d.value) &&
                isLiveVerified(r, at),
            )!;
            roots.push(...refsOf(source));
          }
          save({ ...c, roots: references(...roots) });
        }
        pending = pending.filter((c) => !safeSet.has(c));
        targets.clear();
        for (const c of pending) {
          const id = targetKey(c.target);
          targets.set(id, (targets.get(id) ?? 0) + 1);
        }
        continue;
      }
      pending = pending.filter((c) => groundable.has(c));
      targets.clear();
      for (const c of pending) {
        const id = targetKey(c.target);
        targets.set(id, (targets.get(id) ?? 0) + 1);
      }
      continue;
    }
    pending = deferred;
  }
  return ordered([...byTarget.values()].flat());
}

type Case = { caseRef: Ref; predictions: Map<Proposition, Proposal[]> };
type Verdict = "matched" | "refuted" | "unknown";
function verdict(h: Hypothesis, answer: Answer, error: number): Verdict {
  if (answer.kind !== "number")
    return canonical(answer) === canonical(h.prediction) ? "matched" : "refuted";
  if (!h.interval) return "unknown";
  const { min, max } = h.interval;
  if (answer.value + error < min || answer.value - error > max) return "refuted";
  if (min <= answer.value - error && answer.value + error <= max) return "matched";
  return "unknown";
}
function predicted(p: Proposal) {
  if (p.alternatives?.length) return p.alternatives;
  if (!p.assumption) return [];
  return [{ id: "premise", prediction: p.assumption, decision: "premise" }];
}
function sources(n: Proposition, at: number) {
  if (n.status !== "settled" || n.target.many || n.answers.length !== 1) return [];
  const live = n.evidence.filter((c) => isLiveVerified(c, at));
  const top = live.reduce((p, c) => Math.max(p, c.priority ?? 0), -Infinity);
  return live.filter(
    (c) => (c.priority ?? 0) === top && canonical(c.value) === canonical(n.answers[0]),
  );
}
function independent(sets: Ref[][]) {
  return sets.some((a, i) =>
    sets.slice(i + 1).some((b) => !b.some((s) => a.some((t) => t.id === s.id))),
  );
}

function evaluate(group: Case, graph: Graph, methods: Method[]): CaseAssessment {
  const entries = [...group.predictions].sort(([a], [b]) => compare(a.id, b.id));
  const proposals = entries.flatMap(([, ps]) => ps);
  const ids = sorted(
    proposals.flatMap((p) => [...(p.hypothesisIds ?? []), ...predicted(p).map((h) => h.id)]),
  );
  const eliminated = new Set<string>();
  const basis = proposals.flatMap((p) => p.basis);
  const observations = entries.map(([n, ps]): PredictionAssessment => {
    const facts = sources(n, graph.asOf);
    const evidence = references(...facts.flatMap(refsOf));
    basis.push(...evidence);
    const row: PredictionAssessment = {
      questionId: n.id,
      matched: [],
      refuted: [],
      unknown: [],
      evidence,
    };
    const error = facts.reduce((a, c) => Math.max(a, c.errorBound ?? 0), 0);
    for (const id of ids) {
      const judgments = new Set<Verdict>();
      for (const p of ps) {
        const h = predicted(p).find((x) => x.id === id);
        if (!h) continue;
        const early =
          facts.length &&
          facts.every((c) => p.recordedAt === undefined || p.recordedAt <= c.observedAt);
        judgments.add(early ? verdict(h, n.answers[0]!, error) : "unknown");
      }
      const v = judgments.size === 1 ? [...judgments][0]! : "unknown";
      row[v].push(id);
      if (v === "refuted") eliminated.add(id);
    }
    return row;
  });
  const remaining = ids.filter((id) => !eliminated.has(id));
  const tested = observations.filter((o) => o.evidence.length);
  const status = !tested.length
    ? "untested"
    : !remaining.length && ids.length
      ? "unexplained"
      : tested.some((o) => o.unknown.some((id) => remaining.includes(id)))
        ? "inconclusive"
        : "consistent";
  if (status === "unexplained") {
    // First prefer an observation which refutes everyone by itself. For a
    // jointly inconsistent set recheck the latest discriminating observation.
    const candidates = tested.filter((o) => o.refuted.length);
    const last = (o: PredictionAssessment) =>
      sources(entries.find(([n]) => n.id === o.questionId)![0], graph.asOf).reduce(
        (t, c) => Math.max(t, c.observedAt),
        -Infinity,
      );
    candidates.sort(
      (a, b) =>
        Number(b.refuted.length === ids.length) - Number(a.refuted.length === ids.length) ||
        last(b) - last(a) ||
        compare(a.questionId, b.questionId),
    );
    const check = candidates[0]!;
    const n = entries.find(([n]) => n.id === check.questionId)![0];
    const lineage = sources(n, graph.asOf).map((c) =>
      references(
        ...refsOf(c),
        ...methods
          .filter((m) => m.scope === graph.scope.scope && m.sourceId === c.source.id)
          .flatMap((m) => m.origins ?? []),
      ),
    );
    if (independent(lineage)) check.verification = "corroborated";
    else {
      check.verification = "needed";
      n.verification = {
        cases: references(...(n.verification?.cases ?? []), group.caseRef),
        exclude: references(...(n.verification?.exclude ?? []), ...lineage.flat()),
      };
    }
  }
  return {
    caseRef: group.caseRef,
    basis: references(...basis),
    observations,
    remaining,
    status,
  };
}

export function casesFor(nodes: Iterable<Proposition>, graph: Graph, methods: Method[]) {
  const groups = new Map<string, Case>();
  for (const n of nodes) {
    delete n.verification;
    for (const p of n.proposals) {
      if (!p.caseRef && !p.assumption) continue;
      const caseRef = p.caseRef ?? {
        id: key("premise", n.id, canonical(p.anchor)),
        version: canonical([p.basis, p.assumption]),
      };
      const id = refKey(caseRef);
      const group = groups.get(id) ?? {
        caseRef,
        predictions: new Map<Proposition, Proposal[]>(),
      };
      const list = group.predictions.get(n) ?? [];
      // Generated true/false decisions are not competing forecasts of a premise.
      list.push(p.caseRef ? p : { ...p, alternatives: undefined });
      group.predictions.set(n, list);
      groups.set(id, group);
    }
  }
  return ordered([...groups.values()], (g) => refKey(g.caseRef)).map((group) =>
    evaluate(group, graph, methods),
  );
}

// A corroborated exception can inform a new trace. Keep it separate from
// today's evidence, predictions and votes. Losing either root withdraws it.
export function transfer(nodes: Map<string, Proposition>, graph: Graph) {
  if (!graph.assessments?.length) return;
  const examples = new Map<
    string,
    { group: CaseAssessment; node: Proposition; at: number; error: number }[]
  >();
  const analogies = new Map<
    string,
    { group: CaseAssessment; node: Proposition; at: number; error: number }[]
  >();
  const metric = (p: Proposal) =>
    key(p.learningKey, targetKey({ ...p.target, period: undefined }));
  const analogyMetric = (p: Proposal) =>
    key(p.analogyKey, p.target.kind, p.target.unit ?? null, !!p.target.many);
  for (const group of graph.assessments)
    for (const result of group.observations) {
      if (
        result.verification !== "corroborated" ||
        result.matched.length ||
        result.unknown.length
      )
        continue;
      const node = nodes.get(result.questionId)!;
      const live = sources(node, graph.asOf);
      const at = live.reduce((max, c) => Math.max(max, c.observedAt), -Infinity);
      const error = live.reduce((max, c) => Math.max(max, c.errorBound ?? 0), 0);
      for (const p of node.proposals) {
        if (!p.caseRef || refKey(p.caseRef) !== refKey(group.caseRef)) continue;
        if (p.learningKey && p.target.period) {
          const id = metric(p);
          const list = examples.get(id) ?? [];
          list.push({ group, node, at, error });
          examples.set(id, list);
        }
        if (p.analogyKey) {
          const id = analogyMetric(p);
          const list = analogies.get(id) ?? [];
          list.push({ group, node, at, error });
          analogies.set(id, list);
        }
      }
    }
  for (const n of nodes.values()) {
    delete n.precedents;
    n.reasons = n.reasons.filter(
      (r) => r !== "prior_exception" && r !== "cross_domain_analogy",
    );
    let hasPrior = false;
    let hasAnalogy = false;
    for (const p of n.proposals) {
      if (!p.caseRef || p.recordedAt === undefined) continue;
      if (p.learningKey && p.target.period) {
        const hyps = predicted(p);
        if (!hyps.length) continue;
        for (const { group, node, at, error } of examples.get(metric(p)) ?? []) {
          if (
            node.id === n.id ||
            at >= p.recordedAt ||
            refKey(p.caseRef) === refKey(group.caseRef)
          )
            continue;
          const observed = node.answers[0]!;
          if (hyps.some((h) => verdict(h, observed, error) !== "refuted")) continue;
          (n.precedents ??= []).push({
            caseRef: group.caseRef,
            questionId: node.id,
            observed,
            basis: group.basis,
          });
          hasPrior = true;
        }
      }
      if (p.analogyKey) {
        const hyps = predicted(p);
        if (!hyps.length) continue;
        for (const { group, node, at, error } of analogies.get(analogyMetric(p)) ?? []) {
          if (
            node.id === n.id ||
            at >= p.recordedAt ||
            refKey(p.caseRef) === refKey(group.caseRef)
          )
            continue;
          const observed = node.answers[0]!;
          if (hyps.some((h) => verdict(h, observed, error) !== "refuted")) continue;
          (n.precedents ??= []).push({
            caseRef: group.caseRef,
            questionId: node.id,
            observed,
            basis: group.basis,
            analogyKey: p.analogyKey,
          });
          hasAnalogy = true;
        }
      }
    }
    if (n.precedents?.length) {
      n.precedents = ordered(n.precedents);
      if (hasPrior) n.reasons.push("prior_exception");
      if (hasAnalogy) n.reasons.push("cross_domain_analogy");
    }
  }
}
