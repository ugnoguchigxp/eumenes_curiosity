import { expect } from "bun:test";
import { check } from "../../support/evidence.js";
import {
  world,
  graph,
  room,
  network,
  claim,
  bool,
  entity,
  method,
  manager,
  approval,
  ref,
} from "../../fixtures/graph.js";
import {
  propositionId,
  reconcileGraph,
  type Graph,
  type Target,
  type World,
} from "eumenes-curiosity/graph";

const node = (g: Graph, t: Target) => g.nodes.find((n) => n.id === propositionId(g.scope, t));
const message = (w: World) => {
  try {
    reconcileGraph({ world: w });
  } catch (error) {
    expect(error).toBeInstanceOf(TypeError);
    return (error as Error).message;
  }
  throw new Error("expected reconcileGraph to throw");
};

check("GR01 validation errors name the field path and never echo the value", () => {
  const secret = "SECRET-VALUE-42";
  const cases: [string, (w: World) => void][] = [
    ["world.scope.principal", (w) => (w.scope = { ...w.scope, principal: " " })],
    ["world.revision", (w) => (w.revision = "")],
    ["world.coverage", (w) => ((w as any).coverage = secret)],
    ["claim.value", (w) => w.claims.push(claim(room, { kind: "string", value: "x" }))],
    [
      "claim.value",
      (w) =>
        w.claims.push(claim(room, bool(true)), {
          ...claim(room, { kind: "number", value: 1, unit: secret }),
        }),
    ],
    ["edge.impact", (w) => (w.edges[0]!.impact = -1)],
    ["edge.expiresAt", (w) => (w.edges[0]!.expiresAt = Number.NaN)],
    ["method.cost", (w) => (w.methods[0]!.cost = -1)],
    ["target.unit", (w) => w.claims.push(claim({ ...room, kind: "number" }, bool(true)))],
    [
      "target.object",
      (w) => w.claims.push(claim({ ...room, kind: "string", object: secret }, bool(true))),
    ],
  ];
  for (const [path, mutate] of cases) {
    const w = world();
    mutate(w);
    const text = message(w);
    expect(text.startsWith("Invalid curiosity input")).toBeTrue();
    expect(text).toContain(`: ${path}`);
    expect(text).not.toContain(secret);
  }
});

check("GR02 an expired relationship is not settled and does not require its dependency", () => {
  const w = world();
  const fresh = graph(w);
  expect(node(fresh, network)).toMatchObject({ reasons: ["dependency"] });
  const relation = (g: Graph) =>
    g.nodes.find((n) => n.target.subject === "stream" && n.target.predicate === "depends_on")!;
  expect(relation(fresh)).toMatchObject({ status: "settled", reasons: [] });
  expect(fresh.links.filter((l) => l.via === "stream-need")).toHaveLength(1);

  w.edges[2]!.expiresAt = w.asOf;
  const stale = graph(w);
  expect(relation(stale).status).not.toBe("settled");
  expect(relation(stale).reasons).toContain("expired");
  expect(stale.unresolved).toContain(relation(stale).id);
  expect(node(stale, network)).toBeUndefined();
  expect(stale.links.some((l) => l.via === "stream-need" && l.kind === "requires")).toBeFalse();
  // other relationships are unaffected
  expect(relation(stale).evidence[0]!.expiresAt).toBe(w.asOf);
  expect(stale.nodes.filter((n) => n.reasons.includes("expired"))).toHaveLength(1);

  w.edges[2]!.expiresAt = w.asOf + 1;
  const live = graph(w);
  expect(relation(live)).toMatchObject({ status: "settled", reasons: [] });
  expect(live.links.filter((l) => l.via === "stream-need")).toHaveLength(1);
});

check("GR03 a relationship without expiresAt behaves as before", () => {
  const plain = world();
  plain.claims.push(claim(room, bool(true)), claim(network, bool(true)));
  const explicit = structuredClone(plain);
  for (const e of explicit.edges) expect("expiresAt" in e).toBeFalse();
  const g = graph(plain);
  expect(g).toEqual(graph(explicit));
  for (const n of g.nodes) {
    expect(n.reasons).not.toContain("expired");
    for (const c of n.evidence) expect("expiresAt" in c).toBeFalse();
  }
  const relations = g.nodes.filter((n) => n.target.predicate === "depends_on");
  expect(relations).toHaveLength(3);
  expect(relations.every((n) => n.status === "settled")).toBeTrue();
  expect(g.links.filter((l) => l.kind === "requires")).toHaveLength(3);
});

