import { expect } from "bun:test";
import { check, record } from "../../support/evidence.js";
import { bool, ref, scope } from "../../fixtures/graph.js";
import { canonical } from "../../../src/identity.js";
import {
  propositionId,
  reconcileGraph,
  type Graph,
  type GraphInput,
  type Target,
  type World,
} from "eumenes-curiosity/graph";

const available = (subject: string): Target => ({
  subject,
  predicate: "available",
  kind: "boolean",
  period: "T",
});

/** Chain of depends_on edges with one claim per node: every page revisits the whole world. */
function chain(size: number, revision = "1"): World {
  return {
    scope,
    revision,
    asOf: 20,
    coverage: "complete",
    sources: [ref("plan"), ref("desk")],
    claims: Array.from({ length: size }, (_, i) => ({
      target: available("n" + i),
      value: bool(i % 3 !== 0),
      origin: "verified" as const,
      proof: "synthetic",
      source: ref("desk"),
      observedAt: 10,
    })),
    edges: Array.from({ length: size }, (_, i) => ({
      ...ref("e" + i),
      source: ref("plan"),
      from: "n" + i,
      to: "n" + ((i + 1) % (size + 5)),
      relation: "depends_on",
      period: "T",
    })),
    methods: [
      {
        ...ref("lookup"),
        scope: "lab",
        kind: "direct" as const,
        predicate: "available",
        output: "boolean" as const,
        permitted: true,
        sourceId: "desk",
        cost: 1,
      },
    ],
  };
}

type Page = ReturnType<typeof reconcileGraph>;
/** Follow `cursor` pages with the previous graph until coverage is complete. */
function pages(
  input: (previous: Graph | undefined) => GraphInput,
  limit = 100_000,
): { pages: Page[]; last: Page } {
  const all: Page[] = [];
  let previous: Graph | undefined;
  for (let i = 0; i < limit; i++) {
    const page = reconcileGraph(input(previous));
    all.push(page);
    previous = page.graph;
    if (page.graph.coverage === "complete") return { pages: all, last: page };
  }
  throw new Error("paging did not complete");
}
const json = (x: unknown) => JSON.stringify(x);
const cpu = () => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};

check("GQ01 paged reconciles end on the graph of a single full reconcile", () => {
  const world = chain(90);
  const full = reconcileGraph({ world });
  const summary: unknown[] = [];
  for (const maxNodes of [1, 7, 40, 100, 1000]) {
    const { pages: all, last } = pages((previous) => ({
      world,
      previous,
      limits: { maxNodes },
    }));
    for (const [i, page] of all.entries()) {
      expect(page.inspected).toBeLessThanOrEqual(maxNodes);
      if (i < all.length - 1) {
        expect(page.graph.coverage).toBe("partial");
        expect(page.graph.cursor?.revision).toBe(world.revision);
      }
    }
    expect(last.graph.cursor).toBeUndefined();
    expect(json(last.graph)).toBe(json(full.graph));
    summary.push({ maxNodes, pages: all.length });
  }
  record(summary);
});

check("GQ02 paging does not depend on object identity of the world or previous graph", () => {
  const world = chain(60);
  const shared = pages((previous) => ({ world, previous, limits: { maxNodes: 13 } }));
  const copies = pages((previous) => ({
    world: structuredClone(world),
    previous: previous && (JSON.parse(json(previous)) as Graph),
    limits: { maxNodes: 13 },
  }));
  expect(copies.pages.length).toBe(shared.pages.length);
  for (const [i, page] of shared.pages.entries()) {
    expect(json(copies.pages[i])).toBe(json(page));
  }
});

check("GQ03 reconcileGraph never mutates the world, previous graph or changes", () => {
  const world = chain(40);
  const changes = { forgotten: ["notes"], revoked: ["rules"] };
  const first = reconcileGraph({ world, limits: { maxNodes: 25 }, changes });
  const next = chain(40, "2");
  next.claims[3] = { ...next.claims[3]!, value: bool(false) };
  const inputs = [
    { world, previous: first.graph, limits: { maxNodes: 25 }, changes },
    { world: next, previous: first.graph, changes },
    { world: next, previous: first.graph, limits: { maxNodes: 9 } },
  ];
  for (const input of inputs) {
    const before = json(input);
    reconcileGraph(input);
    expect(json(input)).toBe(before);
  }
});

check("GQ04 a new revision with unchanged content reports no change", () => {
  const first = reconcileGraph({ world: chain(70) });
  const again = reconcileGraph({ world: chain(70, "2"), previous: first.graph });
  const fresh = reconcileGraph({ world: chain(70, "2") });
  expect(again.changes).toEqual({
    discovered: [],
    settled: [],
    reopened: [],
    changed: [],
    removed: [],
    affected: [],
  });
  expect(json(again.graph)).toBe(json(fresh.graph));
  expect(again.inspected).toBe(fresh.inspected);
});

