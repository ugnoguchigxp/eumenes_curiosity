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
  compileGraph,
  createCatalog,
  inspectGraph,
  measurementGraph,
  propositionId,
  reconcileIncremental,
  reconcilePartitioned,
  selectInquiry,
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

import { slowest, text, traceWorld } from "../../fixtures/forecasts.js";
check(
  "GE05 unexpected evidence drives one independent check on a later idle turn across restarts",
  () => {
    for (const outcome of ["server", "client", "transport"])
      withGraphHost((h) => {
        h.start("first", claim(slowest, text(outcome)));
        expect(h.recover()).toBe("adopted");
        h.reopen();
        const g = h.view();
        const needsCheck = outcome === "transport";
        expect(g.nodes.find((n) => n.id === propositionId(scope, slowest))!.status).toBe(
          "settled",
        );
        expect(selectInquiry(g, policy).candidate?.method.sourceId).toBe(
          needsCheck ? "test" : undefined,
        );
        h.start("first", claim(slowest, text(outcome), "test"));
        expect(h.read().reads).toBe(1);
        h.start("second", claim(slowest, text(outcome), "test"));
        expect(h.recover()).toBe(needsCheck ? "adopted" : "closed");
        h.reopen();
        if (needsCheck)
          expect(h.view().assessments![0]!.observations[0]!.verification).toBe("corroborated");
        h.start("third", claim(slowest, text(outcome), "test"));
        expect(h.read().reads).toBe(needsCheck ? 2 : 1);
        record(h.view().assessments);
      }, traceWorld());
  },
);
check(
  "GE06 a missing method keeps the question; withdrawal erases dependent reports and explanations",
  () => {
    const w = traceWorld();
    w.methods = w.methods.slice(0, 1);
    withGraphHost((h) => {
      h.start("one", claim(slowest, text("transport")));
      h.recover();
      const id = propositionId(scope, slowest);
      expect(selectInquiry(h.view(), policy).held).toContainEqual({ id, reason: "no_method" });
      h.change((w) => w.methods.push(method(slowest, "independent", "test")));
      h.update((s) => s.reports.push({ id: "review", dependsOn: id }));
      h.start("two", claim(slowest, text("transport"), "test"));
      h.change(() => {}, { forgotten: ["notes"] });
      h.reopen();
      expect(h.read().reports).toHaveLength(0);
      expect(h.recover()).toBe("closed");
      expect(h.view().assessments).toBeUndefined();
      expect(h.read().adoptions).toBe(1);
    }, w);
  },
);

import { forecast } from "../../fixtures/forecasts.js";
check(
  "GE07 a corroborated exception changes the next investigation without deciding its outcome",
  () => {
    const w = traceWorld();
    w.proposals![0]!.learningKey = "same-audio-configuration";
    w.claims.push(claim(slowest, text("transport")), claim(slowest, text("transport"), "test"));
    const later = { ...slowest, period: "trace-2" };
    const next = {
      ...forecast(later, [text("server"), text("server")], "new-trace"),
      recordedAt: 12,
      learningKey: "same-audio-configuration",
    };
    w.proposals!.push(next);
    const g = graph(w);
    const c = pick(g);
    expect(c.target).toEqual(later);
    expect(c.precedents![0]!.observed).toEqual(text("transport"));
    expect(g.nodes.find((n) => n.id === c.questionId)!.answers).toHaveLength(0);
    const changed = graph(
      {
        ...w,
        revision: "next",
        claims: [...w.claims, { ...claim(later, text("server")), observedAt: 18 }],
      },
      g,
    );
    expect(changed.nodes.find((n) => n.id === c.questionId)!.answers).toEqual([text("server")]);
    expect(selectInquiry(changed, policy).candidate).toBeUndefined();
    for (const change of [
      { learningKey: "other" },
      { recordedAt: 8 },
      { target: { ...later, condition: "other" } },
    ]) {
      const alternate = graph({ ...w, proposals: [w.proposals![0]!, { ...next, ...change }] });
      expect(selectInquiry(alternate, policy).candidate).toBeUndefined();
    }
    const gone = graph({ ...w, revision: "erase" }, g, { changes: { forgotten: ["test"] } });
    expect(gone.nodes.find((n) => n.id === c.questionId)!.precedents).toBeUndefined();
  },
);

