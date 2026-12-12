import { appendFileSync } from "node:fs";
import { test } from "bun:test";
import { evaluate, resolve } from "eumenes-curiosity";
import type {
  Candidate,
  Evaluation,
  EvaluationInput,
  ResolveInput,
  Resolution,
} from "eumenes-curiosity";
let traces: unknown[] = [];
export function record(data: unknown) {
  if (process.env.CURIOSITY_EVIDENCE) traces.push(JSON.parse(JSON.stringify(data)));
}
export function check(name: string, fn: () => void | Promise<void>) {
  test(
    name,
    async () => {
      traces = [];
      await fn();
      const path = process.env.CURIOSITY_EVIDENCE;
      if (path) appendFileSync(path, JSON.stringify({ name, passed: true, traces }) + "\n");
    },
    60000,
  );
}
export function inspect(e: Evaluation) {
  const q =
    e.status === "candidate" ? e.candidate : e.status === "deferred" ? e.question : undefined;
  return {
    status: e.status,
    reason: e.status === "candidate" ? undefined : e.reason,
    question: q?.questionId,
    reasons: q?.reasons,
    evidence: q?.evidence,
    operation: e.state.open?.operationKey,
    values: e.state.values,
    invalidated: e.invalidated,
    recomputed: e.recomputed,
    inspected: e.inspected,
  };
}
export function run(input: EvaluationInput) {
  const e = evaluate(input);
  record(inspect(e));
  return e;
}
export function candidate(input: EvaluationInput): Candidate {
  const e = run(input);
  if (e.status !== "candidate") throw new Error("expected candidate, got " + e.reason);
  return e.candidate;
}
export function answer(input: ResolveInput): Resolution {
  const e = resolve(input);
  record(e.status === "proposed" ? inspect(e.next) : e);
  return e;
}
