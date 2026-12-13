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
  reviewEvidence,
  selectInquiry,
  type Graph,
  type Inquiry,
  type Policy,
  type Target,
} from "eumenes-curiosity/graph";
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