check("GR04 paged reconcile with maxNodes 1..6 matches a single full reconcile", () => {
  const w = world();
  w.claims.push(claim(room, bool(true)), claim(manager, { kind: "entity", entityId: "ann" }));
  w.edges[2]!.condition = { target: approval, equals: bool(true) };
  w.edges[1]!.expiresAt = w.asOf;
  w.methods = [{ ...method(room), inputs: [manager] }, method(network, "network-lookup")];
  const expected = graph(w);
  expect(expected.coverage).toBe("complete");
  for (let maxNodes = 1; maxNodes <= 6; maxNodes++) {
    let page: Graph | undefined;
    for (let i = 0; i <= expected.nodes.length + 2; i++) {
      page = reconcileGraph({ world: w, previous: page, limits: { maxNodes } }).graph;
      if (page.coverage === "complete") break;
    }
    expect(page).toEqual(expected);
  }
});

check("GR05 a zero node limit still validates targets in input order", () => {
  const w = world();
  w.edges[0]!.requires = [{ target: { ...room, predicate: " " } }];
  w.methods[0]!.inputs = [{ ...manager, subject: "" }];
  const run = () => reconcileGraph({ world: w, limits: { maxNodes: 0 } });
  expect(run).toThrow("target.predicate");
  w.edges[0]!.requires = [];
  expect(run).toThrow("target.subject");
});

check("GR06 initial changes list all nodes in independent ordered arrays", () => {
  const { graph, changes } = reconcileGraph({ world: world() });
  const ids = graph.nodes.map((n) => n.id).sort();
  expect(changes.discovered).toEqual(ids);
  expect(changes.affected).toEqual(ids);
  expect(changes.affected).not.toBe(changes.discovered);
  expect(changes.settled).toEqual(
    graph.nodes.filter((n) => n.status === "settled").map((n) => n.id),
  );
});

check("GR07 removing a requirement affects its surviving parent only", () => {
  const w = world();
  const previous = graph(w);
  const removed = propositionId(w.scope, network);
  const parent = previous.links.find((link) => link.to === removed)!.from;
  w.revision = "2";
  w.edges[2]!.requires = [];
  const { changes } = reconcileGraph({ world: w, previous });
  expect(changes.removed).toEqual([removed]);
  expect(changes.affected).toEqual([parent]);
});

check("GR08 a hypothesis on a later page records the prior evidence once", () => {
  const w = world();
  w.edges = [];
  w.methods = [];
  w.claims = [claim(room, bool(true)), claim(network, bool(false))];
  const previous = graph(w);
  w.revision = "2";
  w.proposals = [
    { anchor: room, target: network, basis: [ref("desk")], assumption: bool(true) },
  ];
  const full = graph(w, previous);
  const limits = { maxNodes: 1 };
  const first = graph(w, previous, { limits });
  expect(first.coverage).toBe("partial");
  expect(node(first, network)?.evidence).toHaveLength(1);
  expect(node(full, network)?.evidence).toHaveLength(2);
  expect(node(full, network)?.history).toEqual([
    { asOf: previous.asOf, status: "settled", answers: [bool(false)], evidence: [ref("desk")] },
  ]);
  expect(graph(w, first, { limits })).toEqual(full);
  expect(graph(w, JSON.parse(JSON.stringify(first)), { limits })).toEqual(full);
});

