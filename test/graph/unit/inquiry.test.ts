import { expect } from "bun:test";
import { check } from "../../support/evidence.js";
import {
  world,
  graph,
  ref,
  scope,
  method,
  claim,
  bool,
  policy,
  pick,
  room,
} from "../../fixtures/graph.js";
import {
  inspectGraph,
  propositionId,
  reviewEvidence,
  selectInquiry,
  type Graph,
  type Inquiry,
  type Policy,
  type Target,
} from "eumenes-curiosity/graph";
import { forecast, slowest, traceWorld } from "../../fixtures/forecasts.js";
const found = (c: Inquiry, target: Target = room) => ({
  status: "found" as const,
  scope,
  method: c.method,
  operationKey: c.operationKey,
  claim: claim(target, bool(true)),
});
const review = (g: Graph, c: Inquiry, p: Policy) =>
  reviewEvidence({ graph: g, candidate: c, policy: p, result: found(c) });
check("GI01 reviewEvidence accepts a result while the inquiry is listed as pending", () => {
  const g = graph(world()),
    c = pick(g);
  expect(selectInquiry(g, { ...policy, pending: [c.operationKey] }).candidate).toBeUndefined();
  for (const pending of [
    [c.operationKey],
    [c.sourceKey],
    [c.operationKey, c.sourceKey, "other"],
  ])
    expect(review(g, c, { ...policy, pending }).status).toBe("proposed");
});
check("GI02 reviewEvidence accepts a viable candidate that is no longer the top choice", () => {
  const w = world();
  const g1 = graph(w),
    c = pick(g1);
  const network: Target = { ...room, subject: "network" };
  w.methods.push(method(network, "net"));
  w.edges.push(
    ...["a", "b", "c"].map((from) => ({
      ...ref(from + "-net"),
      source: ref("plan"),
      from,
      to: "network",
      relation: "depends_on" as const,
      period: "T",
    })),
  );
  const g2 = graph(w, g1);
  const top = pick(g2);
  expect(top.questionId).not.toBe(c.questionId);
  const same = g2.nodes.find((n) => n.id === c.questionId)!;
  expect(same.status).not.toBe("settled");
  const again = selectInquiry(g2, policy);
  expect(again.candidate!.questionId).toBe(top.questionId);
  const mine = g2.unresolved.includes(c.questionId);
  expect(mine).toBeTrue();
  expect(review(g2, c, policy).status).toBe("proposed");
  expect(review(g2, c, { ...policy, pending: [c.operationKey] }).status).toBe("proposed");
});
check("GI03 reviewEvidence still rejects stale candidates", () => {
  const w = world();
  const g = graph(w),
    c = pick(g);
  const stale = (r: ReturnType<typeof review>) =>
    expect(r).toMatchObject({ status: "rejected", reason: "stale" });
  stale(review(graph({ ...w, revision: "2" }), c, policy));
  stale(review(g, c, { ...policy, enabled: false }));
  stale(review(g, c, { ...policy, allowed: false }));
  stale(review(g, c, { ...policy, maxCost: 0 }));
  stale(
    reviewEvidence({
      graph: graph(w, g, {
        attempts: [
          {
            sourceKey: c.sourceKey,
            operationKey: c.operationKey,
            reason: "absent",
            basis: c.basis,
          },
        ],
      }),
      candidate: c,
      policy,
      result: found(c),
    }),
  );
  stale(review(graph({ ...w, methods: [] }), c, policy));
});
check("GI04 selectInquiry stays fast and deterministic on thousands of edges", () => {
  const w = world();
  const count = 1000;
  const targets: Target[] = Array.from({ length: count }, (_, i) => ({
    ...room,
    subject: `t${i}`,
  }));
  w.methods = targets.map((t, i) => method(t, `m${i}`));
  w.edges = [];
  for (let i = 0; i < count * 4; i++)
    w.edges.push({
      ...ref(`e${i}`),
      source: ref("plan"),
      from: `u${i % 997}-${i}`,
      to: `t${i % count}`,
      relation: "depends_on",
      period: "T",
    });
  const g = graph(w);
  expect(g.unresolved.length).toBeGreaterThanOrEqual(count);
  const started = performance.now();
  const first = selectInquiry(g, policy);
  const elapsed = performance.now() - started;
  expect(first.candidate).toBeDefined();
  expect(first.candidate!.affects).toHaveLength(4);
  expect(first.candidate!.affects).toEqual([...first.candidate!.affects].sort());
  expect(first.held.length).toBe(g.unresolved.length - 1);
  expect(JSON.stringify(selectInquiry(g, policy))).toBe(JSON.stringify(first));
  expect(elapsed).toBeLessThan(150);
});

