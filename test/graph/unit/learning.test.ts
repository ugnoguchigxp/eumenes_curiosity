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
  room,
  approval,
  manager,
  entity,
} from "../../fixtures/graph.js";
import {
  propositionId,
  reviewEvidence,
  selectInquiry,
  type Target,
  type Graph,
  type World,
} from "eumenes-curiosity/graph";

function node(g: Graph, t: Target) {
  return g.nodes.find((n) => n.id === propositionId(scope, t))!;
}
check("GL01 partial evidence without a dependency is still worth checking", () => {
  const people = { ...manager, many: true };
  for (const c of [
    { ...claim(room, bool(true), "notes"), origin: "estimate" as const },
    { ...claim(room, bool(true), "notes"), origin: "hypothesis" as const },
    claim(people, entity("one"), "notes"),
  ]) {
    const w = { ...world(), edges: [], claims: [c], methods: [method(c.target)] };
    const g = graph(w);
    expect(selectInquiry(g, policy).candidate?.target).toEqual(c.target);
    expect(
      selectInquiry(graph({ ...w, methods: [] }), policy).held.some(
        (h) => h.reason === "alternative_ready",
      ),
    ).toBeFalse();
  }
  const w = world();
  w.methods.push(
    { ...method(room, "alternative"), inputs: [approval] },
    method(approval, "read"),
  );
  expect(selectInquiry(graph(w), policy).held).toContainEqual({
    id: propositionId(scope, approval),
    reason: "alternative_ready",
  });
  w.claims.push({ ...claim(approval, bool(true), "notes"), origin: "estimate" });
  expect(
    selectInquiry(graph(w), policy).held.some((h) => h.reason === "alternative_ready"),
  ).toBeFalse();
});

function conditional(id: string) {
  const w = world();
  const registered: Target = {
    subject: "a",
    predicate: "registered",
    object: "b",
    kind: "boolean",
  };
  const first = {
    ...ref(id),
    source: ref("notes"),
    from: "a",
    to: "b",
    relation: "registered",
  };
  const parent = {
    ...ref("parent"),
    source: ref("plan"),
    from: "b",
    to: "c",
    relation: "scheduled",
    condition: { target: registered, equals: bool(true) },
    requires: [{ target: room }],
  };
  w.edges = [parent, first];
  return w;
}
check(
  "GL02 conditional relationships settle independently of IDs, array order and paging",
  () => {
    for (const id of ["zzz", "aaa"]) {
      const w = conditional(id);
      for (const edges of [w.edges, [...w.edges].reverse()]) {
        const g = graph({ ...w, edges });
        expect(selectInquiry(g, policy).candidate?.target).toEqual(room);
        let page: Graph | undefined;
        for (let i = 0; i < 6; i++) {
          page = graph({ ...w, edges }, page, { limits: { maxNodes: 1 } });
          if (page.coverage === "complete") break;
        }
        expect(page).toEqual(g);
        const scheduled = g.nodes.find((n) => n.target.predicate === "scheduled")!;
        const more = {
          ...w,
          edges: [
            ...edges,
            {
              ...ref("0"),
              from: "c",
              to: "d",
              relation: "third",
              source: ref("test"),
              condition: { target: scheduled.target, equals: bool(true) },
              requires: [{ target: approval }],
            },
          ],
        };
        expect(node(graph(more), approval)).toBeDefined();
        for (const patch of [
          { expiresAt: 10 },
          { status: "disputed" as const },
          { freshness: "stale" as const },
        ]) {
          const changed = {
            ...more,
            revision: "2",
            edges: more.edges.map((e) => (e.id === id ? { ...e, ...patch } : e)),
          };
          const after = graph(changed, g);
          expect(node(after, approval)).toBeUndefined();
          expect(node(after, room)).toBeUndefined();
        }
      }
    }
  },
);
check(
  "GL03 completed source keys skip aliases, keep independent reads and reject stale adoption",
  () => {
    const w = world();
    w.methods = [method(room, "a"), method(room, "alias"), method(room, "z", "test")];
    const first = selectInquiry(graph(w), policy).candidate!;
    w.claims = [claim(room, bool(false)), claim(room, bool(true), "notes")];
    const g = graph(w);
    const p = { ...policy, completed: [first.sourceKey] };
    const next = selectInquiry(g, p).candidate!;
    expect(next.method.sourceId).toBe("test");
    expect(
      reviewEvidence({
        graph: g,
        policy: p,
        candidate: selectInquiry(g, policy).candidate!,
        result: {
          status: "failed",
          reason: "absent",
          scope,
          method: first.method,
          operationKey: first.operationKey,
        },
      }),
    ).toMatchObject({ status: "rejected", reason: "stale" });
    const done = { ...policy, completed: [first.sourceKey, next.sourceKey] };
    expect(selectInquiry(g, done).held).toContainEqual({
      id: first.questionId,
      reason: "completed",
    });
    w.sources = w.sources.map((s) => (s.id === "desk" ? ref(s.id, "2") : s));
    w.claims[0] = claim(room, bool(false), "desk", "2");
    expect(selectInquiry(graph(w), done).candidate?.method.source.version).toBe("2");
  },
);