check(
  "GR09 multiple-answer sets stay consistent with members across priority, conflict and paging",
  () => {
    const all: Target = { ...manager, many: true };
    const member = (entityId: string): Target => ({
      ...manager,
      kind: "boolean",
      object: entityId,
    });

    // 1. High-priority exhaustive [A] defeats low-priority [B] (including standalone [B=true]).
    const w1 = world();
    w1.edges = [];
    w1.methods = [];
    w1.claims = [
      { ...claim(all, entity("A"), "rules"), priority: 10, exhaustive: true },
      { ...claim(all, entity("B"), "notes"), priority: 1 },
      { ...claim(member("B"), bool(true), "notes"), priority: 1 },
    ];
    const g1 = graph(w1);
    expect(node(g1, all)).toMatchObject({ status: "settled", answers: [entity("A")] });
    expect(node(g1, member("A"))).toMatchObject({ status: "settled", answers: [bool(true)] });
    expect(node(g1, member("B"))).toMatchObject({ status: "settled", answers: [bool(false)] });
    for (let maxNodes = 1; maxNodes <= 5; maxNodes++) {
      let page: Graph | undefined;
      for (let i = 0; i <= 8; i++) {
        page = reconcileGraph({ world: w1, previous: page, limits: { maxNodes } }).graph;
        if (page.coverage === "complete") break;
      }
      expect(page).toEqual(g1);
    }

    // 2. High-priority partial [A] does not promote low-priority [B] to settled member.
    const w2 = world();
    w2.edges = [];
    w2.methods = [];
    w2.claims = [
      { ...claim(all, entity("A"), "rules"), priority: 10 },
      { ...claim(all, entity("B"), "notes"), priority: 1 },
    ];
    const g2 = graph(w2);
    expect(node(g2, all)).toMatchObject({ status: "open", answers: [entity("A")] });
    expect(node(g2, member("A"))).toMatchObject({ status: "settled", answers: [bool(true)] });
    expect(node(g2, member("B"))).toBeUndefined();

    // 3. Same-priority exhaustive sets that disagree are disputed.
    const w3 = world();
    w3.edges = [];
    w3.methods = [];
    w3.claims = [
      { ...claim(all, entity("A"), "rules"), priority: 5, exhaustive: true },
      { ...claim(all, entity("B"), "desk"), priority: 5, exhaustive: true },
    ];
    const g3 = graph(w3);
    expect(node(g3, all)).toMatchObject({ status: "disputed", answers: [] });

    // 4. Same-priority standalone boolean conflict with exhaustive set disputes both.
    const w4 = world();
    w4.edges = [];
    w4.methods = [];
    w4.claims = [
      { ...claim(all, entity("A"), "rules"), priority: 5, exhaustive: true },
      { ...claim(member("B"), bool(true), "desk"), priority: 5 },
    ];
    const g4 = graph(w4);
    expect(node(g4, all)).toMatchObject({ status: "disputed", answers: [] });
    expect(node(g4, member("B"))).toMatchObject({ status: "disputed", answers: [] });

    // 5. Higher-priority standalone false removes a member and reopens an exhaustive set.
    const w5 = world();
    w5.edges = [];
    w5.methods = [];
    w5.claims = [
      { ...claim(all, entity("A"), "desk"), priority: 1, exhaustive: true },
      { ...claim(member("A"), bool(false), "rules"), priority: 10 },
    ];
    const g5 = graph(w5);
    expect(node(g5, member("A"))).toMatchObject({ status: "settled", answers: [bool(false)] });
    expect(node(g5, all)).toMatchObject({ status: "open", answers: [] });
  },
);

