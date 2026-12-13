import { expect } from "bun:test";
import { check } from "../../support/evidence.js";
import {
  world,
  graph,
  room,
  network,
  claim,
  bool,
  method,
  manager,
  approval,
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