check(
  "GE08 an unanswered question survives repeated higher impact choices and a restart",
  () => {
    const w = traceWorld();
    const urgent = Array.from({ length: 4 }, (_, i) => ({ ...room, subject: "venue-" + i }));
    for (const t of urgent) {
      w.edges.push({
        ...ref("need-" + t.subject),
        from: "event",
        relation: "depends_on",
        to: t.subject,
        period: t.period,
        impact: 5,
        source: ref("plan"),
      });
      w.methods.push(method(t, "read-" + t.subject));
    }
    withGraphHost((h) => {
      const id = propositionId(scope, slowest);
      let waiting = 0;
      for (const [i, t] of urgent.entries()) {
        const selection = selectInquiry(h.view(), policy);
        expect(selection.held).toContainEqual({ id, reason: "lower_priority" });
        expect(selection.candidate?.target).toEqual(t);
        waiting++;
        h.start("practical-" + i, claim(t, bool(true)));
        expect(h.recover()).toBe("adopted");
      }
      h.reopen();
      expect(pick(h.view()).target).toEqual(slowest);
      h.start("free", claim(slowest, text("transport")));
      expect(h.recover()).toBe("adopted");
      const review = h.view();
      expect(review.assessments![0]!.status).toBe("unexplained");
      expect(pick(review).method.sourceId).toBe("test");
      record({ waiting, reads: h.read().reads, review: review.assessments });
    }, w);
  },
);

check(
  "GE09 transient outage suppresses retries until retryAfter or recovered across restarts while absent persists",
  () => {
    withGraphHost((h) => {
      h.start("t1", { failed: "unavailable", retryAfter: 30 });
      expect(h.recover()).toBe("rejected");
      h.reopen();
      // Still at asOf=20 (< 30): inquiry stays suppressed as unavailable.
      expect(selectInquiry(h.view(), policy).held).toContainEqual({
        id: propositionId(scope, room),
        reason: "unavailable",
      });
      // Advance clock to asOf=30 and reopen: transient outage clears and succeeds.
      h.change((w) => {
        w.asOf = 30;
      });
      h.reopen();
      expect(pick(h.view()).target).toEqual(room);
      h.start("t2", claim(room, bool(true)));
      expect(h.recover()).toBe("adopted");

      // Next inquiry (network, no method yet -> add method) fails with absent: stays blocked even after recovered.
      h.change((w) => {
        w.methods.push(method(network, "net-read", "notes"));
      });
      h.start("t3", { failed: "absent" });
      expect(h.recover()).toBe("rejected");
      h.change(() => {}, { recovered: ["notes"] });
      expect(selectInquiry(h.view(), policy).candidate).toBeUndefined();
      expect(selectInquiry(h.view(), policy).held).toContainEqual({
        id: propositionId(scope, network),
        reason: "absent",
      });
      record({ reads: h.read().reads, adoptions: h.read().adoptions });
    });
  },
);