check(
  "GI05 transient unavailable failures recover via retryAfter, backoff and recovered while absent stays suppressed",
  () => {
    const w = world();
    const g0 = graph(w);
    const c = pick(g0);
    const unavailable = reviewEvidence({
      graph: g0,
      candidate: c,
      policy,
      result: {
        status: "failed",
        scope,
        method: c.method,
        operationKey: c.operationKey,
        reason: "unavailable",
        retryAfter: 35,
      },
    });
    if (unavailable.status !== "rejected") throw Error("expected rejected");
    expect(unavailable.attempt).toMatchObject({
      reason: "unavailable",
      sourceId: "desk",
      recordedAt: 20,
      retryAfter: 35,
    });
    const suppressed = graph(w, g0, { attempts: [unavailable.attempt] });
    expect(selectInquiry(suppressed, policy).candidate).toBeUndefined();
    expect(selectInquiry(suppressed, policy).held).toContainEqual({
      id: c.questionId,
      reason: "unavailable",
    });
    // Before retryAfter: still suppressed; at retryAfter: recovered automatically.
    expect(
      selectInquiry(graph({ ...w, asOf: 34 }, suppressed), policy).candidate,
    ).toBeUndefined();
    expect(
      selectInquiry(graph({ ...w, asOf: 35 }, suppressed), policy).candidate?.questionId,
    ).toBe(c.questionId);
    // Explicit recovered notification also clears without advancing asOf.
    expect(
      selectInquiry(graph(w, suppressed, { changes: { recovered: ["desk"] } }), policy)
        .candidate?.questionId,
    ).toBe(c.questionId);
    // Backoff applies when retryAfter is omitted.
    const noRetryAt = reviewEvidence({
      graph: g0,
      candidate: c,
      policy,
      result: {
        status: "failed",
        scope,
        method: c.method,
        operationKey: c.operationKey,
        reason: "unavailable",
      },
    });
    if (noRetryAt.status !== "rejected") throw Error("expected rejected");
    const withBackoff = graph(w, g0, { attempts: [noRetryAt.attempt] });
    expect(
      selectInquiry(graph({ ...w, asOf: 29 }, withBackoff), {
        ...policy,
        unavailableBackoff: 10,
      }).candidate,
    ).toBeUndefined();
    expect(
      selectInquiry(graph({ ...w, asOf: 30 }, withBackoff), {
        ...policy,
        unavailableBackoff: 10,
      }).candidate?.questionId,
    ).toBe(c.questionId);
    // Stale rejections are non-sticky and absent stays suppressed across time/recovery.
    const stale = reviewEvidence({
      graph: { ...g0, revision: "other" },
      candidate: c,
      policy,
      result: found(c),
    });
    if (stale.status !== "rejected") throw Error("expected rejected");
    expect(graph(w, g0, { attempts: [stale.attempt] }).attempts).toEqual([]);
    const absent = reviewEvidence({
      graph: g0,
      candidate: c,
      policy,
      result: {
        status: "failed",
        scope,
        method: c.method,
        operationKey: c.operationKey,
        reason: "absent",
      },
    });
    if (absent.status !== "rejected") throw Error("expected rejected");
    const gAbsent = graph({ ...w, asOf: 100 }, g0, {
      attempts: [absent.attempt],
      changes: { recovered: ["desk"] },
    });
    expect(
      selectInquiry(gAbsent, { ...policy, unavailableBackoff: 1 }).candidate,
    ).toBeUndefined();
    // Toggling permitted false -> true restores eligibility without permanent attempt block.
    const denied = graph({ ...w, methods: [{ ...w.methods[0]!, permitted: false }] });
    expect(selectInquiry(denied, policy).candidate).toBeUndefined();
    expect(selectInquiry(graph(w, denied), policy).candidate?.questionId).toBe(c.questionId);
  },
);