check("GL04 advancing time reuses only temporally equivalent authorized pages", () => {
  const w: World = world();
  let page: Graph | undefined;
  for (let i = 0; i < 8; i++) {
    page = graph({ ...w, asOf: w.asOf + i }, page, {
      limits: { maxNodes: 1 },
      resumeClock: true,
    });
    if (page.coverage === "complete") break;
  }
  expect(page!.coverage).toBe("complete");
  expect(page).toEqual(graph({ ...w, asOf: page!.asOf }));
  for (const patch of [
    { methods: [{ ...method(room), expiresAt: 21 }] },
    { claims: [claim(room, bool(false))].map((c) => ({ ...c, observedAt: 21 })) },
    { edges: w.edges.map((e) => ({ ...e, expiresAt: 21 })) },
  ]) {
    const input = { ...w, ...patch };
    const a = graph(input, undefined, { limits: { maxNodes: 1 } });
    const b = graph({ ...input, asOf: 21 }, a, { limits: { maxNodes: 1 }, resumeClock: true });
    expect(b.cursor?.offset).toBe(1);
  }
});

import { forecast, slowest, traceWorld, text } from "../../fixtures/forecasts.js";
import { inspectGraph } from "eumenes-curiosity/graph";

check(
  "GL05 settled observations and failed predictions coexist; correction removes the new inquiry",
  () => {
    const w = traceWorld();
    const initial = graph(w);
    expect(initial.assessments![0]!.status).toBe("untested");
    w.claims.push(claim(slowest, text("transport")));
    const g = graph({ ...w, revision: "2" }, initial);
    expect(node(g, slowest).status).toBe("settled");
    expect(g.assessments![0]).toMatchObject({
      status: "unexplained",
      remaining: [],
      observations: [{ refuted: ["h0", "h1"], verification: "needed" }],
    });
    const c = selectInquiry(g, policy).candidate!;
    expect(c.method.sourceId).toBe("test");
    expect(c.reasons).toContain("independent_check");
    expect(inspectGraph(g, { entity: "audio" }).assessments).toEqual(g.assessments);
    expect(inspectGraph(g, { entity: "none" }).assessments).toBeUndefined();
    expect(
      reviewEvidence({
        graph: g,
        policy,
        candidate: c,
        result: {
          operationKey: c.operationKey,
          method: c.method,
          scope,
          status: "found",
          claim: { ...claim(slowest, text("transport"), "test"), roots: [ref("desk")] },
        },
      }).status,
    ).toBe("rejected");
    const held = graph({ ...w, methods: w.methods.slice(0, 2) });
    expect(selectInquiry(held, policy).held).toContainEqual({
      id: c.questionId,
      reason: "no_method",
    });
    expect(
      selectInquiry(graph({ ...w, coverage: "partial" }), policy).candidate,
    ).toBeUndefined();
    w.sources = w.sources.map((s) => (s.id === "desk" ? ref("desk", "2") : s));
    w.claims[1] = claim(slowest, text("client"), "desk", "2");
    const corrected = graph({ ...w, revision: "3" }, g);
    expect(corrected.assessments![0]).toMatchObject({
      status: "consistent",
      remaining: ["h1"],
    });
    expect(corrected.assessmentHistory!.at(-1)!.assessment.status).toBe("unexplained");
    expect(selectInquiry(corrected, policy).candidate).toBeUndefined();
    const forgotten = graph(w, corrected, { changes: { forgotten: ["notes"] } });
    expect(forgotten.assessments).toBeUndefined();
    expect(forgotten.assessmentHistory).toBeUndefined();
    expect(node(forgotten, slowest).verification).toBeUndefined();
    expect(node(forgotten, slowest).history).toHaveLength(0);
  },
);

