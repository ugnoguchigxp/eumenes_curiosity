import { sorted, type Ref } from "../shared.js";
import type { CaseAssessment, Graph, Link, Proposition } from "./types.js";

export type GraphIndex = {
  lookup: Map<string, Proposition>;
  byEntity: Map<string, string[]>;
  sources: Map<string, Ref>;
  from: Map<string, Link[]>;
  children: Map<string, Set<string>>;
  inputsTo: Map<string, Link[]>;
  parents: Map<string, Set<string>>;
  linksByEndpoint: Map<string, { index: number; link: Link }[]>;
  reach: Map<string, string[]>;
  unresolvedSet: Set<string>;
  checks: string[];
  checksSet: Set<string>;
  assessmentsByQuestion: Map<string, { index: number; assessment: CaseAssessment }[]>;
};

// Adjacency is built once per graph/session so inspect, select and review avoid full scans.
export function buildIndex(g: Graph): GraphIndex {
  const from = new Map<string, Link[]>(),
    children = new Map<string, Set<string>>(),
    inputsTo = new Map<string, Link[]>(),
    parents = new Map<string, Set<string>>(),
    linksByEndpoint = new Map<string, { index: number; link: Link }[]>(),
    sources = new Map<string, Ref>(),
    lookup = new Map<string, Proposition>(),
    byEntity = new Map<string, string[]>(),
    assessmentsByQuestion = new Map<string, { index: number; assessment: CaseAssessment }[]>(),
    checks: string[] = [];

  for (const s of g.sources) if (!sources.has(s.id)) sources.set(s.id, s);

  const addEntity = (entity: string, id: string) => {
    const list = byEntity.get(entity);
    if (list) {
      if (list[list.length - 1] !== id) list.push(id);
    } else byEntity.set(entity, [id]);
  };
  for (const n of g.nodes) {
    lookup.set(n.id, n);
    if (n.verification && n.status === "settled") checks.push(n.id);
    addEntity(n.target.subject, n.id);
    if (n.target.object) addEntity(n.target.object, n.id);
    for (const a of n.answers) if (a.kind === "entity") addEntity(a.entityId, n.id);
  }

  for (const [index, l] of g.links.entries()) {
    const out = from.get(l.from);
    if (out) out.push(l);
    else from.set(l.from, [l]);

    const childSet = children.get(l.from);
    if (childSet) childSet.add(l.to);
    else children.set(l.from, new Set([l.to]));

    if (l.kind === "input") {
      const into = inputsTo.get(l.to);
      if (into) into.push(l);
      else inputsTo.set(l.to, [l]);
    }
    const set = parents.get(l.to);
    if (set) set.add(l.from);
    else parents.set(l.to, new Set([l.from]));

    const entry = { index, link: l };
    const fromLinks = linksByEndpoint.get(l.from);
    if (fromLinks) fromLinks.push(entry);
    else linksByEndpoint.set(l.from, [entry]);
    if (l.to !== l.from) {
      const toLinks = linksByEndpoint.get(l.to);
      if (toLinks) toLinks.push(entry);
      else linksByEndpoint.set(l.to, [entry]);
    }
  }

  for (const [index, assessment] of (g.assessments ?? []).entries()) {
    const seenQuestions = new Set<string>();
    for (const obs of assessment.observations) {
      if (seenQuestions.has(obs.questionId)) continue;
      seenQuestions.add(obs.questionId);
      const list = assessmentsByQuestion.get(obs.questionId) ?? [];
      list.push({ index, assessment });
      assessmentsByQuestion.set(obs.questionId, list);
    }
  }

  return {
    lookup,
    byEntity,
    sources,
    from,
    children,
    inputsTo,
    parents,
    linksByEndpoint,
    reach: new Map(),
    unresolvedSet: new Set(g.unresolved),
    checks,
    checksSet: new Set(checks),
    assessmentsByQuestion,
  };
}

// Same traversal as inspectGraph(g, { id, direction: "in" }) without its per-call setup.
export function affected(ix: GraphIndex, id: string): string[] {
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