check(
  "GI06 value strategy optimizes expected information gain per cost across unequal costs",
  () => {
    const w = traceWorld();
    const obsA: Target = { ...slowest, kind: "boolean", predicate: "obsA" };
    const obsB: Target = { ...slowest, kind: "boolean", predicate: "obsB" };
    const obsC: Target = { ...slowest, kind: "boolean", predicate: "obsC" };
    // 4 hypotheses: obsA splits 2/2 (IG = 1.0 bit, cost 1 -> 1.0),
    // obsB splits 3/1 (IG ~ 0.811 bits, cost 1 -> 0.811),
    // obsC splits 2/2 (IG = 1.0 bit, cost 4 -> 0.25).
    w.proposals = [
      forecast(obsA, [bool(true), bool(true), bool(false), bool(false)]),
      forecast(obsB, [bool(true), bool(true), bool(true), bool(false)]),
      forecast(obsC, [bool(true), bool(false), bool(true), bool(false)]),
    ];
    w.methods = [
      { ...method(obsA, "mA"), cost: 1 },
      { ...method(obsB, "mB"), cost: 1 },
      { ...method(obsC, "mC"), cost: 4 },
    ];
    const g = graph(w);
    const val = selectInquiry(g, { ...policy, maxCost: 10, strategy: "value" });
    expect(val.candidate?.target).toEqual(obsA);
    expect(val.ranking).toMatchObject({
      strategy: "value",
      reason: "maximize_information_gain_per_cost",
      informationGain: 1,
      groups: [2, 2],
    });
    // Existing balance strategy preserves unequal_cost fallback.
    expect(
      selectInquiry(g, { ...policy, maxCost: 10, strategy: "balance" }).ranking?.reason,
    ).toBe("unequal_cost");
    // Make obsA expensive (cost 10 -> efficiency 0.1) so obsB (cost 1 -> 0.811) wins on IG/cost.
    w.methods[0]!.cost = 10;
    const gUnequal = graph(w);
    const bestValue = selectInquiry(gUnequal, { ...policy, maxCost: 10, strategy: "value" });
    expect(bestValue.candidate?.target).toEqual(obsB);
    expect(bestValue.ranking?.informationGain).toBeCloseTo(0.811278, 5);
    // A zero-cost informative check wins immediately on value strategy.
    w.methods[2]!.cost = 0;
    const freeBest = selectInquiry(graph(w), { ...policy, maxCost: 10, strategy: "value" });
    expect(freeBest.candidate?.target).toEqual(obsC);
  },
);