check(
  "GL06 missing forecasts, late predictions, incomparable units and uncertainty do not refute a case",
  () => {
    const w = traceWorld();
    w.claims.push(claim(slowest, text("transport")));
    const p = w.proposals![0]!;
    p.hypothesisIds = ["h0", "h1", "h2"];
    expect(graph(w).assessments![0]).toMatchObject({
      status: "inconclusive",
      remaining: ["h2"],
    });
    delete p.hypothesisIds;
    p.recordedAt = 11;
    expect(graph(w).assessments![0]!.observations[0]!.unknown).toEqual(["h0", "h1"]);
    const t: Target = { ...slowest, kind: "number", unit: "ms" };
    const ms = (value: number) => ({ kind: "number" as const, value, unit: "ms" });
    const numeric = forecast(t, [ms(10), ms(30)]);
    w.proposals = [numeric];
    w.claims[1] = { ...claim(t, ms(15)), errorBound: 5 };
    expect(graph(w).assessments![0]!.observations[0]!.unknown).toHaveLength(2);
    numeric.alternatives![0]!.interval = { min: 8, max: 12 };
    numeric.alternatives![1]!.interval = { min: 25, max: 35 };
    expect(graph(w).assessments![0]!.observations[0]).toMatchObject({
      unknown: ["h0"],
      refuted: ["h1"],
    });
    w.claims[1] = claim(t, ms(12));
    expect(graph(w).assessments![0]!.observations[0]!.matched).toEqual(["h0"]);
    w.claims[1] = claim(t, ms(17));
    expect(graph(w).assessments![0]!.status).toBe("unexplained");
    numeric.alternatives![0]!.prediction = { ...ms(10), unit: "sec" };
    expect(() => graph(w)).toThrow("proposal.alternatives");
  },
);
check("GL07 a common forecast can be falsified without scheduling a useless comparison", () => {
  const w = traceWorld();
  w.proposals = [forecast(slowest, [text("client"), text("client")])];
  expect(selectInquiry(graph(w), policy).candidate).toBeUndefined();
  w.claims.push(claim(slowest, text("transport")));
  expect(graph(w).assessments![0]!.status).toBe("unexplained");
  w.claims.push({ ...claim(slowest, text("transport"), "test"), roots: [ref("desk")] });
  expect(graph(w).assessments![0]!.observations[0]!.verification).toBe("needed");
  w.claims[2] = claim(slowest, text("transport"), "test");
  expect(graph(w).assessments![0]!.observations[0]!.verification).toBe("corroborated");
  expect(selectInquiry(graph(w), policy).candidate).toBeUndefined();
  w.claims[2] = claim(slowest, text("server"), "test");
  const conflict = graph(w);
  expect(node(conflict, slowest).status).toBe("disputed");
  expect(conflict.assessments![0]!.status).not.toBe("unexplained");
});
check(
  "GL08 predictions share eliminations only within the same case and are restored on expiry",
  () => {
    const w = traceWorld();
    w.methods = [method(room), method(approval, "other")];
    const p = forecast(room, [bool(true), bool(false)]);
    w.proposals!.push(p, forecast(approval, [bool(true), bool(false)], "separate"));
    w.claims.push({ ...claim(slowest, text("client")), expiresAt: 23 });
    const g = graph(w);
    expect(node(g, room).contrasts).toHaveLength(0);
    expect(selectInquiry(g, policy).candidate?.target).toEqual(approval);
    const next = graph({ ...w, asOf: 25 }, g);
    expect(node(next, room).contrasts).toHaveLength(1);
    w.claims.push(claim(room, bool(true), "test"));
    const conflict = graph(w);
    expect(conflict.assessments!.find((a) => a.caseRef.id === "latency")!.status).toBe(
      "unexplained",
    );
    expect(conflict.nodes.filter((n) => n.verification)).toHaveLength(1);
  },
);
check(
  "GL09 expiring one premise invalidates only its dependent derivations, including indirect ones",
  () => {
    const w = world();
    w.edges = [];
    const a = { ...claim(room, bool(true)), expiresAt: 21 },
      b = claim(approval, bool(true));
    const derive = (t: Target, c: typeof b, source: string) => ({
      ...claim(t, bool(true), source),
      origin: "derived" as const,
      roots: [c.source],
      dependencies: [{ target: c.target, source: c.source, proof: c.proof, value: c.value }],
    });
    const u = { ...room, subject: "u" },
      v = { ...room, subject: "v" },
      z = { ...room, subject: "z" };
    const x = derive(u, a, "rules");
    w.claims = [a, b, x, derive(v, b, "rules"), derive(z, x, "test")];
    const before = graph(w);
    expect(node(before, z).status).toBe("settled");
    const after = graph({ ...w, asOf: 22 }, before);
    expect(node(after, u)).toBeUndefined();
    expect(node(after, z)).toBeUndefined();
    expect(node(after, v).status).toBe("settled");
    w.claims.push(claim(z, bool(true), "notes"));
    expect(node(graph(w, undefined, { changes: { revoked: ["desk"] } }), z).basis).toEqual([
      ref("notes"),
    ]);
  },
);
import { matrices } from "../../fixtures/learning-benchmark.js";

