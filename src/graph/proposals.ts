import { canonical, key, refKey, sorted } from "../shared.js";
import { accepts, isLiveVerified, named, ordered, refsOf, truth } from "./model.js";
import { type Run, type Task } from "./run.js";
import type { Proposal, Ref } from "./types.js";

export function distinctions(p: Proposal, current: (r: Ref) => boolean) {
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
        (!p.caseRef && (a.decisionId ?? a.decision) === (b.decisionId ?? b.decision)) ||
        !accepts(p.target, a.prediction) ||
        !accepts(p.target, b.prediction) ||
        (canonical(a.prediction) === canonical(b.prediction) &&
          canonical(a.interval) === canonical(b.interval))
      )
        continue;
      if (
        trials.length &&
        !trials.some((t) => t.hypothesisId === a.id || t.hypothesisId === b.id)
      )
        continue;
      pairs.push(
        a.interval || b.interval
          ? canonical(ordered([a, b].map((h) => h.interval ?? h.prediction)))
          : canonical(ordered([a.prediction, b.prediction])),
      );
    }
  return sorted(pairs);
}

/** One task per interpretation whose basis is still current and anchored on a settled fact. */
export function proposalTasks(run: Run): Task[] {
  const { world } = run;
  const tasks: Task[] = [];
  for (const p of ordered(world.proposals ?? [])) {
    if (
      !p.basis.length ||
      !p.basis.every(run.current) ||
      (p.recordedAt !== undefined && p.recordedAt > world.asOf) ||
      p.premises?.some((d) => {
        const n = run.nodes.get(run.idOf(d.target));
        return (
          !n ||
          truth(n, d.value) !== "satisfied" ||
          !n.evidence.some(
            (c) =>
              c.proof === d.proof &&
              isLiveVerified(c, world.asOf) &&
              refKey(c.source) === refKey(d.source) &&
              canonical(c.value) === canonical(d.value),
          )
        );
      }) ||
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
            isLiveVerified(c, world.asOf) &&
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
        if (
          !pairs.length &&
          !p.assumption &&
          (!p.caseRef || !p.alternatives?.length || p.trials?.length)
        )
          return;
        if (p.assumption && !accepts(p.target, p.assumption)) return;
        if (!run.fits(p.target)) return;
        const node = run.need(
          p.target,
          pairs.length
            ? "untested_alternative"
            : p.assumption
              ? "implicit_premise"
              : "prediction",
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
            observedAt: p.recordedAt ?? (world.asOf < 0 ? Number.MIN_SAFE_INTEGER : 0),
            value: p.assumption,
          });
          if (node.status === "open" && !node.answers.length) node.status = "tentative";
        }
        if (p.caseRef && !p.assumption)
          run.connect(anchor, node, "predicts", refKey(p.caseRef));
        else run.connect(anchor, node, "assumes", undefined, p.assumption);
      },
    });
  }
  return tasks;
}