check("GI07 remainingBudget, deadlineAt and practical/epistemic focus govern selection", () => {
  const w = traceWorld();
  // Add a practical (impact > 0) room inquiry and keep an epistemic (impact = 0) trace inquiry.
  w.edges = [
    {
      ...ref("need-room"),
      source: ref("plan"),
      from: "meeting",
      to: "room",
      relation: "depends_on",
      period: "T",
      impact: 5,
    },
  ];
  w.methods.push({ ...method(room, "check-room"), cost: 3 });
  const g = graph(w);
  const roomId = propositionId(scope, room);
  const slowestId = propositionId(scope, slowest);
  // Default selects practical room (cost 3). remainingBudget: 2 filters out room (budget) -> picks epistemic slowest (cost 1).
  expect(selectInquiry(g, policy).candidate?.questionId).toBe(roomId);
  const budgeted = selectInquiry(g, { ...policy, remainingBudget: 2 });
  expect(budgeted.candidate?.questionId).toBe(slowestId);
  expect(budgeted.held).toContainEqual({ id: roomId, reason: "budget" });
  // focus: "epistemic" isolates epistemic inquiries even when practical has higher impact.
  const epistemic = selectInquiry(g, { ...policy, focus: "epistemic" });
  expect(epistemic.candidate?.questionId).toBe(slowestId);
  expect(epistemic.held).toContainEqual({ id: roomId, reason: "focus" });
  // focus: "practical" blocks epistemic inquiries when practical is missing/filtered.
  const practical = selectInquiry(g, { ...policy, remainingBudget: 2, focus: "practical" });
  expect(practical.candidate).toBeUndefined();
  expect(practical.held).toContainEqual({ id: slowestId, reason: "focus" });
  // deadlineAt stops all selection once asOf >= deadlineAt.
  const expiredDeadline = selectInquiry(g, { ...policy, deadlineAt: g.asOf });
  expect(expiredDeadline.candidate).toBeUndefined();
  expect(expiredDeadline.held).toContainEqual({ id: roomId, reason: "deadline" });
  // Invalid policy fields fail with explicit field paths.
  expect(() => selectInquiry(g, { ...policy, focus: "invalid" as Policy["focus"] })).toThrow(
    "policy.focus",
  );
  expect(() => selectInquiry(g, { ...policy, remainingBudget: -1 })).toThrow("policy.limit");
});

