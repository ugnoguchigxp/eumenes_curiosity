import type { Candidate, Derived, EvaluationInput, Ref, Report, State } from "./contracts.js";
import { canonical, contextKey, refKey, sorted } from "./identity.js";

// Source and report IDs are local to the supplied context.
export function prior(input: EvaluationInput) {
  const { previous, snapshot: s, changes } = input;
  const old =
    previous && contextKey(previous.context) === contextKey(s.context) ? previous : undefined;
  const blocked = sorted([
    ...(old?.blocked ?? []),
    ...(changes?.forgotten ?? []),
    ...(changes?.revoked ?? []),
  ]);
  return { old, blocked };
}

export function dependencies(
  input: EvaluationInput,
  old: State | undefined,
  blocked: string[],
  values: Derived[],
  open?: Candidate,
) {
  const s = input.snapshot;
  const active = new Set(s.sources.filter((r) => !blocked.includes(r.id)).map(refKey));
  const lost = (refs: Ref[]) =>
    s.coverage !== "complete" || refs.some((r) => !active.has(refKey(r)));
  // Reused values retain their object identity during this invocation.
  const retained = new Set(values);
  const removed = (old?.values ?? []).filter((v) => !retained.has(v)).map((v) => v.id);
  const prior = old?.open;
  const questions =
    prior && (!open || canonical(prior) !== canonical(open) || lost(prior.evidence))
      ? [prior.questionId]
      : [];
  const reports = old?.reports ?? [];
  const reverse = new Map<string, string[]>();
  const queue = [...removed, ...questions];
  for (const r of reports) {
    if (lost(r.evidence)) queue.push(r.id);
    for (const id of r.dependsOn) {
      const children = reverse.get(id) ?? [];
      children.push(r.id);
      reverse.set(id, children);
    }
  }
  const seen = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const child of reverse.get(id) ?? []) queue.push(child);
  }
  const invalidated = {
    values: removed,
    questions,
    reports: reports.filter((r) => seen.has(r.id)).map((r) => r.id),
  };
  const kept: Report[] = reports.filter((r) => !seen.has(r.id));
  const state: State = {
    context: { ...s.context },
    blocked,
    values,
    reports: kept,
    attempts: old?.attempts ?? [],
    ...(open ? { open } : {}),
  };
  return { state, invalidated };
}
