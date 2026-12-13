import { expect } from "bun:test";
import type { EvaluationInput, Observation, Resolution, ResolveInput } from "eumenes-curiosity";
import { arrival, fixture, observation, point, ref } from "../fixtures/trace.js";
import { answer, candidate, check, run } from "../support/evidence.js";

function request(i: EvaluationInput, n: number) {
  const c = candidate(i);
  return {
    candidate: c,
    current: i,
    limits: i.limits,
    result: {
      status: "found" as const,
      method: ref(c.method.id, c.method.version),
      operationKey: c.operationKey,
      observation: arrival(i, n),
    },
  };
}
function proposed(e: Resolution) {
  if (e.status !== "proposed") throw new Error("unexpected " + e.reason);
  return e.next;
}
check("U13 independent replies, preexisting values, immutability", () => {
  for (const [n, a, b, event] of [
    [1100, 200, 800, "receive"],
    [1750, 850, 150, "send"],
  ] as const) {
    const i = fixture(),
      q = request(i, n),
      before = structuredClone(q);
    const result = proposed(answer(q));
    expect(result.state.values.map((v) => v.value)).toEqual([1000, a, b]);
    expect(result.state.open?.check.point.event).toBe(event);
    expect(result.state.open?.reasons).toEqual(["missing_observation"]);
    expect(result.state.open?.hypotheses).toEqual([]);
    expect(result.state.values[2]!.fraction).toBe(b / 1000);
    expect(result.state.values[1]!.evidence).toContainEqual(ref("log"));
    expect(result.state.values[1]!.definition).toEqual(ref("main"));
    expect(q).toEqual(before);
    expect(proposed(answer(q))).toEqual(result);
    i.snapshot.observations.push(arrival(i, n));
    expect(run(i).state).toEqual(result.state);
    // Equal clock values do not make distinct measurement points interchangeable.
    const child = i.snapshot.definitions[event === "receive" ? 2 : 1]!;
    child.start = { event: "simultaneous" };
    i.snapshot.observations.push({
      ...arrival(i, event === "receive" ? n : 900),
      point: child.start,
    });
    expect(run(i)).toMatchObject({ status: "deferred", reason: "mismatch" });
  }
});
check("U14 closed range, non-finite and equal boundaries", () => {
  for (const n of [900, 1900, 1400]) {
    const next = proposed(answer(request(fixture(), n)));
    expect(next.state.values[1]!.value).toBe(n - 900);
    if (n === 1400) expect(next).toMatchObject({ status: "deferred", reason: "equal" });
  }
  for (const n of [899, 1901, NaN, Infinity, -Infinity, "1100" as unknown as number])
    expect(answer(request(fixture(), n)).status).toBe("rejected");
  const i = fixture();
  i.snapshot.observations[4]!.value = 900;
  const next = proposed(answer(request(i, 900)));
  expect(next.state.values[1]!.fraction).toBeUndefined();
});
check("U15 each identity, version, clock and first ordinal are binding", () => {
  for (const k of [
    "principal",
    "scope",
    "target",
    "trace",
    "clock",
    "condition",
    "unit",
  ] as const) {
    const q = request(fixture(), 1100);
    q.result.observation.context[k] = "elsewhere";
    expect(answer(q).status).toBe("rejected");
  }
  for (const change of [
    (o: Observation) => (o.point.event = "other"),
    (o: Observation) => (o.point.ordinal = 1),
    (o: Observation) => delete o.point.ordinal,
    (o: Observation) => (o.source.version = "2"),
    (o: Observation) => (o.source = ref("ready")),
    (o: Observation) => (o.proof = ""),
    (o: Observation) => (o.observedAt = 100),
    (o: Observation) => (o.expiresAt = 10),
  ]) {
    const q = request(fixture(), 1100);
    change(q.result.observation);
    expect(answer(q).status).toBe("rejected");
  }
  for (const change of [
    (q: ResolveInput) => (q.result.operationKey = "wrong"),
    (q: ResolveInput) => (q.result.method.version = "other"),
    (q: ResolveInput) => (q.current.snapshot.methods[1]!.expiresAt = 49),
    (q: ResolveInput) => (q.current.snapshot.methods[1]!.version = "2"),
    (q: ResolveInput) => (q.candidate.check.max += 5),
    (q: ResolveInput) => (q.current.snapshot.coverage = "denied"),
  ]) {
    const q = request(fixture(), 1100);
    change(q);
    expect(answer(q).status).toBe("rejected");
  }
});
check("U16 failed operations stay suppressed, estimates cannot meet measured checks", () => {
  for (const reason of ["unmeasured", "unavailable", "contradiction", "expired"] as const) {
    const i = fixture(),
      q = request(i, 1100);
    const rejected = answer({ ...q, result: { ...q.result, status: "failed", reason } });
    expect(rejected).toMatchObject({ status: "rejected", reason });
    if (rejected.status === "rejected") {
      const previous = run(i).state;
      previous.attempts.push(rejected.attempt);
      expect(run({ ...i, previous })).toMatchObject({ status: "deferred", reason });
      // An independent permitted source may become available later.
      i.snapshot.sources.push(ref("backup"));
      i.snapshot.methods.push({
        ...i.snapshot.methods[1]!,
        id: "second-method",
        sourceId: "backup",
      });
      const retry = candidate({ ...i, previous });
      expect(retry.method.source.id).toBe("backup");
      expect(retry.operationKey).not.toBe(rejected.attempt.operationKey);
    }
  }
  for (const origin of ["estimate", "hypothesis", "derived"] as const) {
    const i = fixture(),
      q = request(i, 1100);
    q.result.observation.origin = origin;
    expect(answer(q).status).toBe("rejected");
    i.snapshot.observations.push(q.result.observation);
    const e = run(i);
    expect(e.status).toBe("deferred");
    if (origin !== "hypothesis")
      expect(e.state.values.slice(1).map((v) => v.estimated)).toEqual([true, true]);
  }
});
check(
  "U17 correction invalidates only dependents; revocation and forgetting survive replay",
  () => {
    const i = fixture(),
      previous = proposed(answer(request(i, 1100))).state;
    const [whole, left] = previous.values;
    previous.reports = [
      { id: "report", dependsOn: [left!.id], evidence: [] },
      { id: "unrelated", dependsOn: [whole!.id], evidence: [ref("asr")] },
      { id: "indirect", dependsOn: ["report"], evidence: [] },
    ];
    const o = arrival(i, 1750);
    o.source.version = "2";
    i.snapshot.sources.find((r) => r.id === "log")!.version = "2";
    i.snapshot.observations.push(o);
    const e = run({ ...i, previous, changes: { changed: ["log"] } });
    expect(e.state.values.map((v) => v.value)).toEqual([1000, 850, 150]);
    expect(e.recomputed).toEqual(previous.values.slice(1).map((v) => v.id));
    expect(e.invalidated.values).toEqual(e.recomputed);
    expect(e.invalidated.questions).toEqual([previous.open!.questionId]);
    expect(e.invalidated.reports.sort()).toEqual(["indirect", "report"]);
    expect(e.state.reports.map((r) => r.id)).toEqual(["unrelated"]);
    expect(e.state.open?.check.point.event).toBe("send");
    const foreign = arrival(i, 1300);
    foreign.context.scope = "other";
    i.snapshot.observations.push(foreign);
    for (const changes of [{ forgotten: ["log"] }, { revoked: ["log"] }]) {
      const lost = run({ ...i, previous: e.state, changes });
      expect(lost.state.values).toEqual([whole!]);
      expect(lost.state.open).toBeUndefined();
      expect(run({ ...i, previous: lost.state }).state).toEqual(lost.state);
    }
    const m = fixture(),
      prior = run(m);
    m.snapshot.methods[1]!.expiresAt = 10;
    expect(run({ ...m, previous: prior.state })).toMatchObject({
      status: "deferred",
      reason: "expired",
      question: { questionId: prior.state.open!.questionId },
    });
  },
);
check("U18 equivalent revisions, cycles and budgets", () => {
  const i = fixture(),
    q = request(i, 1100),
    prior = run(i);
  expect(run({ ...i, previous: prior.state }).recomputed).toEqual([]);
  i.snapshot.observations[3]!.source.version = "2";
  i.snapshot.sources.find((r) => r.id === "ready")!.version = "2";
  expect(candidate(i).operationKey).toBe(q.candidate.operationKey);
  expect(answer(q).status).toBe("rejected");
  i.snapshot.observations.push(arrival(i, 1100));
  for (const n of [0, 1, 2, 3]) {
    const r = run({ ...i, limits: { ...i.limits, maxNodes: n } });
    expect(r.inspected).toBeLessThanOrEqual(n);
    expect(r.status).toBe(n < 2 ? "deferred" : "candidate");
  }
  i.snapshot.definitions[0]!.after = "main";
  const e = run(i);
  expect(e).toMatchObject({ status: "deferred", reason: "cycle" });
  expect(e.state.values).toEqual([]);
});
check("U19 bounded evaluation keeps only current, unaffected cache entries and reports", () => {
  const shared = fixture();
  shared.snapshot.roots.push("second");
  shared.snapshot.observations.push(arrival(shared, 1100));
  shared.limits.maxNodes = 2;
  const merged = run(shared);
  expect(merged).toMatchObject({ inspected: 2, status: "candidate" });
  expect(merged.state.open?.intervalIds).toEqual(["second"]);
  expect(merged.state.values.map((v) => v.value)).toEqual([1000, 200, 800, 800]);
  const i = fixture(),
    s = i.snapshot;
  s.roots.push("z");
  s.definitions.push({
    ...s.definitions[0]!,
    id: "z",
    start: { event: "stop" },
    end: { event: "asr" },
    split: { event: "other" },
  });
  const previous = run(i).state;
  previous.reports.push({ id: "intact", dependsOn: [previous.values[1]!.id], evidence: [] });
  i.limits.maxNodes = 1;
  const limited = run({ ...i, previous });
  expect(limited).toMatchObject({
    status: "deferred",
    reason: "limit",
    inspected: 1,
    recomputed: [],
  });
  expect(limited.state.values).toEqual(previous.values);
  expect(limited.state.reports).toEqual(previous.reports);
  s.observations[1]!.expiresAt = s.asOf;
  const expired = run({ ...i, previous });
  expect(expired.state.values).toEqual([previous.values[0]!]);
  expect(expired.invalidated.reports).toEqual(["intact"]);

  const j = fixture();
  j.snapshot.observations.push(arrival(j, 1100), {
    ...arrival(j, 1350),
    point: { event: "receive" },
  });
  const saved = run(j).state;
  expect(saved.values).toHaveLength(5);
  j.limits.maxNodes = 0;
  const held = run({ ...j, previous: saved });
  expect(held).toMatchObject({
    status: "deferred",
    reason: "limit",
    inspected: 0,
    recomputed: [],
  });
  expect(held.state.values).toEqual(saved.values);
  const lost = run({ ...j, previous: saved, changes: { forgotten: ["log"] } });
  expect(lost.state.values).toEqual([saved.values[0]!]);
  expect(lost.invalidated.values).toEqual(saved.values.slice(1).map((v) => v.id));
  j.snapshot.observations[5]!.value = 1750;
  expect(run({ ...j, previous: saved }).state.values).toEqual([saved.values[0]!]);
});
check(
  "U20 retry suppression survives method aliases and equivalent definition revisions",
  () => {
    const i = fixture(),
      q = request(i, 1100),
      previous = run(i).state;
    const rejected = answer({
      ...q,
      result: { ...q.result, status: "failed", reason: "unavailable" },
    });
    if (rejected.status !== "rejected") throw new Error("expected rejection");
    previous.attempts.push(rejected.attempt);
    const alias = { ...i.snapshot.methods[1]!, id: "a0" };
    i.snapshot.methods.push(alias);
    expect(run({ ...i, previous })).toMatchObject({
      status: "deferred",
      reason: "unavailable",
    });
    i.snapshot.methods.pop();
    i.snapshot.definitions[0]!.version = "2";
    const changed = run({ ...i, previous: { ...previous, attempts: [] } });
    expect(changed.state.open?.operationKey).toBe(q.candidate.operationKey);
    expect(changed.invalidated.questions).toEqual([q.candidate.questionId]);
    expect(answer(q)).toMatchObject({ status: "rejected", reason: "stale" });
    i.snapshot.methods = [alias];
    expect(run({ ...i, previous })).toMatchObject({
      status: "deferred",
      reason: "unavailable",
    });
    i.snapshot.observations[3]!.value = 901;
    expect(candidate({ ...i, previous }).operationKey).not.toBe(q.candidate.operationKey);
  },
);
check("U21 invalid persisted lengths, operands, parts and fractions are rejected", () => {
  const i = fixture();
  i.snapshot.observations.push(arrival(i, 1100));
  const saved = run(i).state;
  for (const patch of [
    { value: 999 },
    { inputs: [900, 1100] },
    { fraction: 0.9 },
    { part: "after", value: 800, fraction: 0.8 },
    { intervalId: "unrelated" },
  ]) {
    const previous = structuredClone(saved);
    Object.assign(previous.values[1]!, patch);
    expect(() => run({ ...i, previous })).toThrow(TypeError);
  }
});

