import type { Evaluation, EvaluationInput } from "./contracts.js";
import { validate } from "./validate.js";
import { merge } from "./candidates.js";
import { measure } from "./measurements.js";
import { choose } from "./methods.js";
import { dependencies, prior } from "./dependencies.js";

export function evaluate(input: EvaluationInput): Evaluation {
  validate(input);
  const { snapshot: s } = input;
  const { old, blocked } = prior(input);
  const excluded = new Set(blocked);
  const { values, questions, holds, inspected, recomputed } = measure(input, excluded, old);
  const limited = holds.includes("limit");
  const { candidate, hold } = choose(
    s,
    limited ? [] : merge(s, questions, excluded),
    input.limits.maxCost,
    excluded,
    old?.attempts ?? [],
  );
  const common = {
    ...dependencies(input, old, blocked, values, candidate),
    inspected,
    recomputed,
  };
  if (limited) return { ...common, status: "deferred", reason: "limit" };
  if (candidate) return { ...common, status: "candidate", candidate };
  if (hold) return { ...common, status: "deferred", ...hold };
  if (holds.length) return { ...common, status: "deferred", reason: holds[0]! };
  return { ...common, status: "none", reason: s.roots.length ? "resolved" : "no_target" };
}
