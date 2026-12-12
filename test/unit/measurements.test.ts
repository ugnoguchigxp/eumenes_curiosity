import { expect } from "bun:test";
import { arrival, fixture, observation, point, ref } from "../fixtures/trace.js";
import { check, run } from "../support/evidence.js";

check("U04 infer only the missing parent split, including from a comparable structure", () => {
  for (const borrow of [false, true]) {
    const input = fixture("A"),
      s = input.snapshot;
    s.methods = [];
    if (borrow) {
      s.reference = { comparison: s.comparison, definitions: structuredClone(s.definitions) };
      delete s.definitions[0]!.split;
    }
    const e = run(input);
    expect(e).toMatchObject({
      status: "deferred",
      reason: "no_method",
      question: { check: { point: point("arrival", 0) }, reasons: ["missing_observation"] },
    });
    expect(e.state.values.map((v) => v.value)).toEqual([1000]);
    if (borrow) {
      s.reference!.definitions[0]!.version = "old";
      expect(run(input)).toMatchObject({ status: "deferred", reason: "add_instrumentation" });
      s.reference!.definitions[0]!.version = "1";
      s.reference!.comparison = { ...s.comparison, condition: "other" };
      expect(run(input)).toMatchObject({ status: "deferred", reason: "add_instrumentation" });
    }
  }
});
check("U05 existing observations, fully resolved, no instrumentation", () => {
  const i = fixture(),
    s = i.snapshot;
  s.methods = [];
  s.observations.push(arrival(i, 1100));
  expect(run(i)).toMatchObject({
    status: "deferred",
    question: { check: { point: point("receive") } },
  });
  s.observations.push(
    observation(s.context, "receive", 1200, "log"),
    observation(s.context, "send", 950, "log"),
  );
  expect(run(i)).toMatchObject({ status: "none", reason: "resolved" });
  s.observations.splice(5);
  s.definitions[0]!.instrumented = false;
  expect(run(i)).toMatchObject({ status: "deferred", reason: "add_instrumentation" });
  s.roots = [];
  expect(run(i)).toMatchObject({ status: "none", reason: "no_target" });
});
check("U06 incomplete coverage is unknown, contradictions and expiry are distinct", () => {
  for (const coverage of [
    "partial",
    "unavailable",
    "denied",
    "protected",
    "disabled",
  ] as const) {
    const i = fixture();
    i.snapshot.coverage = coverage;
    const e = run(i);
    expect(e).toMatchObject({ status: "deferred", reason: "insufficient_scope" });
    expect(e.state.values).toHaveLength(0);
    expect(e).not.toHaveProperty("question");
  }
  const i = fixture(),
    s = i.snapshot;
  s.sources.push(ref("extra"));
  s.observations.push(observation(s.context, "ready", 800, "extra"));
  expect(run(i)).toMatchObject({ reason: "contradiction" });
  s.observations.pop();
  s.observations[3]!.expiresAt = s.asOf;
  expect(run(i)).toMatchObject({ reason: "expired" });
  expect(() => run({ ...i, snapshot: { ...s, contractVersion: 2 as 1 } })).toThrow();
  expect(() => run({ ...i, limits: { ...i.limits, maxNodes: -1 } })).toThrow();
});
