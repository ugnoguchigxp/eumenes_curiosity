import { expect } from "bun:test";
import type { EvaluationInput, Trial, Method, Reason } from "eumenes-curiosity";
import { fixture, point, ref } from "../fixtures/trace.js";
import { check, run, candidate } from "../support/evidence.js";

const both: Reason[] = ["missing_observation", "untested_alternative"];
function reasons(i: EvaluationInput) {
  i.snapshot.methods = [];
  const e = run(i);
  if (e.status !== "deferred") throw new Error("expected deferred");
  return e.question?.reasons;
}
check("U07 multiple operations test one hypothesis; one question, two reasons", () => {
  for (const n of [2, 3, 4]) {
    const i = fixture("B"),
      s = i.snapshot;
    s.trials = s.trials.slice(0, n);
    if (n === 4) s.trials.push({ ...s.trials[0]!, operationId: "four" });
    s.trials.push({ ...s.trials[0]! });
    s.definitions[0]!.split = point("a different event", 7);
    expect(reasons(i)).toEqual(both);
  }
  const i = fixture("B");
  i.snapshot.trials = Array(3).fill(i.snapshot.trials[0]);
  expect(reasons(i)).toEqual(["missing_observation"]);
  const other = fixture("B");
  other.snapshot.hypotheses.push({
    id: "other",
    intervalId: "second",
    longer: "before",
    decision: "test delivery",
  });
  other.snapshot.trials.push({
    ...other.snapshot.trials[0]!,
    operationId: "unrelated",
    hypothesisId: "other",
    source: ref("asr"),
  });
  const c = candidate(other);
  expect(c.reasons).toEqual(both);
  expect(c.evidence).not.toContainEqual(ref("asr"));
});
check("U08 improvement, refutation, evidence and indistinguishable alternatives", () => {
  for (const modify of [
    (i: EvaluationInput) => i.snapshot.trials.forEach((t, j) => (t.result = 1900 - j * 300)),
    (i: EvaluationInput) => i.snapshot.trials[0]!.counterevidence.push(ref("test")),
    (i: EvaluationInput) => i.snapshot.trials[0]!.evidence.push(ref("test")),
    (i: EvaluationInput) => (i.snapshot.trials[0]!.hypothesisId = "h2"),
    (i: EvaluationInput) =>
      (i.snapshot.hypotheses[1]!.decision = i.snapshot.hypotheses[0]!.decision),
    (i: EvaluationInput) => (i.snapshot.hypotheses[1]!.longer = "before"),
    (i: EvaluationInput) => i.snapshot.hypotheses.pop(),
    (i: EvaluationInput) => (i.snapshot.hypotheses[1]!.intervalId = "first"),
  ]) {
    const i = fixture("B");
    modify(i);
    expect(reasons(i)).toEqual(["missing_observation"]);
  }
});
check("U09 incomparable trials and purpose boundaries", () => {
  for (const prop of ["purpose", "metric", "condition", "baseline"] as const) {
    const i = fixture("B");
    i.snapshot.trials.forEach((t: Trial, j) =>
      Object.assign(t, { [prop]: prop === "baseline" ? j : "other" + j }),
    );
    expect(reasons(i)).toEqual(["missing_observation"]);
  }
  const i = fixture("B");
  i.snapshot.comparison.purpose = "tts-only";
  expect(reasons(i)).toBeUndefined();
});
check("U10 compare A, B, C, rename asset, add sufficient direct method", () => {
  const a = candidate(fixture("A")),
    b = candidate(fixture("B")),
    i = fixture("C"),
    c = candidate(i);
  expect(a.reasons).toEqual(["missing_observation"]);
  expect(a.method.kind).toBe("direct");
  expect(b.reasons).toEqual(both);
  expect(c.reasons).toEqual(both);
  expect(c.hypotheses.map((h) => h.id)).toEqual(["h1", "h2"]);
  expect(new Set([a, b, c].map((q) => q.questionId)).size).toBe(1);
  expect(c).toMatchObject({
    origin: "curiosity",
    method: { kind: "reuse" },
    reuse: {
      originalUse: "duplicate detection",
      rejectedBecause: "missing records",
      rejectIf: "exact_record_missing",
    },
  });
  i.snapshot.methods[1]!.label = "renamed";
  expect(candidate(i)).toEqual(c);
  i.snapshot.methods[0]!.events.push("arrival");
  expect(candidate(i).method.kind).toBe("direct");
});
check("U11 unsuitable methods leave the question on hold", () => {
  for (const change of [
    (m: Method) => (m.capability = "aggregate"),
    (m: Method) => (m.input = "trace"),
    (m: Method) => (m.output = "text"),
    (m: Method) => (m.permitted = false),
    (m: Method) => (m.asset!.limitation = "inexact_match"),
    (m: Method) => (m.asset!.verification = ref("unknown")),
    (m: Method) => (m.asset!.verifiedVersion = "0"),
    (m: Method) => (m.expiresAt = 40),
    (m: Method) => (m.cost = 3),
    (m: Method) => (m.scope = "other"),
    (m: Method) => delete m.asset,
  ]) {
    const i = fixture(),
      q = candidate(i);
    change(i.snapshot.methods[1]!);
    expect(run(i)).toMatchObject({
      status: "deferred",
      question: { questionId: q.questionId },
    });
  }
});
check("U12 stable keys, merged questions and deterministic priority", () => {
  const i = fixture(),
    s = i.snapshot,
    c = candidate(i);
  s.methods.reverse();
  s.trials.reverse();
  s.observations.reverse();
  s.sources.push(ref("other"));
  expect(candidate(i)).toEqual(c);
  s.trials = [];
  expect(candidate(i).operationKey).toBe(c.operationKey);
  const m = s.methods[0]!;
  m.version = m.asset!.verifiedVersion = "2";
  expect(candidate(i).operationKey).not.toBe(c.operationKey);
  expect(candidate(i).questionId).toBe(c.questionId);
  const a = candidate(i);
  s.observations.find((x) => x.point.event === "ready")!.value++;
  expect(candidate(i).operationKey).not.toBe(a.operationKey);
  const ignored = fixture();
  ignored.snapshot.definitions[0]!.impact = 0;
  expect(run(ignored).status).toBe("deferred");
  const d = s.definitions[0]!;
  s.definitions.push({ ...d, id: "other", updates: ["more"] });
  s.roots.push("other");
  expect(candidate(i).updates).toContain("more");
  s.definitions[3]!.split = point("send");
  s.definitions[3]!.impact = 2;
  expect(candidate(i).check.point.event).toBe("send");
  s.definitions[3]!.impact = 1;
  expect(candidate(i).check.point.event).toBe("arrival");
  s.definitions[3]!.updates = ["x", "y"];
  s.methods[1]!.cost = 0.5;
  expect(candidate(i).check.point.event).toBe("send");
  s.methods[1]!.cost = 1;
  const chosen = candidate(i);
  s.roots.reverse();
  expect(candidate(i)).toEqual(chosen);
  const ids = s.roots
    .map((root) => candidate({ ...i, snapshot: { ...s, roots: [root] } }).questionId)
    .sort();
  expect(chosen.questionId).toBe(ids[0]!);
  // Embedded delimiters must not collapse distinct targets.
  const one = fixture(),
    two = fixture();
  for (const [test, principal, target] of [
    [one, "a|b", "c"],
    [two, "a", "b|c"],
  ] as const) {
    test.snapshot.context.principal = principal;
    test.snapshot.context.target = target;
    for (const o of test.snapshot.observations) o.context = { ...test.snapshot.context };
  }
  expect(candidate(one).questionId).not.toBe(candidate(two).questionId);
});