check(
  "GL10 ranking compares only eligible same-cost observations and does not alter receipt identity",
  () => {
    const w = traceWorld();
    const cols = [
      [true, false, false, false, false, false, false, false],
      [true, true, true, true, false, false, false, false],
    ];
    w.proposals = cols.map((col, i) =>
      forecast({ ...room, predicate: i ? "b" : "a" }, col.map(bool)),
    );
    w.methods = w.proposals.map((p) => method(p.target, p.target.predicate));
    const g = graph(w);
    const c = selectInquiry(g, policy).candidate!;
    expect(c.target.predicate).toBe("a");
    const balanced = selectInquiry(g, { ...policy, strategy: "balance" });
    expect(balanced.candidate!.target.predicate).toBe("b");
    expect(balanced.ranking?.groups).toEqual([4, 4]);
    expect(
      selectInquiry(g, { ...policy, strategy: "deadline", remainingChecks: 1 }).candidate
        ?.operationKey,
    ).toBe(c.operationKey);
    expect(
      selectInquiry(g, { ...policy, strategy: "deadline", remainingChecks: 0 }).candidate,
    ).toBeUndefined();
    expect(
      selectInquiry(g, {
        ...policy,
        strategy: "deadline",
        remainingChecks: 2,
        maxSearchStates: 0,
      }).ranking?.reason,
    ).toBe("search_limit");
    expect(
      reviewEvidence({
        graph: g,
        policy: { ...policy, strategy: "balance" },
        candidate: c,
        result: {
          status: "found",
          scope,
          method: c.method,
          operationKey: c.operationKey,
          claim: claim(c.target, bool(true)),
        },
      }).status,
    ).toBe("proposed");
    w.methods[1]!.cost = 2;
    expect(selectInquiry(graph(w), { ...policy, strategy: "balance" }).ranking?.reason).toBe(
      "unequal_cost",
    );
    w.methods[1]!.cost = 1;
    w.proposals[0]!.alternatives!.pop();
    expect(selectInquiry(graph(w), { ...policy, strategy: "balance" }).ranking?.reason).toBe(
      "missing_prediction",
    );
    expect(() => selectInquiry(g, { ...policy, remainingChecks: -1 })).toThrow("policy.limit");
  },
);