check(
  "GI08 target normalization, backoff bounds, self-pending budgets, hold priority, inspectGraph safety, and ranking",
  () => {
    // 1. reviewEvidence accepts many: false vs undefined and blocks retryAfter <= asOf backoff bypass.
    const w = world();
    const g0 = graph(w);
    const c = pick(g0);
    const normReview = reviewEvidence({
      graph: g0,
      candidate: c,
      policy,
      result: {
        status: "found",
        scope,
        method: c.method,
        operationKey: c.operationKey,
        claim: claim({ ...c.target, many: false }, bool(true)),
      },
    });
    expect(normReview.status).toBe("proposed");

    const pastRetry = reviewEvidence({
      graph: g0,
      candidate: c,
      policy: { ...policy, unavailableBackoff: 60 },
      result: {
        status: "failed",
        scope,
        method: c.method,
        operationKey: c.operationKey,
        reason: "unavailable",
        retryAfter: 0,
      },
    });
    if (pastRetry.status !== "rejected") throw Error("expected rejected");
    expect(pastRetry.attempt.retryAfter).toBeUndefined();
    const gBackoff = graph(w, g0, { attempts: [pastRetry.attempt] });
    expect(
      selectInquiry(gBackoff, { ...policy, unavailableBackoff: 60 }).candidate,
    ).toBeUndefined();

    // 2. Self-pending candidate is not rejected as stale when host reserved its budget/check slot.
    const reservedPolicy: Policy = {
      ...policy,
      pending: [c.operationKey],
      remainingChecks: 0,
      remainingBudget: 0,
    };
    expect(review(g0, c, reservedPolicy).status).toBe("proposed");

    // 3. Held reason prioritizes pending over later over-budget methods.
    const wHeld = world();
    wHeld.methods = [method(room, "m1", "desk"), { ...method(room, "m2", "notes"), cost: 100 }];
    const gHeld = graph(wHeld);
    const first = pick(gHeld);
    expect(
      selectInquiry(gHeld, { ...policy, pending: [first.operationKey] }).held,
    ).toContainEqual({ id: first.questionId, reason: "pending" });

    // 4. inspectGraph rejects bogus direction with field path and survives dangling links.
    expect(() => inspectGraph(g0, { entity: "room", direction: "bogus" as "in" })).toThrow(
      "Invalid curiosity input: query.direction",
    );
    expect(() => inspectGraph(g0, { entity: "room", maxNodes: -1 })).toThrow(
      "Invalid curiosity input: query.maxNodes",
    );
    const dangling: Graph = {
      ...g0,
      links: [
        { from: g0.nodes[0]!.id, to: "missing-node", kind: "requires", state: "unknown" },
      ],
    };
    expect(inspectGraph(dangling, { id: g0.nodes[0]!.id }).nodes).toHaveLength(1);

    // 5. deadline strategy searches when remainingBudget is specified even if remainingChecks is omitted.
    const wDead = traceWorld();
    const cols = [
      [true, false, false, false],
      [true, true, false, false],
    ];
    wDead.proposals = cols.map((col, i) =>
      forecast({ ...room, predicate: i ? "b" : "a" }, col.map(bool)),
    );
    wDead.methods = wDead.proposals.map((p) => method(p.target, p.target.predicate));
    const selDead = selectInquiry(graph(wDead), {
      ...policy,
      strategy: "deadline",
      remainingBudget: 2,
    });
    expect(selDead.ranking?.strategy).toBe("deadline");
    expect(selDead.candidate?.target.predicate).toBe("b");

    // 6. Self-pending budget boost does not leak into parent bypass readiness check.
    const parentT: Target = { subject: "s", predicate: "parent", kind: "boolean" };
    const childT: Target = { subject: "s", predicate: "child", kind: "boolean" };
    const wBypass = world();
    wBypass.claims = [];
    wBypass.edges = [
      {
        id: "e1",
        version: "1",
        from: "s",
        to: "g",
        relation: "needs",
        source: ref("plan"),
        impact: 10,
        requires: [{ target: parentT }],
      },
    ];
    wBypass.methods = [
      { ...method(parentT, "m_parent", "desk"), cost: 1, inputs: [childT] },
      { ...method(childT, "m_child", "desk"), cost: 5 },
      { ...method(parentT, "m_parent_direct", "notes"), cost: 10 },
    ];
    const gBypass = graph(wBypass);
    const bypassPolicy: Policy = { ...policy, maxCost: 10, remainingBudget: 6 };
    const selChild = selectInquiry(gBypass, bypassPolicy).candidate!;
    expect(selChild.method.id).toBe("m_child");
    const revChild = reviewEvidence({
      candidate: selChild,
      graph: gBypass,
      policy: {
        ...bypassPolicy,
        ledger: { pending: [selChild.operationKey], completed: [], blocked: [] },
      },
      result: found(selChild, childT),
    });
    expect(revChild.status).toBe("proposed");

    // 7. reviewEvidence rejects claim.roots in ledger.blocked; selectInquiry guards missing input links and blocked reuse verification.
    const revBlockedRoot = reviewEvidence({
      graph: g0,
      candidate: c,
      policy: { ...policy, ledger: { pending: [], completed: [], blocked: ["notes"] } },
      result: {
        ...found(c),
        claim: { ...claim(c.target, bool(true)), roots: [ref("notes")] },
      },
    });
    expect(revBlockedRoot).toMatchObject({ status: "rejected", reason: "mismatch" });

    const gMissingInput: Graph = {
      ...gBypass,
      links: gBypass.links.filter((l) => l.kind !== "input"),
    };
    const selNoInput = selectInquiry(gMissingInput, bypassPolicy);
    expect(selNoInput.candidate?.method.id).not.toBe("m_parent");

    const wReuse = world();
    wReuse.methods = [
      {
        ...method(room, "m_reuse", "desk"),
        kind: "reuse",
        asset: {
          limitation: "incomplete_history",
          verifiedVersion: "1",
          verification: ref("notes"),
          originalUse: "check",
          rejectedBecause: "incomplete",
        },
      },
    ];
    const gReuse = graph(wReuse);
    expect(
      selectInquiry(gReuse, {
        ...policy,
        ledger: { pending: [], completed: [], blocked: ["notes"] },
      }).candidate,
    ).toBeUndefined();
  },
);