check(
  "U22 depth limits are per-root and malformed evaluation/resolve inputs fail cleanly",
  () => {
    const i = fixture("A");
    const s = i.snapshot;
    s.observations.push(
      arrival(i, 1100),
      observation(s.context, "x1", 100, "log"),
      observation(s.context, "x2", 500, "log"),
    );
    s.definitions.push({
      id: "z_rootB",
      version: "1",
      purpose: s.comparison.purpose,
      start: point("x1"),
      end: point("x2"),
      split: point("xmid"),
      instrumented: true,
      impact: 5,
      updates: ["uB"],
    });
    s.roots = [s.roots[0]!, "z_rootB"];
    const bounded = run({ ...i, limits: { maxNodes: 100, maxCost: 10, maxDepth: 0 } });
    expect(bounded.status).toBe("deferred");
    if (bounded.status === "deferred") expect(bounded.reason).toBe("limit");
    expect(
      bounded.state.values.some((v) => v.intervalId === "z_rootB" && v.part === "total"),
    ).toBe(true);

    expect(() => run({ ...i, snapshot: null as unknown as typeof s })).toThrow(
      "Invalid curiosity input: snapshot",
    );
    const q = request(fixture(), 1100);
    expect(
      answer({
        ...q,
        result: { ...q.result, method: null as unknown as typeof q.result.method },
      }),
    ).toMatchObject({ status: "rejected", reason: "mismatch" });
  },
);