check("GL11 forecast ranking and case history survive one-node pages", () => {
  const w = traceWorld();
  w.proposals = [...matrices(130827, 1)][0]!.map((col, i) =>
    forecast({ ...room, predicate: "p" + i }, col.map(bool)),
  );
  w.methods = w.proposals.map((p) => method(p.target, p.target.predicate));
  w.claims.push(claim(w.proposals[0]!.target, bool(true)));
  let page: Graph | undefined;
  for (let i = 0; i < 15; i++) {
    page = graph(w, page, { limits: { maxNodes: 1 } });
    if (page.coverage === "complete") break;
    expect(page.assessments).toBeUndefined();
  }
  expect(page).toEqual(graph(w));
});

check("GL12 follow-up depends on the exact observation, not just an unexpired source", () => {
  const w = traceWorld();
  const outcome = { ...claim(slowest, text("transport")), expiresAt: 25 };
  w.claims.push(outcome, claim(slowest, text("transport"), "test"));
  w.proposals!.push({
    target: approval,
    anchor: slowest,
    assumption: bool(true),
    basis: [ref("desk"), ref("test")],
    premises: [
      { target: slowest, value: outcome.value, proof: outcome.proof, source: outcome.source },
    ],
  });
  w.methods.push(method(approval, "follow-up", "rules"));
  const g = graph(w);
  expect(selectInquiry(g, policy).candidate?.target).toEqual(approval);
  expect(g.links.find((l) => l.kind === "predicts")?.state).toBe("violated");
  const next = graph({ ...w, asOf: 25 }, g);
  expect(node(next, slowest).status).toBe("settled");
  expect(node(next, approval)).toBeUndefined();
  expect(selectInquiry(next, policy).candidate?.target).not.toEqual(approval);
});

check(
  "GL13 method constraints and pages bind completed receipts to an exact input range",
  () => {
    const w = world();
    const first = { ...method(room, "a"), period: "T", page: "p1" };
    w.methods = [
      { ...first, id: "00", period: "wrong" },
      { ...first, id: "01", condition: "different" },
      first,
      { ...first, id: "b", page: "p2" },
    ];
    const g = graph(w);
    const c = selectInquiry(g, policy).candidate!;
    expect(c.method.id).toBe("a");
    const next = selectInquiry(g, { ...policy, completed: [c.sourceKey] }).candidate!;
    expect(next.method.page).toBe("p2");
    expect(next.sourceKey).not.toBe(c.sourceKey);
    expect(next.operationKey).not.toBe(c.operationKey);
  },
);

check(
  "GL14 unrelated scopes, conditions, versions and missing observations do not refute a hypothesis",
  () => {
    const w = traceWorld();
    const p = w.proposals![0]!;
    const another = {
      ...p,
      caseRef: ref("latency", "2"),
      target: { ...p.target, period: "other" },
    };
    w.proposals!.push(another);
    w.claims.push(
      { ...claim(slowest, text("transport")), scope: { ...scope, principal: "someone-else" } },
      claim({ ...slowest, condition: "other" }, text("transport")),
    );
    expect(graph(w).assessments!.map((a) => a.status)).toEqual(["untested", "untested"]);
    w.claims.push(claim(slowest, text("client")));
    const g = graph(w);
    expect(g.assessments!.map((a) => a.status)).toEqual(["consistent", "untested"]);
    expect(
      inspectGraph(g, { id: propositionId(scope, slowest), maxDepth: 0 }).assessments,
    ).toHaveLength(1);
    expect(graph({ ...w, coverage: "denied" }, g).assessmentHistory).toBeUndefined();
  },
);

check(
  "GL15 receiving a query correction while a check is in flight invalidates its result",
  () => {
    const w = traceWorld();
    w.claims.push(claim(slowest, text("transport")));
    const prior = graph(w);
    const c = selectInquiry(prior, policy).candidate!;
    const g = graph(
      { ...w, revision: "corrected", claims: [w.claims[0]!, claim(slowest, text("server"))] },
      prior,
    );
    expect(selectInquiry(g, policy).candidate).toBeUndefined();
    expect(
      reviewEvidence({
        graph: g,
        policy,
        candidate: c,
        result: {
          status: "found",
          scope,
          method: c.method,
          operationKey: c.operationKey,
          claim: claim(slowest, text("transport"), "test"),
        },
      }),
    ).toMatchObject({ status: "rejected", reason: "stale" });
  },
);