check(
  "GR10 transient attempt recovery honors retryAfter, recovered, blocked and resumeClock",
  () => {
    const w = world();
    const base = graph(w);
    const attempt = {
      sourceKey: "src-room",
      operationKey: "op-room",
      sourceId: "desk",
      reason: "unavailable" as const,
      basis: [ref("desk")],
      recordedAt: 20,
      retryAfter: 50,
    };
    const pending = graph({ ...w, asOf: 30 }, base, { attempts: [attempt] });
    expect(pending.attempts).toHaveLength(1);
    // Crossing retryAfter invalidates resumeClock even on the same revision.
    const pagedBefore = reconcileGraph({
      world: { ...w, asOf: 30 },
      previous: pending,
      limits: { maxNodes: 1 },
    }).graph;
    const acrossRetry = reconcileGraph({
      world: { ...w, asOf: 50 },
      previous: pagedBefore,
      resumeClock: true,
      limits: { maxNodes: 1 },
    }).graph;
    expect(acrossRetry.attempts).toEqual([]);
    // Explicit recovery clears unavailable attempts immediately, unless source is revoked.
    const recovered = graph({ ...w, asOf: 35 }, pending, { changes: { recovered: ["desk"] } });
    expect(recovered.attempts).toEqual([]);
    const revoked = graph({ ...w, asOf: 35 }, pending, {
      changes: { revoked: ["desk"], recovered: ["desk"] },
    });
    expect(revoked.blocked).toContain("desk");
    expect(revoked.attempts).toEqual([]);
    // Validation rejects malformed recovered IDs and non-finite attempt timestamps.
    expect(() => reconcileGraph({ world: w, changes: { recovered: [" "] } })).toThrow(
      "Invalid curiosity input: changes.recovered",
    );
    expect(() =>
      reconcileGraph({ world: w, attempts: [{ ...attempt, retryAfter: Number.NaN }] }),
    ).toThrow("Invalid curiosity input: attempts.retryAfter");
  },
);

check(
  "GR11 many-node conflicts are order-independent, update basis, and track Relationship.observedAt",
  () => {
    const all: Target = { ...manager, many: true };
    const member = (entityId: string): Target => ({
      ...manager,
      kind: "boolean",
      object: entityId,
    });
    const runOrder = (firstId: string, secondId: string) => {
      const w = world();
      w.edges = [];
      w.methods = [];
      w.sources.push(ref("s3"));
      w.claims = [
        { ...claim(all, entity(firstId), "rules"), priority: 5, exhaustive: true },
        { ...claim(member(firstId), bool(false), "notes"), priority: 10 },
        { ...claim(member(secondId), bool(true), "s3"), priority: 5 },
      ];
      return node(graph(w), all)!;
    };
    expect(runOrder("A", "Z")).toMatchObject({ status: "disputed", answers: [] });
    expect(runOrder("Z", "A")).toMatchObject({ status: "disputed", answers: [] });

    // Open many-node integrates settled standalone true members and tracks their source in basis.
    const wOpen = world();
    wOpen.edges = [];
    wOpen.methods = [];
    wOpen.claims = [
      { ...claim(all, entity("Alice"), "rules"), priority: 5 },
      { ...claim(member("Bob"), bool(true), "notes"), priority: 5 },
    ];
    const openNode = node(graph(wOpen), all)!;
    expect(openNode.status).toBe("open");
    expect(openNode.answers).toEqual([entity("Alice"), entity("Bob")]);
    expect(openNode.basis.map((b) => b.id).sort()).toEqual(["notes", "rules"]);

    // Explicit Relationship.observedAt supports negative asOf and forecast recordedAt checks.
    const wNeg = world();
    wNeg.asOf = -10;
    wNeg.claims = [];
    const negGraph = graph(wNeg);
    const relNode = negGraph.nodes.find((n) => n.target.predicate === "depends_on")!;
    expect(relNode.status).toBe("settled");

    const wEdgeTime = world();
    wEdgeTime.asOf = 1000;
    const anchor: Target = { subject: "meeting", predicate: "planned", kind: "boolean" };
    wEdgeTime.claims = [claim(anchor, bool(true), "desk")];
    wEdgeTime.edges = [{ ...wEdgeTime.edges[0]!, observedAt: 600 }];
    wEdgeTime.proposals = [
      {
        caseRef: ref("rel-case"),
        recordedAt: 500,
        anchor,
        basis: [ref("desk")],
        target: {
          subject: "meeting",
          predicate: "depends_on",
          object: "room",
          kind: "boolean",
          period: "T",
        },
        alternatives: [
          { id: "h1", prediction: bool(true), decision: "d1" },
          { id: "h2", prediction: bool(false), decision: "d2" },
        ],
      },
    ];
    expect(graph(wEdgeTime).assessments?.[0]).toMatchObject({
      status: "consistent",
      remaining: ["h1"],
    });
  },
);

