import {
  reconcileGraph,
  selectInquiry,
  reviewEvidence,
  type Graph,
  type World,
  type Policy,
} from "eumenes-curiosity/graph";
import { bool, claim, method, policy } from "./graph.js";
import { forecast, slowest, traceWorld } from "./forecasts.js";

export function* matrices(seed: number, count: number) {
  let x = seed | 0;
  if (!x) throw Error("invalid seed");
  for (let n = 0; n < count;) {
    const rows = new Set<number>();
    while (rows.size < 8) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      rows.add((x >>> 0) % 32);
    }
    const tests = Array.from({ length: 5 }, (_, i) => [...rows].map((v) => !!(v & (1 << i))));
    const columns = tests.map((t) => t.reduce((v, b) => 2 * v + Number(b), 0));
    if (
      columns.includes(0) ||
      columns.includes(255) ||
      new Set(columns.map((c) => Math.min(c, 255 - c))).size !== 5
    )
      continue;
    n++;
    yield tests;
  }
}

export function experiment(
  seed: number,
  count: number,
  budget: number,
  mode: "original" | "eliminate" | "balance" | "deadline",
  pool?: number,
) {
  const totals = { tested: 0, identified: 0, remaining: 0, reads: 0 };
  const histories: number[][] = [];
  for (const matrix of matrices(seed, count)) {
    const cases = Array.from({ length: 8 }, () => [8]);
    histories.push(...cases);
    const w = traceWorld();
    const tests = matrix.map((col, i) =>
      forecast(
        { ...slowest, kind: "boolean", predicate: String.fromCharCode(65 + i) },
        col.map(bool),
      ),
    );
    w.proposals = tests;
    if (mode === "original") for (const p of tests) delete p.caseRef;
    w.methods = tests.map((p) => method(p.target, p.target.predicate));
    const strategy: Policy["strategy"] =
      mode === "original" || mode === "eliminate" ? "legacy" : mode;
    // Shared prefixes are identical for all possible hidden answers. Only
    // the fixture owner sees the hidden subset, never the code being ranked.
    function visit(world: World, previous: Graph | undefined, hidden: number[], left: number) {
      if (!left || hidden.length === 1) {
        totals.tested += hidden.length;
        totals.identified += Number(hidden.length === 1);
        totals.remaining += hidden.length ** 2;
        return;
      }
      const { graph } = reconcileGraph({ world, previous });
      const limits = { ...policy, strategy, remainingChecks: left };
      const c = selectInquiry(graph, limits).candidate;
      if (!c) throw Error("lost distinguishing observation");
      const column = matrix[c.target.predicate.charCodeAt(0) - 65]!;
      totals.reads += hidden.length;
      for (const value of [false, true]) {
        const remaining = hidden.filter((i) => column[i] === value);
        if (!remaining.length) continue;
        for (const id of remaining) cases[id]!.push(remaining.length);
        const response = reviewEvidence({
          graph,
          candidate: c,
          policy: limits,
          result: {
            status: "found",
            operationKey: c.operationKey,
            method: c.method,
            scope: world.scope,
            claim: claim(c.target, bool(value)),
          },
        });
        if (response.status !== "proposed") throw Error(response.reason);
        visit(
          {
            ...world,
            revision: world.revision + "+",
            claims: [...world.claims, response.claim],
          },
          graph,
          remaining,
          left - 1,
        );
      }
    }
    visit(w, undefined, [0, 1, 2, 3, 4, 5, 6, 7], budget);
  }
  if (pool === undefined) return totals;
  // Replay a fixed round-robin allocation. A finished case surrenders its
  // next turn. Nothing about future outcomes is exposed to the scheduler.
  const sizes = histories.map(() => 8);
  let reads = 0;
  for (let turn = 1; turn <= budget; turn++)
    for (const [i, h] of histories.entries()) {
      if (reads >= pool || sizes[i] === 1) continue;
      sizes[i] = h[turn]!;
      reads++;
    }
  return {
    tested: sizes.length,
    identified: sizes.filter((n) => n === 1).length,
    remaining: sizes.reduce((a, b) => a + b, 0),
    reads,
  };
}