check(
  "GL16 cross-domain structural analogy transfers corroborated anomalies safely across domains",
  () => {
    const w = traceWorld();
    // Domain A (audio): corroborated unexpected "transport" bottleneck.
    w.proposals![0]!.analogyKey = "bottleneck_stage";
    w.claims.push(claim(slowest, text("transport")), claim(slowest, text("transport"), "test"));

    // Domain B (rendering pipeline): distinct subject/predicate/period, same structural analogyKey & string kind.
    const renderAnchor: Target = {
      subject: "renderer",
      predicate: "frame_measured",
      kind: "boolean",
      period: "frame-1",
    };
    const renderSlowest: Target = {
      subject: "renderer",
      predicate: "bottleneck",
      kind: "string",
      period: "frame-1",
    };
    w.claims.push(claim(renderAnchor, bool(true), "notes"));
    const renderProposal = {
      anchor: renderAnchor,
      basis: [ref("notes")],
      caseRef: ref("render-case"),
      recordedAt: 15,
      analogyKey: "bottleneck_stage",
      target: renderSlowest,
      alternatives: [
        { id: "r0", prediction: text("shader"), decision: "act-0" },
        { id: "r1", prediction: text("shader"), decision: "act-1" },
      ],
    };
    w.proposals!.push(renderProposal);
    w.methods.push(method(renderSlowest, "inspect-render"));

    const g = graph(w);
    const renderNode = node(g, renderSlowest);
    expect(renderNode.status).toBe("open");
    expect(renderNode.answers).toEqual([]);
    expect(renderNode.reasons).toContain("cross_domain_analogy");
    expect(renderNode.precedents).toHaveLength(1);
    expect(renderNode.precedents![0]).toMatchObject({
      analogyKey: "bottleneck_stage",
      observed: text("transport"),
    });
    expect(selectInquiry(g, policy).candidate?.target).toEqual(renderSlowest);

    // Mismatched type/unit (number vs string) must not transfer under same analogyKey.
    const numericTarget: Target = {
      subject: "disk",
      predicate: "latency_ms",
      kind: "number",
      unit: "ms",
      period: "io-1",
    };
    w.proposals!.push({
      anchor: renderAnchor,
      basis: [ref("notes")],
      caseRef: ref("disk-case"),
      recordedAt: 15,
      analogyKey: "bottleneck_stage",
      target: numericTarget,
      alternatives: [
        {
          id: "d0",
          prediction: { kind: "number", value: 10, unit: "ms" },
          interval: { min: 0, max: 10 },
          decision: "d0",
        },
        {
          id: "d1",
          prediction: { kind: "number", value: 10, unit: "ms" },
          interval: { min: 0, max: 10 },
          decision: "d1",
        },
      ],
    });
    expect(node(graph(w), numericTarget).precedents).toBeUndefined();

    // Forgetting the corroborating source withdraws the cross-domain precedent.
    const forgotten = graph({ ...w, revision: "gone" }, g, {
      changes: { forgotten: ["test"] },
    });
    expect(node(forgotten, renderSlowest).precedents).toBeUndefined();
    expect(node(forgotten, renderSlowest).reasons).not.toContain("cross_domain_analogy");

    // Validation rejects analogyKey without caseRef or recordedAt.
    expect(() =>
      graph({
        ...w,
        proposals: [
          {
            anchor: renderAnchor,
            basis: [ref("notes")],
            target: renderSlowest,
            analogyKey: "k",
          },
        ],
      }),
    ).toThrow("Invalid curiosity input: proposal.analogyKey");
  },
);

