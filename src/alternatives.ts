import type { Hypothesis, Question, Ref, Snapshot } from "./contracts.js";
import { compare, matches, refKey, references } from "./identity.js";

// Evaluate one unresolved split at a time. A trial on a resolved ancestor or
// an unrelated interval neither supports nor refutes the current comparison.
export function explain(s: Snapshot, q: Question, blocked: Set<string>): Question {
  const current = new Set(s.sources.filter((r) => !blocked.has(r.id)).map(refKey));
  const hypotheses: Hypothesis[] = [],
    evidence: Ref[] = [];
  for (const intervalId of q.intervalIds) {
    const relevant = s.hypotheses.filter((h) => h.intervalId === intervalId);
    const ids = new Set(relevant.map((h) => h.id));
    const trials = s.trials.filter(
      (t) =>
        ids.has(t.hypothesisId) && matches(t, s.comparison) && current.has(refKey(t.source)),
    );
    if (
      new Set(trials.map((t) => t.operationId)).size < 2 ||
      new Set(trials.map((t) => t.hypothesisId)).size !== 1
    )
      continue;
    const tested = relevant.find((h) => h.id === trials[0]!.hypothesisId);
    if (
      !tested ||
      trials.some(
        (t) =>
          t.evidence.length ||
          t.counterevidence.length ||
          (t.direction === "min" ? t.result < t.baseline : t.result > t.baseline),
      )
    )
      continue;
    const alternatives = relevant
      .filter((h) => h.longer !== tested.longer && h.decision !== tested.decision)
      .sort((a, b) => compare(a.id, b.id));
    if (!alternatives.length) continue;
    hypotheses.push(tested, ...alternatives);
    for (const t of trials) evidence.push(t.source);
  }
  if (!hypotheses.length) return q;
  return {
    ...q,
    reasons: ["missing_observation", "untested_alternative"],
    hypotheses: hypotheses.map((h) => ({ ...h })),
    evidence: references(...q.evidence, ...evidence),
  };
}
