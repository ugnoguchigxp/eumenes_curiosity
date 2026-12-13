import { expect } from "bun:test";
import { check, record } from "../../support/evidence.js";
import {
  world,
  graph,
  room,
  network,
  approval,
  manager,
  claim,
  bool,
  entity,
  method,
  ref,
  scope,
  pick,
  policy,
} from "../../fixtures/graph.js";
import {
  inspectGraph,
  propositionId,
  reconcileGraph,
  selectInquiry,
  reviewEvidence,
  type Target,
  type Graph,
  type Answer,
} from "eumenes-curiosity/graph";
const node = (g: Graph, t: Target = room) =>
  g.nodes.find((n) => n.id === propositionId(g.scope, t))!;
check("GU01 known relationships and unknowns are readable in both directions", () => {
  const g = graph(world());
  expect(g.unresolved).toHaveLength(2);
  const view = inspectGraph(g, { entity: "room" });
  expect(view.nodes.map((n) => n.status).sort()).toEqual(["open", "settled", "settled"]);
  expect(view.methods.map((m) => m.id)).toEqual(["lookup"]);
  const back = inspectGraph(g, { id: node(g).id, direction: "in" });
  expect(back.nodes.map((n) => n.target.subject).sort()).toEqual([
    "meeting",
    "recording",
    "room",
  ]);
  expect(back.links).toHaveLength(2);
  expect(inspectGraph(g, { id: node(g).id, direction: "out" }).nodes).toHaveLength(1);
  expect(inspectGraph(g, { id: node(g).id, maxDepth: 0 }).partial).toBeTrue();
});
check("GU02 unknown, suggestion, explicit false and correction keep identity", () => {
  const w = world();
  let g = graph(w);
  const id = node(g).id;
  w.claims.push({ ...claim(room, bool(true), "notes"), origin: "estimate" });
  g = graph(w, g);
  expect(node(g)).toMatchObject({ status: "tentative", answers: [] });
  w.claims.push(claim(room, bool(false)));
  g = graph(w, g);
  expect(node(g)).toMatchObject({ id, status: "settled", answers: [bool(false)] });
  w.sources[1] = ref("desk", "2");
  w.claims[1] = claim(room, bool(true), "desk", "2");
  g = graph(w, g);
  expect(node(g)).toMatchObject({ id, status: "settled", answers: [bool(true)] });
  expect(
    node(g).history.some((entry) =>
      entry.answers.some((a) => a.kind === "boolean" && !a.value),
    ),
  ).toBeTrue();
});
check("GU03 stable identity with distinct scope, direction and period", () => {
  const w = world(),
    g = graph(w);
  w.edges.reverse();
  w.methods[0]!.id = "renamed";
  expect(graph(w).nodes).toEqual(g.nodes);
  for (const t of [
    { ...room, subject: "another" },
    { ...room, period: "U" },
    { ...room, condition: "weekend" },
    { ...room, predicate: "other" },
  ])
    expect(propositionId(scope, t)).not.toBe(node(g).id);
  expect(propositionId({ ...scope, scope: "other" }, room)).not.toBe(node(g).id);
  expect(propositionId({ ...scope, principal: "other" }, room)).not.toBe(node(g).id);
  const related: Target = { subject: "A", predicate: "requires", object: "B", kind: "boolean" };
  expect(propositionId(scope, related)).not.toBe(
    propositionId(scope, { ...related, subject: "B", object: "A" }),
  );
});
check("GU04 known member and still open full set roundtrip", () => {
  const w = world(),
    all: Target = { ...manager, many: true };
  w.claims.push(claim(all, entity("P")));
  const g = graph(w);
  expect(node(g, all)).toMatchObject({ status: "open", answers: [entity("P")] });
  expect(node(g, { ...manager, kind: "boolean", object: "P" }).status).toBe("settled");
  expect(graph(w, JSON.parse(JSON.stringify(g)))).toEqual(g);
  w.claims[0]!.exhaustive = true;
  expect(node(graph(w), all).status).toBe("settled");
});