check(
  "GL17 unrelated cycles preserve valid derivations, lineage retains unlisted origins, and transfer honors errorBound",
  () => {
    // 1. Unrelated cycle A <-> B sharing target A does not drop valid derivation E -> A(base).
    const w1 = world();
    w1.edges = [];
    w1.methods = [];
    const A: Target = { subject: "a", predicate: "p", kind: "boolean" };
    const B: Target = { subject: "b", predicate: "p", kind: "boolean" };
    const E: Target = { subject: "e", predicate: "p", kind: "boolean" };
    w1.claims = [
      { ...claim(A, bool(true), "desk"), proof: "base" },
      {
        ...claim(A, bool(true), "notes"),
        proof: "cyc1",
        origin: "derived",
        roots: [ref("notes")],
        dependencies: [{ target: B, source: ref("notes"), proof: "cyc2", value: bool(true) }],
      },
      {
        ...claim(B, bool(true), "notes"),
        proof: "cyc2",
        origin: "derived",
        roots: [ref("notes")],
        dependencies: [{ target: A, source: ref("notes"), proof: "cyc1", value: bool(true) }],
      },
      {
        ...claim(E, bool(true), "desk"),
        proof: "valid-derived",
        origin: "derived",
        roots: [ref("desk")],
        dependencies: [{ target: A, source: ref("desk"), proof: "base", value: bool(true) }],
      },
    ];
    const g1 = graph(w1);
    expect(node(g1, E)).toMatchObject({ status: "settled", answers: [bool(true)] });
    expect(node(g1, B)).toBeUndefined();

    // 2. Shared origin absent from world.sources still prevents false corroboration.
    const w2 = traceWorld();
    w2.sources = [ref("mirror1"), ref("mirror2"), ref("notes")];
    w2.methods = [
      { ...method(slowest, "m1", "mirror1"), origins: [ref("unlisted-orig")] },
      { ...method(slowest, "m2", "mirror2"), origins: [ref("unlisted-orig")] },
      // Unrelated scope method must not leak into lineage.
      {
        ...method(slowest, "foreign", "mirror1"),
        scope: "other",
        origins: [ref("foreign-orig")],
      },
    ];
    w2.claims = [
      claim(w2.proposals![0]!.anchor, bool(true), "notes"),
      claim(slowest, text("transport"), "mirror1"),
      claim(slowest, text("transport"), "mirror2"),
    ];
    const g2 = graph(w2);
    expect(g2.assessments![0]!.observations[0]!.verification).toBe("needed");

    // 3. transfer() respects errorBound and skips empty learningKey alternatives.
    const w3 = traceWorld();
    const num1: Target = {
      subject: "x",
      predicate: "lat",
      kind: "number",
      unit: "ms",
      period: "p1",
    };
    const num2: Target = {
      subject: "x",
      predicate: "lat",
      kind: "number",
      unit: "ms",
      period: "p2",
    };
    const anchor = w3.proposals![0]!.anchor;
    w3.claims = [
      claim(anchor, bool(true), "notes"),
      { ...claim(num1, { kind: "number", value: 100, unit: "ms" }, "desk"), errorBound: 10 },
      { ...claim(num1, { kind: "number", value: 100, unit: "ms" }, "test"), errorBound: 10 },
    ];
    w3.proposals = [
      {
        caseRef: ref("c1"),
        recordedAt: 10,
        learningKey: "lk",
        anchor,
        basis: [ref("notes")],
        target: num1,
        alternatives: [
          {
            id: "h1",
            prediction: { kind: "number", value: 10, unit: "ms" },
            interval: { min: 0, max: 20 },
            decision: "d1",
          },
          {
            id: "h2",
            prediction: { kind: "number", value: 30, unit: "ms" },
            interval: { min: 25, max: 40 },
            decision: "d2",
          },
        ],
      },
      {
        caseRef: ref("c2"),
        recordedAt: 100,
        learningKey: "lk",
        anchor,
        basis: [ref("notes")],
        target: num2,
        alternatives: [
          {
            id: "h1",
            prediction: { kind: "number", value: 110, unit: "ms" },
            interval: { min: 105, max: 120 },
            decision: "d1",
          },
          {
            id: "h2",
            prediction: { kind: "number", value: 150, unit: "ms" },
            interval: { min: 140, max: 160 },
            decision: "d2",
          },
        ],
      },
      {
        caseRef: ref("c3"),
        recordedAt: 100,
        learningKey: "lk",
        anchor,
        basis: [ref("notes")],
        target: { ...num2, period: "p3" },
        hypothesisIds: ["h1"],
        alternatives: [],
      },
    ];
    w3.asOf = 200;
    const g3 = graph(w3);
    expect(node(g3, num2).precedents).toBeUndefined();
    expect(node(g3, { ...num2, period: "p3" })?.precedents).toBeUndefined();

    // Non-disruptive target-level cycles admit agreeing derived claims, while disrupting or paradoxical target cycles do not.
    const tA: Target = { subject: "cyc", predicate: "a", kind: "boolean" };
    const tB: Target = { subject: "cyc", predicate: "b", kind: "boolean" };
    const wAgree = world();
    wAgree.sources = [ref("s1"), ref("s2"), ref("s3"), ref("s4")];
    wAgree.edges = [];
    wAgree.methods = [];
    wAgree.claims = [
      { ...claim(tA, bool(true), "s1"), proof: "pA" },
      { ...claim(tB, bool(true), "s2"), proof: "pB" },
      {
        ...claim(tA, bool(true), "s3"),
        origin: "derived",
        roots: [ref("s2")],
        proof: "dA",
        dependencies: [{ target: tB, value: bool(true), source: ref("s2"), proof: "pB" }],
      },
      {
        ...claim(tB, bool(true), "s4"),
        origin: "derived",
        roots: [ref("s1")],
        proof: "dB",
        dependencies: [{ target: tA, value: bool(true), source: ref("s1"), proof: "pA" }],
      },
    ];
    const gAgree = graph(wAgree);
    expect(node(gAgree, tA).evidence).toHaveLength(2);
    expect(node(gAgree, tB).evidence).toHaveLength(2);

    const wOneDisrupt = world();
    wOneDisrupt.sources = [ref("s1"), ref("s2"), ref("s3"), ref("s4")];
    wOneDisrupt.edges = [];
    wOneDisrupt.methods = [];
    wOneDisrupt.claims = [
      { ...claim(tA, bool(true), "s1"), proof: "pA" },
      { ...claim(tB, bool(true), "s2"), proof: "pB" },
      {
        ...claim(tA, bool(true), "s3"),
        origin: "derived",
        roots: [ref("s2")],
        proof: "dA",
        dependencies: [{ target: tB, value: bool(true), source: ref("s2"), proof: "pB" }],
      },
      {
        ...claim(tB, bool(false), "s4"),
        origin: "derived",
        roots: [ref("s1")],
        proof: "dB",
        dependencies: [{ target: tA, value: bool(true), source: ref("s1"), proof: "pA" }],
      },
    ];
    const gOneDisrupt = graph(wOneDisrupt);
    expect(node(gOneDisrupt, tB).status).toBe("disputed");
    expect(node(gOneDisrupt, tA).evidence).toHaveLength(1);

    const wParadox = world();
    wParadox.sources = [ref("s1"), ref("s2"), ref("s3"), ref("s4")];
    wParadox.edges = [];
    wParadox.methods = [];
    wParadox.claims = [
      { ...claim(tA, bool(true), "s1"), proof: "pA" },
      { ...claim(tB, bool(true), "s2"), proof: "pB" },
      {
        ...claim(tA, bool(false), "s3"),
        origin: "derived",
        roots: [ref("s2")],
        proof: "dA",
        dependencies: [{ target: tB, value: bool(true), source: ref("s2"), proof: "pB" }],
      },
      {
        ...claim(tB, bool(false), "s4"),
        origin: "derived",
        roots: [ref("s1")],
        proof: "dB",
        dependencies: [{ target: tA, value: bool(true), source: ref("s1"), proof: "pA" }],
      },
    ];
    const gParadox = graph(wParadox);
    expect(node(gParadox, tA).evidence).toHaveLength(1);
    expect(node(gParadox, tB).evidence).toHaveLength(1);
  },
);