check("GQ05 a revised claim changes one node, keeps history and affects its dependents", () => {
  const first = reconcileGraph({ world: chain(70) });
  const world = chain(70, "2");
  world.claims[5] = { ...world.claims[5]!, value: bool(false), observedAt: 11 };
  const next = reconcileGraph({ world, previous: first.graph });
  const fresh = reconcileGraph({ world });
  const target = propositionId(scope, available("n5"));
  const dependent = propositionId(scope, {
    subject: "n4",
    predicate: "depends_on",
    object: "n5",
    kind: "boolean",
    period: "T",
  });
  expect(next.changes.changed).toEqual([target]);
  expect(next.changes.discovered).toEqual([]);
  expect(next.changes.removed).toEqual([]);
  expect(next.changes.affected).toContain(target);
  expect(next.changes.affected).toContain(dependent);
  const node = next.graph.nodes.find((n) => n.id === target)!;
  expect(node.answers).toEqual([bool(false)]);
  expect(node.history.length).toBe(1);
  // Everything except that node's history is what a run without previous computes.
  const stripped = (g: Graph) =>
    json({
      ...g,
      nodes: g.nodes.map((n) => (n.id === target ? { ...n, history: [] } : n)),
    });
  expect(stripped(next.graph)).toBe(stripped(fresh.graph));
});

check("GQ06 forgetting a source between pages removes it from the resumed graph", () => {
  const world = chain(50);
  const first = reconcileGraph({ world, limits: { maxNodes: 30 } });
  expect(first.graph.cursor).toBeDefined();
  const next = reconcileGraph({
    world,
    previous: first.graph,
    limits: { maxNodes: 30 },
    changes: { forgotten: ["desk"] },
  });
  expect(next.graph.blocked).toEqual(["desk"]);
  expect(next.graph.sources.map((s) => s.id)).toEqual(["plan"]);
  expect(next.changes.removed).toEqual([]);
  for (const node of next.graph.nodes) {
    expect(node.evidence.some((c) => c.source.id === "desk")).toBeFalse();
    expect(node.basis.some((r) => r.id === "desk")).toBeFalse();
  }
  // A resumed run must also agree with a run that never saw the earlier page.
  const direct = reconcileGraph({
    world,
    limits: { maxNodes: 30 },
    changes: { forgotten: ["desk"] },
  });
  expect(json(next.graph.nodes.map((n) => n.id))).toBe(
    json(direct.graph.nodes.map((n) => n.id)),
  );
});

check("GQ07 canonical ignores key order and matches the replacer-based definition", () => {
  const reference = (value: unknown) =>
    JSON.stringify(value, (_, item) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((k) => [k, item[k]]),
          )
        : item,
    );
  const samples: unknown[] = [
    { b: 1, a: { d: [1, { z: 1, y: undefined }], c: null } },
    { 10: "x", 2: "y", b: "z", a: 1 },
    { when: new Date(0), nested: { toJSON: () => ({ q: 1 }) } },
    [undefined, () => 1, Symbol("s"), NaN, -0, 1e21, 'é "\n'],
    Object.fromEntries([
      ["__proto__", { a: 1 }],
      ["b", 2],
    ]),
    { "": 1, " ": 2, a: { "": [] } },
    "text",
    7,
    null,
    true,
  ];
  for (const sample of samples) expect(canonical(sample)).toBe(reference(sample));
  expect(canonical({ a: 1, b: { c: 2, d: 3 } })).toBe(canonical({ b: { d: 3, c: 2 }, a: 1 }));
  expect(() => canonical({ big: 1n })).toThrow(TypeError);
});

check("GQ08 paging cost stays proportional to the world, not to the accumulated graph", () => {
  const world = chain(1200);
  const timed = <T>(run: () => T) => {
    const start = cpu();
    const result = run();
    return [cpu() - start, result] as const;
  };
  const full = Math.min(...[0, 1, 2].map(() => timed(() => reconcileGraph({ world }))[0]));
  const [paged, run] = timed(() =>
    pages((previous) => ({ world, previous, limits: { maxNodes: 150 } })),
  );
  expect(run.pages.length).toBeGreaterThan(8);
  // Every page revisits the world once, so ~1x full per page is expected. A cost that
  // also grows with the resumed graph (as in the quadratic version) lands far above this.
  expect(paged).toBeLessThan(run.pages.length * full * 2.5 + 100);
  // Passing the previous graph must not be much slower than running without it.
  const next = chain(1200, "2");
  const without = Math.min(
    ...[0, 1, 2].map(() => timed(() => reconcileGraph({ world: next }))[0]),
  );
  const withPrevious = Math.min(
    ...[0, 1, 2].map(
      () => timed(() => reconcileGraph({ world: next, previous: run.last.graph }))[0],
    ),
  );
  expect(withPrevious).toBeLessThan(without * 2.5 + 50);
  record({ pages: run.pages.length, full, paged, without, withPrevious });
});
