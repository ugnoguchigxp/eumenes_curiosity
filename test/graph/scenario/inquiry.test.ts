import { expect } from "bun:test";
import { check, record } from "../../support/evidence.js";
import {
  world,
  room,
  network,
  approval,
  manager,
  method,
  entity,
  claim,
  bool,
  ref,
  scope,
  pick,
  graph,
  policy,
} from "../../fixtures/graph.js";
import { withGraphHost } from "../integration/harness.js";
import {
  inspectGraph,
  selectInquiry,
  propositionId,
  measurementGraph,
  type Target,
} from "eumenes-curiosity/graph";
import { resolve } from "eumenes-curiosity";
import { fixture, arrival } from "../../fixtures/trace.js";
check("GE01 one autonomous inquiry changes two judgments but never proves sufficiency", () => {
  for (const open of [false, true])
    withGraphHost((h) => {
      expect(h.view().unresolved).toHaveLength(2);
      h.start("first", claim(room, bool(open)));
      expect(h.recover()).toBe("adopted");
      const g = h.view();
      expect(g.unresolved).toEqual([propositionId(scope, network)]);
      expect(
        g.links.filter((l) => l.to === propositionId(scope, room)).map((l) => l.state),
      ).toEqual([open ? "satisfied" : "violated", open ? "satisfied" : "violated"]);
      expect(g.nodes.some((n) => n.target.predicate === "approved")).toBeFalse();
      expect(selectInquiry(g, policy).candidate).toBeUndefined();
      expect(h.read().reads).toBe(1);
    });
});
check(
  "GE02 a newly adopted rule exposes an unknown and a previously unseen prerequisite",
  () => {
    withGraphHost((h) => {
      h.start("first", claim(room, bool(true)));
      h.recover();
      expect(h.view().nodes.some((n) => n.target.predicate === manager.predicate)).toBeFalse();
      h.change((w) => {
        w.edges.push({
          ...ref("permission-rule"),
          source: ref("rules"),
          from: "meeting",
          relation: "depends_on",
          to: "permit",
          condition: { target: room, equals: bool(true) },
          requires: [{ target: approval, equals: bool(true) }],
        });
        w.methods.push(
          { ...method(approval, "register"), inputs: [manager] },
          method(manager, "directory"),
        );
      });
      const g = h.view();
      expect(g.unresolved).toHaveLength(3);
      expect(g.links).toContainEqual(
        expect.objectContaining({
          kind: "input",
          from: propositionId(scope, approval),
          to: propositionId(scope, manager),
        }),
      );
      expect(pick(g).target).toEqual(manager);
      h.start("first", claim(manager, entity("A")));
      expect(h.read().reads).toBe(1);
      h.start("second", claim(manager, entity("A")));
      h.recover();
      h.reopen();
      expect(pick(h.view()).target).toEqual(approval);
      h.start("third", claim(approval, bool(true)));
      h.recover();
      expect(h.view().unresolved).toEqual([propositionId(scope, network)]);
      expect(h.read()).toMatchObject({ reads: 3, adoptions: 3 });
    });
  },
);
check("GE03 same or independent source without a registered goal", () => {
  for (const shared of [true, false]) {
    const w = world();
    const anchor: Target = { subject: "article-A", predicate: "cites", kind: "entity" };
    const target: Target = { subject: "article-B", predicate: "cites", kind: "entity" };
    w.edges = [];
    w.claims = [claim(anchor, entity("origin-1"), "notes")];
    w.proposals = [{ anchor, basis: [ref("notes")], target, assumption: entity("origin-1") }];
    w.methods = [method(target)];
    const initial = graph(w);
    expect(pick(initial)).toMatchObject({ target, impact: 0 });
    withGraphHost((h) => {
      h.start("autonomous", claim(target, entity(shared ? "origin-1" : "origin-2")));
      h.recover();
      const g = h.view(),
        v = inspectGraph(g, { entity: "article-A" });
      expect(v.nodes).toHaveLength(2);
      expect(v.nodes.every((n) => n.status === "settled")).toBeTrue();
      const roots = new Set(
        v.nodes.flatMap((n) =>
          n.answers.map((a) => (a.kind === "entity" ? a.entityId : undefined)),
        ),
      );
      expect(roots.size).toBe(shared ? 1 : 2);
      expect(v.links.some((l) => l.kind === "requires")).toBeFalse();
      expect(v.links.find((l) => l.kind === "assumes")?.state).toBe(
        shared ? "satisfied" : "violated",
      );
      expect(g.unresolved).toHaveLength(0);
    }, w);
  }
});
check(
  "GE04 measurement adapter follows verified splits and corrects without another lookup",
  () => {
    for (const value of [1100, 1750]) {
      const i = fixture(),
        first = measurementGraph(i);
      const e = first.evaluation;
      if (e.status !== "candidate") throw Error("missing measurement");
      const original = first.graph.unresolved[0]!;
      const found = arrival(i, value);
      const proposal = resolve({
        candidate: e.candidate,
        current: i,
        limits: i.limits,
        result: {
          operationKey: e.candidate.operationKey,
          method: e.candidate.method,
          status: "found",
          observation: found,
        },
      });
      if (proposal.status !== "proposed") throw Error("measurement rejected");
      i.snapshot.observations.push(proposal.observation);
      i.previous = proposal.next.state;
      const after = measurementGraph(i, first.graph);
      const assertSplit = (update: typeof after, early: boolean) => {
        const { graph: g, evaluation } = update;
        expect(evaluation.state.values.map((v) => v.value)).toEqual(
          early ? [1000, 200, 800] : [1000, 850, 150],
        );
        expect(g.unresolved).toHaveLength(1);
        const next = g.nodes.find((n) => n.id === g.unresolved[0])!;
        expect(JSON.parse(next.target.predicate)[0]).toBe(early ? "receive" : "send");
        expect(g.links).toContainEqual({
          from: next.id,
          to: original,
          kind: "derived",
          state: "satisfied",
        });
        expect(g.nodes.find((n) => n.id === original)!.status).toBe("settled");
        record({
          event: next.target.predicate,
          changes: update.changes,
          values: evaluation.state.values.map((v) => v.value),
        });
      };
      assertSplit(after, value === 1100);
      if (value === 1100) {
        const corrected = arrival(i, 1750);
        corrected.source = ref("log", "2");
        i.snapshot.observations[5] = corrected;
        i.snapshot.sources.find((s) => s.id === "log")!.version = "2";
        i.changes = { changed: ["log"] };
        const next = measurementGraph(i, after.graph);
        assertSplit(next, false);
        expect(next.changes.removed).toContain(after.graph.unresolved[0]!);
      }
    }
  },
);