check("GU05 three World relationships produce two questions with or without gap hints", () => {
  const w = world(),
    g = graph(w);
  w.gaps = w.edges.map((e) => ({ edgeId: e.id, kind: "RESOURCE_STATE_UNKNOWN" }));
  expect(graph(w)).toEqual(g);
  expect(g.unresolved).toEqual([node(g).id, node(g, network).id].sort());
  expect(pick(g).affects).toHaveLength(2);
});
check("GU06 conditions and restricted coverage never invent knowledge", () => {
  const w = world();
  w.edges = [{ ...w.edges[0]!, condition: { target: approval, equals: bool(true) } }];
  let g = graph(w);
  expect(node(g, approval).status).toBe("open");
  expect(node(g)).toBeUndefined();
  w.claims.push(claim(approval, bool(false)));
  g = graph(w, g);
  expect(g.unresolved).toHaveLength(0);
  expect(node(g)).toBeUndefined();
  w.claims[0] = claim(approval, bool(true));
  expect(node(graph(w))).toBeDefined();
  const alternate = {
    ...w.edges[0]!,
    id: "other-condition",
    condition: { target: approval, equals: bool(false) },
  };
  const distinct = graph({ ...w, edges: [...w.edges, alternate] });
  expect(distinct.nodes.filter((n) => n.target.predicate === "depends_on")).toHaveLength(2);
  expect(distinct.links.filter((l) => l.kind === "requires")).toHaveLength(1);
  for (const coverage of ["partial", "denied", "unavailable"] as const) {
    const restricted = graph({ ...w, coverage }, g);
    expect(restricted.unresolved).toHaveLength(0);
    expect(selectInquiry(restricted, policy).candidate).toBeUndefined();
    if (coverage !== "partial") expect(restricted.nodes).toHaveLength(0);
  }
});
const anchor: Target = { subject: "analysis", predicate: "result", kind: "string" };
function contrast() {
  const w = world();
  w.claims.push(claim(anchor, { kind: "string", value: "unchanged" }, "notes"));
  w.proposals = [
    {
      target: network,
      anchor,
      basis: [ref("notes")],
      alternatives: [
        { id: "a", prediction: bool(true), decision: "x" },
        { id: "b", prediction: bool(false), decision: "y" },
      ],
      comparison: "aligned",
      trials: ["one", "two"].map((operationId) => ({
        operationId,
        hypothesisId: "a",
        comparison: "aligned",
        source: ref("notes"),
        outcome: "unchanged",
      })),
    },
  ];
  return w;
}
check("GU07 compare distinct explanations only for aligned stalled trials", () => {
  const w = contrast();
  expect(node(graph(w), network).contrasts).toHaveLength(1);
  for (const outcome of ["improved", "evidence", "refuted"] as const) {
    const change = contrast();
    change.proposals![0]!.trials![1]!.outcome = outcome;
    expect(node(graph(change), network).contrasts).toEqual([]);
  }
  const p = w.proposals![0]!;
  p.trials![1]!.comparison = "other";
  expect(node(graph(w), network).contrasts).toEqual([]);
  p.trials![1]!.comparison = "aligned";
  p.alternatives![0]!.prediction = bool(false);
  expect(node(graph(w), network).contrasts).toEqual([]);
});
check("GU08 grounded new assumptions remain tentative", () => {
  const w = contrast();
  w.proposals = [{ target: approval, anchor, assumption: bool(true), basis: [ref("notes")] }];
  const g = graph(w);
  expect(node(g, approval)).toMatchObject({ status: "tentative", answers: [] });
  expect(g.links.some((l) => l.kind === "assumes")).toBeTrue();
  for (const bad of [{ basis: undefined }, { alternatives: [null] }, { trials: [{}] }])
    expect(() =>
      graph({
        ...w,
        proposals: [
          { ...w.proposals![0]!, ...bad } as unknown as NonNullable<typeof w.proposals>[number],
        ],
      }),
    ).toThrow("Invalid curiosity input");
  w.claims[0]!.expiresAt = w.asOf;
  w.claims.push(claim(anchor, { kind: "string", value: "unchanged" }, "rules"));
  expect(node(graph(w), approval)).toBeUndefined();
  delete w.claims[0]!.expiresAt;
  for (const basis of [[], [ref("desk")], [ref("foreign")]]) {
    w.proposals[0]!.basis = basis;
    expect(node(graph(w), approval)).toBeUndefined();
  }
});
check("GU09 discovery is independent of action eligibility", () => {
  const w = world();
  for (const enabled of [true, false]) {
    const result = selectInquiry(graph(w), { ...policy, enabled });
    expect(!!result.candidate).toBe(enabled);
    expect(result.remaining).toHaveLength(2);
  }
  w.methods = [];
  const r = selectInquiry(graph(w), policy);
  expect(r.held.map((h) => h.reason)).toEqual(["no_method", "no_method"]);
  expect(r.remaining).toHaveLength(2);
});
check("GU10 method prerequisites do not prove a conclusion", () => {
  const w = world();
  w.edges[0]!.requires = [{ target: approval }];
  w.methods = [{ ...method(approval), inputs: [manager] }, method(manager, "person")];
  let g = graph(w);
  expect(pick(g).target).toEqual(manager);
  w.methods.push({ ...method(approval, "direct"), cost: 2 });
  expect(pick(graph(w)).method.id).toBe("direct");
  w.claims.push(claim(manager, entity("someone")));
  g = graph(w, g);
  expect(node(g, approval).status).toBe("open");
  expect(pick(g).inputs[0]!.answers).toEqual([entity("someone")]);
});
check("GU11 learning without a goal; contrast, reach, cost and ID tie breaks", () => {
  const w = contrast();
  w.methods.push(method(network, "net"));
  expect(pick(graph(w)).target).toEqual(network);
  w.proposals!.push({ ...w.proposals![0]! });
  expect(pick(graph(w)).contrasts).toHaveLength(1);
  expect(pick(graph(w)).proposals).toEqual([w.proposals![0]!]);
  w.proposals = [];
  expect(pick(graph(w)).target).toEqual(room);
  w.edges.splice(1, 1);
  w.methods[0]!.cost = 2;
  expect(pick(graph(w)).target).toEqual(network);
  w.methods[0]!.cost = 1;
  const baseline = pick(graph(w));
  expect(baseline.questionId).toBe(
    [propositionId(scope, network), propositionId(scope, room)].sort()[0]!,
  );
  w.edges.reverse();
  w.methods.reverse();
  expect(pick(graph(w))).toEqual(baseline);
});
check("GU12 authorized verified reuse, aliases, failures and independent source", () => {
  const w = world();
  w.methods.push({
    ...method(room, "asset"),
    kind: "reuse",
    cost: 0.1,
    asset: {
      originalUse: "coverage",
      rejectedBecause: "incomplete",
      limitation: "incomplete_history",
      verification: ref("test"),
      verifiedVersion: "1",
    },
  });
  expect(pick(graph(w)).method.kind).toBe("direct");
  w.methods.shift();
  const g = graph(w),
    c = pick(g);
  expect(c.method.kind).toBe("reuse");
  const result = reviewEvidence({
    candidate: c,
    policy,
    graph: g,
    result: {
      operationKey: c.operationKey,
      method: c.method,
      scope,
      status: "failed",
      reason: "absent",
    },
  });
  if (result.status !== "rejected") throw Error("absence is not evidence");
  const attempts = [result.attempt];
  w.methods.push(method(room, "alias"));
  expect(selectInquiry(graph(w, g, { attempts }), policy).candidate).toBeUndefined();
  const replaced = {
    ...w,
    sources: w.sources.map((s) => (s.id === "desk" ? ref("desk", "2") : s)),
  };
  expect(pick(graph(replaced, g, { attempts })).operationKey).not.toBe(c.operationKey);
  w.methods.push(method(room, "other", "notes"));
  expect(pick(graph(w, g, { attempts })).method.source.id).toBe("notes");
  w.methods.splice(1);
  w.methods[0]!.asset!.verifiedVersion = "old";
  expect(selectInquiry(graph(w), policy).candidate).toBeUndefined();
  w.methods = [{ ...method(room), permitted: false }];
  expect(selectInquiry(graph(w), policy).candidate).toBeUndefined();
});
check("GU13 typed evidence, explicit negatives and revision binding", () => {
  for (const [target, value] of [
    [room, bool(false)],
    [manager, entity("P")],
    [anchor, { kind: "string", value: "A" }],
    [{ ...room, object: "bound" }, bool(true)],
    [
      { ...room, kind: "number", unit: "ms" },
      { kind: "number", value: 1, unit: "ms" },
    ],
  ] as [Target, Answer][]) {
    const w = world();
    w.edges[0]!.requires = [{ target }];
    w.methods = [{ ...method(target), unit: target.unit }];
    const g = graph(w),
      c = pick(g);
    const result = {
      status: "found" as const,
      scope,
      method: c.method,
      operationKey: c.operationKey,
      claim: claim(target, value),
    };
    const input = { graph: g, candidate: c, policy, result };
    expect(reviewEvidence(input).status).toBe("proposed");
    for (const patch of [
      { source: ref("desk", "2") },
      { target: { ...room, subject: "" } },
      { proof: "" },
      { expiresAt: 10 },
      { observedAt: 21 },
      { origin: "estimate" as const },
      { value: bool(false), target: { ...room, subject: "elsewhere" } },
      { value: { kind: "number" as const, value: 2, unit: "wrong" } },
    ])
      expect(
        reviewEvidence({
          ...input,
          result: { ...result, claim: { ...result.claim, ...patch } },
        }).status,
      ).toBe("rejected");
    expect(reviewEvidence({ ...input, graph: graph({ ...w, revision: "2" }) }).status).toBe(
      "rejected",
    );
    expect(
      reviewEvidence({
        ...input,
        result: { ...result, scope: { ...scope, principal: "other" } },
      }).status,
    ).toBe("rejected");
  }
});
check("GU14 conflict is not a majority vote", () => {
  const w = world();
  w.claims = [
    claim(room, bool(false)),
    claim(room, bool(true), "notes"),
    claim(room, bool(true), "notes"),
  ];
  expect(node(graph(w))).toMatchObject({ status: "disputed", answers: [] });
  w.claims.shift();
  expect(node(graph(w))).toMatchObject({ status: "settled", answers: [bool(true)] });
});
check("GU15 expire, retain independent support or reopen and forget", () => {
  const w = world();
  w.claims = [{ ...claim(room, bool(true)), expiresAt: 30 }, claim(room, bool(true), "notes")];
  const g = graph(w);
  w.asOf = 30;
  const retained = graph(w, g);
  expect(node(retained).status).toBe("settled");
  w.claims.pop();
  const reopened = reconcileGraph({ world: w, previous: retained });
  expect(reopened.changes.reopened).toEqual([node(g).id]);
  expect(reopened.changes.affected).not.toContain(node(g, network).id);
  const lost = graph(w, g, { changes: { forgotten: ["desk"] } });
  expect(node(lost).history).toEqual([]);
  expect(node(lost).evidence).toEqual([]);
  expect(node(graph(w, lost)).answers).toEqual([]);
});
check("GU16 bounded resume across cycles and revisions", () => {
  const w = world();
  w.methods = [
    { ...method(room), inputs: [manager] },
    { ...method(manager, "manager"), inputs: [room] },
  ];
  const full = graph(w);
  expect(selectInquiry(full, policy).candidate).toBeUndefined();
  let g = graph(w, undefined, { limits: { maxNodes: 0 } });
  expect(g.coverage).toBe("partial");
  expect(g.nodes).toHaveLength(0);
  for (let step = 1; step <= full.nodes.length; step++) {
    const update = reconcileGraph({ world: w, previous: g, limits: { maxNodes: 1 } });
    record(update.changes);
    expect(update.inspected).toBe(1);
    g = update.graph;
    expect(g.nodes).toHaveLength(step);
    if (step < full.nodes.length) expect(selectInquiry(g, policy).candidate).toBeUndefined();
  }
  expect(g).toEqual(full);
  expect(graph(w, g, { limits: { maxNodes: 1 } })).toEqual(full);
  const conditional = world();
  conditional.edges[2]!.condition = { target: approval, equals: bool(true) };
  conditional.methods.push({
    ...method(room, "relationship"),
    predicate: "depends_on",
    subject: "stream",
  });
  const expected = graph(conditional);
  let page: Graph | undefined;
  for (let i = 0; i < expected.nodes.length; i++)
    page = graph(conditional, page, { limits: { maxNodes: 1 } });
  expect(page).toEqual(expected);
  expect(page!.nodes.find((n) => n.target.subject === "stream")!.reasons).toContain(
    "conditional",
  );
  const partial = graph(w, undefined, { limits: { maxNodes: 1 } });
  w.revision = "2";
  w.claims.push(claim(room, bool(false)));
  const fresh = graph(w, partial, { limits: { maxNodes: 1 } });
  expect(fresh.cursor?.offset).toBe(1);
  expect(node(fresh).answers).toEqual([bool(false)]);
  const erased = graph(w, fresh, { changes: { forgotten: ["desk"] } });
  expect(node(graph(w, erased)).evidence).toEqual([]);
  w.claims = Array.from({ length: 100 }, (_, i) =>
    claim({ ...room, subject: String(i) }, bool(true)),
  );
  expect(graph(w, undefined, { limits: { maxNodes: 1 } }).nodes).toHaveLength(1);
  expect(
    inspectGraph(graph({ ...world(), coverage: "partial" }), { entity: "room" }).partial,
  ).toBeTrue();
});