check(
  "GR12 truncation rolls back case annotations, previous is validated, and prototype keys/attempts stay safe",
  () => {
    const anchor: Target = { subject: "x", predicate: "ok", kind: "boolean" };
    const t1: Target = { subject: "x", predicate: "v", kind: "string", period: "p1" };
    const t2: Target = { subject: "x", predicate: "v", kind: "string", period: "p2" };
    const inp: Target = { subject: "x", predicate: "inp", kind: "string" };
    const wTrunc = world();
    wTrunc.asOf = 200;
    wTrunc.edges = [];
    wTrunc.sources.push(ref("s2"));
    wTrunc.methods = [{ ...method(t2, "m2", "desk"), inputs: [inp] }];
    wTrunc.claims = [
      claim(anchor, bool(true), "notes"),
      claim(t1, { kind: "string", value: "z" }, "desk"),
      claim(t1, { kind: "string", value: "z" }, "s2"),
    ];
    wTrunc.proposals = [
      {
        caseRef: ref("c1"),
        recordedAt: 10,
        learningKey: "lk",
        target: t1,
        anchor,
        basis: [ref("notes")],
        alternatives: [
          { id: "h1", prediction: { kind: "string", value: "a" }, decision: "d1" },
          { id: "h2", prediction: { kind: "string", value: "b" }, decision: "d2" },
        ],
      },
      {
        caseRef: ref("c2"),
        recordedAt: 100,
        learningKey: "lk",
        target: t2,
        anchor,
        basis: [ref("notes")],
        alternatives: [
          { id: "h1", prediction: { kind: "string", value: "a" }, decision: "d1" },
          { id: "h2", prediction: { kind: "string", value: "b" }, decision: "d2" },
        ],
      },
    ];
    const partial = reconcileGraph({ world: wTrunc, limits: { maxNodes: 3 } }).graph;
    expect(partial.coverage).toBe("partial");
    expect(partial.assessments).toBeUndefined();
    const n2 = node(partial, t2)!;
    expect(n2.precedents).toBeUndefined();
    expect(n2.reasons).not.toContain("prior_exception");

    // Validation rejects null inputs, bad coverageReasons, and corrupted previous.cursor.
    expect(() =>
      reconcileGraph(null as unknown as Parameters<typeof reconcileGraph>[0]),
    ).toThrow("Invalid curiosity input: input");
    expect(() => reconcileGraph({ world: null as unknown as World })).toThrow(
      "Invalid curiosity input: world",
    );
    const base = graph(world());
    expect(() => reconcileGraph({ world: { ...world(), coverageReasons: [" "] } })).toThrow(
      "Invalid curiosity input: world.coverageReasons",
    );
    expect(() =>
      reconcileGraph({
        world: world(),
        previous: { ...base, cursor: { revision: "1", offset: 0, expanded: -1 } },
      }),
    ).toThrow("Invalid curiosity input: previous.cursor");

    // Legacy attempt without sourceId does not clear on unrelated basis recovery.
    const attemptNoSourceId = {
      sourceKey: '["q","1","desk"]',
      operationKey: "op1",
      reason: "unavailable",
      basis: [ref("desk"), ref("notes")],
    };
    const kept = graph(world(), base, {
      attempts: [attemptNoSourceId],
      changes: { recovered: ["notes"] },
    });
    expect(kept.attempts).toHaveLength(1);
    const cleared = graph(world(), base, {
      attempts: [attemptNoSourceId],
      changes: { recovered: ["desk"] },
    });
    expect(cleared.attempts).toHaveLength(0);

    // Inherited enumerable prototype properties do not corrupt structural diffing.
    (Object.prototype as Record<string, unknown>).__testProp = "polluted";
    try {
      expect(reconcileGraph({ world: world(), previous: base }).changes.changed).toEqual([]);
    } finally {
      delete (Object.prototype as Record<string, unknown>).__testProp;
    }

    // Attempts with retryAfter <= recordedAt are retained for unavailableBackoff handling.
    const pastRetryAttempt = {
      sourceKey: '["q","1","desk"]',
      operationKey: "op-past-retry",
      sourceId: "desk",
      reason: "unavailable" as const,
      basis: [ref("desk")],
      recordedAt: world().asOf,
      retryAfter: 0,
    };
    expect(graph(world(), base, { attempts: [pastRetryAttempt] }).attempts).toHaveLength(1);
  },
);