check(
  "GE10 epistemic focus prevents starvation under high-impact stream and triggers cross-domain analogy inquiry",
  () => {
    const w = traceWorld();
    // Domain A corroborated anomaly with analogyKey.
    w.proposals![0]!.analogyKey = "bottleneck_stage";
    w.claims.push(claim(slowest, text("transport")), claim(slowest, text("transport"), "test"));
    // High-impact urgent operational inquiries.
    for (let i = 0; i < 3; i++) {
      const t = { ...room, subject: "urgent-" + i };
      w.edges.push({
        ...ref("need-" + t.subject),
        from: "ops",
        relation: "depends_on",
        to: t.subject,
        period: t.period,
        impact: 10,
        source: ref("plan"),
      });
      w.methods.push(method(t, "read-" + t.subject));
    }
    // Domain B target sharing analogyKey, with zero operational impact.
    const dbAnchor: Target = { subject: "db", predicate: "sampled", kind: "boolean", period: "q1" };
    const dbSlowest: Target = { subject: "db", predicate: "bottleneck", kind: "string", period: "q1" };
    w.claims.push(claim(dbAnchor, bool(true), "notes"));
    w.proposals!.push({
      anchor: dbAnchor,
      basis: [ref("notes")],
      caseRef: ref("db-case"),
      recordedAt: 15,
      analogyKey: "bottleneck_stage",
      target: dbSlowest,
      alternatives: [
        { id: "d0", prediction: text("cpu"), decision: "scale-cpu" },
        { id: "d1", prediction: text("cpu"), decision: "tune-cpu" },
      ],
    });
    w.methods.push(method(dbSlowest, "probe-db"));

    withGraphHost((h) => {
      const g = h.view();
      // Default selection picks high-impact urgent-0.
      expect(selectInquiry(g, policy).candidate?.target.subject).toBe("urgent-0");
      // Host grants one epistemic slot: selects zero-impact cross-domain dbSlowest immediately.
      const epi = selectInquiry(g, { ...policy, focus: "epistemic" });
      expect(epi.candidate?.target).toEqual(dbSlowest);
      expect(epi.candidate?.reasons).toContain("cross_domain_analogy");
      h.start("epistemic-slot", claim(dbSlowest, text("transport")), { focus: "epistemic" });
      expect(h.recover()).toBe("adopted");
      expect(h.view().nodes.find((n) => n.target.subject === "db" && n.target.predicate === "bottleneck")?.answers).toEqual([
        text("transport"),
      ]);
      record({ adoptions: h.read().adoptions });
    }, w);
  },
);

check(
  "GE11 catalog grounding, partitioned selection, compiled session, ledger and incremental reconcile compose across restarts",
  () => {
    const catalog = createCatalog({
      predicates: [{ predicate: "available", kind: "boolean", aliases: ["空き状況"] }],
      entities: { room: ["会議室"] },
    });
    const anchor: Target = { subject: "meeting", predicate: "scheduled", kind: "boolean" };
    const grounded = catalog.groundProposal({
      anchor,
      basis: [ref("notes")],
      subject: "会議室",
      predicate: "空き状況",
      period: "T",
      assumption: bool(true),
    });
    if (grounded.status !== "grounded") throw Error("expected grounded");

    const wPart = world();
    wPart.coverage = "partial";
    const wActive = world();
    wActive.claims.push(claim(anchor, bool(true), "notes"));
    wActive.proposals = [grounded.proposal];

    const partitioned = reconcilePartitioned([
      { partitionId: "incomplete-other", world: wPart },
      { partitionId: "active-room", world: wActive },
    ]);
    expect(partitioned.completePartitions).toEqual(["active-room"]);
    const selected = partitioned.select(policy);
    expect(selected.partitionId).toBe("active-room");
    const candidate = selected.selection.candidate!;
    expect(candidate.target).toEqual(room);

    const compiled = compileGraph(partitioned.partitions["active-room"]!.graph);
    expect(compiled.select({ ...policy, ledger: { pending: [candidate.operationKey] } }).candidate).toBeUndefined();
    const reviewed = compiled.review({
      candidate,
      policy: { ...policy, ledger: { pending: [candidate.operationKey] } },
      result: {
        status: "found",
        scope,
        method: candidate.method,
        operationKey: candidate.operationKey,
        claim: claim(room, bool(true)),
      },
    });
    if (reviewed.status !== "proposed") throw Error("expected proposed");

    const wNext = {
      ...wActive,
      revision: "2",
      claims: [...wActive.claims, reviewed.claim],
    };
    const inc = reconcileIncremental({
      world: wNext,
      previous: compiled.graph,
      changedPropositions: [candidate.questionId],
    });
    expect(inc.mode).toBe("incremental");
    expect(inc.graph.nodes.find((n) => n.id === candidate.questionId)?.status).toBe("settled");

    // Host persistence roundtrip with InquiryLedger.
    withGraphHost((h) => {
      h.start("idle-1", reviewed.claim, { ledger: { completed: [] } });
      expect(h.recover()).toBe("adopted");
      h.reopen();
      expect(h.view().nodes.find((n) => n.id === candidate.questionId)?.status).toBe("settled");
      record({ adoptions: h.read().adoptions });
    }, wActive);
  },
);
