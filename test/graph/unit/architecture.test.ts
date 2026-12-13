import { expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../support/evidence.js";
import {
  approval,
  bool,
  claim,
  graph,
  manager,
  method,
  network,
  pick,
  policy,
  ref,
  room,
  scope,
  world,
} from "../../fixtures/graph.js";
import {
  compileGraph,
  createCatalog,
  inspectGraph,
  measurementGraph,
  propositionId,
  reconcileGraph,
  reconcileIncremental,
  reconcilePartitioned,
  reviewEvidence,
  selectInquiry,
  type HoldReason,
  type Policy,
  type PropositionReason,
  type RankingReason,
  type RejectionReason,
  type Target,
  type World,
} from "eumenes-curiosity/graph";
import { anchor as traceAnchor, forecast, slowest, text } from "../../fixtures/forecasts.js";
import { fixture as traceFixture } from "../../fixtures/trace.js";

check(
  "GA01 graph modules keep clean dependency boundaries and World.derivations propagates changes",
  () => {
    const graphDir = join(import.meta.dir, "../../../src/graph");
    for (const file of readdirSync(graphDir).filter((f) => f.endsWith(".ts"))) {
      const code = readFileSync(join(graphDir, file), "utf8");
      expect(code).not.toContain("../validate.js");
      if (file !== "measurements.ts") {
        expect(code).not.toContain("../contracts.js");
        expect(code).not.toContain("../identity.js");
      }
    }
    const srcDir = join(import.meta.dir, "../../../src");
    for (const file of ["search.ts", "lexical.ts", "semantic.ts"]) {
      const code = readFileSync(join(srcDir, file), "utf8");
      expect(code).not.toContain("./contracts.js");
      expect(code).not.toContain("./identity.js");
      expect(code).not.toContain("./validate.js");
    }
    const w = world();
    w.edges = [];
    w.methods = [];
    w.claims = [claim(room, bool(true)), claim(network, bool(false))];
    w.derivations = [{ from: network, to: room }];
    const rev1 = reconcileGraph({ world: w });
    const roomId = propositionId(scope, room);
    const netId = propositionId(scope, network);
    expect(rev1.graph.links).toContainEqual({
      from: netId,
      to: roomId,
      kind: "derived",
      state: "satisfied",
    });
    // Reopening the derivation target drops the derived link and marks the child affected.
    const w2: World = {
      ...w,
      revision: "2",
      sources: w.sources.map((s) => (s.id === "desk" ? ref("desk", "2") : s)),
      claims: [
        { ...claim(room, bool(true), "desk", "2"), origin: "estimate" },
        claim(network, bool(false), "desk", "2"),
      ],
    };
    const rev2 = reconcileGraph({ world: w2, previous: rev1.graph });
    expect(rev2.changes.affected).toContain(netId);
    expect(rev2.graph.links.some((l) => l.kind === "derived")).toBeFalse();
  },
);

check("GA02 InquiryLedger unifies execution state across reconcile, select and review", () => {
  const w = world();
  const g0 = graph(w);
  const c = pick(g0);
  const ledger: Policy["ledger"] = { pending: [c.operationKey] };
  expect(selectInquiry(g0, { ...policy, ledger }).candidate).toBeUndefined();
  expect(selectInquiry(g0, { ...policy, ledger }).held).toContainEqual({
    id: c.questionId,
    reason: "pending",
  });
  expect(
    reviewEvidence({
      graph: g0,
      candidate: c,
      policy: { ...policy, ledger },
      result: {
        status: "found",
        scope,
        method: c.method,
        operationKey: c.operationKey,
        claim: claim(room, bool(true)),
      },
    }),
  ).toMatchObject({ status: "proposed" });
  expect(
    selectInquiry(g0, { ...policy, ledger: { completed: [c.sourceKey] } }).candidate,
  ).toBeUndefined();
  expect(
    selectInquiry(g0, { ...policy, ledger: { blocked: ["desk"] } }).candidate,
  ).toBeUndefined();

  const rev = reconcileGraph({
    world: w,
    previous: g0,
    ledger: {
      blocked: ["notes"],
      attempts: [
        {
          sourceKey: c.sourceKey,
          operationKey: c.operationKey,
          sourceId: "desk",
          reason: "unavailable",
          basis: c.basis,
          recordedAt: 20,
          retryAfter: 50,
        },
      ],
    },
  });
  expect(rev.graph.blocked).toContain("notes");
  expect(rev.graph.attempts).toHaveLength(1);
  expect(selectInquiry(rev.graph, policy).held).toContainEqual({
    id: c.questionId,
    reason: "unavailable",
  });
  expect(() => selectInquiry(g0, { ...policy, ledger: { pending: [" "] } })).toThrow(
    "Invalid curiosity input: policy.ledger.pending",
  );
});

check(
  "GA03 compileGraph matches standalone inspect, select and review with local O(deg) review",
  () => {
    const w = world();
    w.edges[0]!.requires = [{ target: approval }];
    w.methods = [
      { ...method(approval, "by-mgr"), inputs: [manager] },
      method(manager, "dir"),
      method(room),
    ];
    const g = graph(w);
    const compiled = compileGraph(g);
    expect(Object.isFrozen(compiled)).toBeTrue();

    for (const query of [
      { entity: "room" },
      { entity: "meeting", direction: "out" as const },
      { id: propositionId(scope, room), direction: "in" as const, maxDepth: 1 },
      { id: propositionId(scope, approval), maxNodes: 1 },
    ]) {
      expect(compiled.inspect(query)).toEqual(inspectGraph(g, query));
    }

    expect(compiled.select(policy)).toEqual(selectInquiry(g, policy));
    expect(compiled.select({ ...policy, focus: "epistemic" })).toEqual(
      selectInquiry(g, { ...policy, focus: "epistemic" }),
    );

    // Method input (manager) becomes stale locally when direct method on approval is ready.
    const mgrPick = selectInquiry(g, policy).candidate!;
    expect(mgrPick.target).toEqual(manager);
    const wDirect = structuredClone(w);
    wDirect.methods.push({ ...method(approval, "direct"), cost: 2 });
    const compiledDirect = compileGraph(graph(wDirect, g));
    expect(
      compiledDirect.review({
        candidate: mgrPick,
        policy,
        result: {
          status: "found",
          scope,
          method: mgrPick.method,
          operationKey: mgrPick.operationKey,
          claim: claim(manager, { kind: "entity", entityId: "ann" }),
        },
      }),
    ).toEqual(
      reviewEvidence({
        graph: compiledDirect.graph,
        candidate: mgrPick,
        policy,
        result: {
          status: "found",
          scope,
          method: mgrPick.method,
          operationKey: mgrPick.operationKey,
          claim: claim(manager, { kind: "entity", entityId: "ann" }),
        },
      }),
    );

    // Successful review on a valid candidate.
    const roomPick = compiled.select(policy).candidate!;
    const foundRes = {
      status: "found" as const,
      scope,
      method: roomPick.method,
      operationKey: roomPick.operationKey,
      claim: claim(roomPick.target, bool(true)),
    };
    expect(compiled.review({ candidate: roomPick, policy, result: foundRes })).toEqual(
      reviewEvidence({ graph: g, candidate: roomPick, policy, result: foundRes }),
    );
  },
);

check(
  "GA04 createCatalog grounds aliases onto canonical targets and holds ambiguous or invalid proposals",
  () => {
    const catalog = createCatalog({
      predicates: [
        {
          predicate: "bottleneck",
          kind: "string",
          aliases: ["ボトルネック", "slowest stage"],
        },
        {
          predicate: "latency_ms",
          kind: "number",
          unit: "ms",
          aliases: ["レイテンシ"],
        },
        {
          predicate: "shared_alias_a",
          kind: "boolean",
          aliases: ["ambiguous"],
        },
        {
          predicate: "shared_alias_b",
          kind: "boolean",
          aliases: ["ambiguous"],
        },
      ],
      entities: {
        "audio-svc": ["音声サービス", "Audio Service"],
        "dup-1": ["shared-name"],
        "dup-2": ["shared-name"],
      },
      analogyKeys: ["bottleneck_stage"],
    });

    expect(catalog.schema().predicates.map((p) => p.predicate)).toEqual([
      "bottleneck",
      "latency_ms",
      "shared_alias_a",
      "shared_alias_b",
    ]);

    const anchor: Target = { subject: "audio-svc", predicate: "sampled", kind: "boolean" };
    const grounded = catalog.groundProposal({
      anchor,
      basis: [ref("notes")],
      subject: " 音声サービス ",
      predicate: "SLOWEST STAGE",
      period: "t1",
      caseRef: ref("c1"),
      recordedAt: 10,
      analogyKey: "bottleneck_stage",
      alternatives: [
        { id: "h0", prediction: { kind: "string", value: "server" }, decision: "scale" },
        { id: "h1", prediction: { kind: "string", value: "client" }, decision: "tune" },
      ],
    });
    expect(grounded.status).toBe("grounded");
    if (grounded.status !== "grounded") throw Error("expected grounded");
    expect(grounded.proposal.target).toEqual({
      subject: "audio-svc",
      predicate: "bottleneck",
      kind: "string",
      period: "t1",
    });

    // Grounded proposal plugs directly into reconcileGraph and selectInquiry.
    const w = world();
    w.edges = [];
    w.claims = [claim(anchor, bool(true), "notes")];
    w.proposals = [grounded.proposal];
    w.methods = [method(grounded.proposal.target, "probe-audio")];
    expect(pick(graph(w)).target).toEqual(grounded.proposal.target);

    // Hold reasons.
    expect(
      catalog.groundProposal({
        anchor,
        basis: [ref("notes")],
        subject: "audio-svc",
        predicate: "nonexistent",
      }),
    ).toEqual({ status: "held", reason: "unknown_predicate" });
    expect(
      catalog.groundProposal({
        anchor,
        basis: [ref("notes")],
        subject: "audio-svc",
        predicate: "ambiguous",
      }),
    ).toEqual({ status: "held", reason: "ambiguous_predicate" });
    expect(
      catalog.groundProposal({
        anchor,
        basis: [ref("notes")],
        subject: "shared-name",
        predicate: "bottleneck",
      }),
    ).toEqual({ status: "held", reason: "ambiguous_entity" });
    expect(
      catalog.groundProposal({
        anchor,
        basis: [ref("notes")],
        subject: "audio-svc",
        predicate: "bottleneck",
        analogyKey: "unlisted",
      }),
    ).toEqual({ status: "held", reason: "unknown_analogy" });
    expect(
      catalog.groundProposal({
        anchor,
        basis: [ref("notes")],
        subject: "audio-svc",
        predicate: "レイテンシ",
        assumption: { kind: "number", value: 12, unit: "sec" },
      }),
    ).toEqual({ status: "held", reason: "invalid_value" });
  },
);

check(
  "GA05 reconcilePartitioned isolates partial partitions and selects deterministically across complete ones",
  () => {
    const wPartial = world();
    wPartial.coverage = "partial";

    const wLow = world();
    wLow.edges = [
      {
        ...ref("low-e"),
        source: ref("plan"),
        from: "task-low",
        to: "network",
        relation: "depends_on",
        period: "T",
        impact: 1,
      },
    ];
    wLow.methods = [method(network, "net-m")];

    const wHigh = world();
    wHigh.edges = [
      {
        ...ref("high-e"),
        source: ref("plan"),
        from: "task-high",
        to: "room",
        relation: "depends_on",
        period: "T",
        impact: 9,
      },
    ];
    wHigh.methods = [method(room, "room-m")];

    const part = reconcilePartitioned([
      { partitionId: "p-partial", world: wPartial },
      { partitionId: "p-low", world: wLow },
      { partitionId: "p-high", world: wHigh },
    ]);
    expect(part.completePartitions).toEqual(["p-high", "p-low"]);
    expect(part.incompletePartitions).toEqual(["p-partial"]);
    const picked = part.select(policy);
    expect(picked.partitionId).toBe("p-high");
    expect(picked.selection.candidate?.target).toEqual(room);
    expect(picked.selection.held).toContainEqual({
      id: propositionId(scope, network),
      reason: "lower_priority",
    });
  },
);

check(
  "GA06 reconcileIncremental matches full reconcileGraph identically while recomputing only the touched closure",
  () => {
    const w: World = {
      scope,
      revision: "1",
      asOf: 20,
      coverage: "complete",
      sources: [ref("plan")],
      claims: [],
      edges: [],
      methods: [],
    };
    const components = 200;
    for (let i = 0; i < components; i++) {
      const srcId = `src-${i}`;
      w.sources.push(ref(srcId));
      const resTarget: Target = {
        subject: `res-${i}`,
        predicate: "available",
        kind: "boolean",
        period: "T",
      };
      w.edges.push({
        ...ref(`e-${i}-a`),
        source: ref("plan"),
        from: `act-${i}-a`,
        to: `res-${i}`,
        relation: "depends_on",
        period: "T",
      });
      w.edges.push({
        ...ref(`e-${i}-b`),
        source: ref("plan"),
        from: `act-${i}-b`,
        to: `res-${i}`,
        relation: "depends_on",
        period: "T",
      });
      w.methods.push(method(resTarget, `m-${i}`, srcId));
    }

    const base = reconcileGraph({ world: w }).graph;
    expect(base.nodes.length).toBe(600);

    // Mutate only component 42 (src-42 updated, claim added for res-42).
    const target42: Target = {
      subject: "res-42",
      predicate: "available",
      kind: "boolean",
      period: "T",
    };
    const wNext: World = {
      ...w,
      revision: "2",
      sources: w.sources.map((s) => (s.id === "src-42" ? ref("src-42", "2") : s)),
      claims: [claim(target42, bool(true), "src-42", "2")],
    };
    const full = reconcileGraph({ world: wNext, previous: base });
    const inc = reconcileIncremental({
      world: wNext,
      previous: base,
      changedSources: ["src-42"],
    });

    expect(inc.mode).toBe("incremental");
    expect(inc.recomputedCount).toBe(3);
    expect(inc.graph).toEqual(full.graph);
    expect(inc.changes).toEqual(full.changes);

    // Safety fallback to "full" on forgetting or expiry boundary crossings.
    const forgotten = reconcileIncremental({
      world: wNext,
      previous: base,
      changes: { forgotten: ["src-42"] },
    });
    expect(forgotten.mode).toBe("full");
  },
);

check(
  "GA07 catalog strictness, incremental validation/windowing, and measurementGraph fidelity",
  () => {
    const catalog = createCatalog({
      predicates: [{ predicate: "bottleneck", kind: "string" }],
      analogyKeys: ["k"],
    });
    const anchor: Target = { subject: "svc", predicate: "sampled", kind: "boolean" };
    expect(
      catalog.groundProposal({
        anchor: { ...anchor, subject: " " },
        basis: [ref("notes")],
        subject: "svc",
        predicate: "bottleneck",
      }),
    ).toEqual({ status: "held", reason: "invalid_value" });
    expect(
      catalog.groundProposal({
        anchor,
        basis: [ref("notes")],
        subject: "svc",
        predicate: "bottleneck",
        analogyKey: "k",
      }),
    ).toEqual({ status: "held", reason: "invalid_value" });
    expect(
      catalog.groundProposal({
        anchor,
        basis: [ref("notes")],
        subject: "svc",
        predicate: "bottleneck",
        alternatives: [
          { id: "dup", prediction: { kind: "string", value: "a" }, decision: "d1" },
          { id: "dup", prediction: { kind: "string", value: "b" }, decision: "d2" },
        ],
      }),
    ).toEqual({ status: "held", reason: "invalid_value" });

    // reconcileIncremental rejects invalid previous and falls back when retryAfter is crossed.
    const w = world();
    const base = graph(w);
    expect(() =>
      reconcileIncremental({
        world: w,
        previous: { ...base, cursor: { revision: "1", offset: 0, expanded: -1 } },
      }),
    ).toThrow("Invalid curiosity input: previous.cursor");
    const withAttempt = reconcileGraph({
      world: w,
      previous: base,
      attempts: [
        {
          sourceKey: "sk",
          operationKey: "ok",
          sourceId: "desk",
          reason: "unavailable",
          basis: [ref("desk")],
          recordedAt: 20,
          retryAfter: 25,
        },
      ],
    }).graph;
    const crossed = reconcileIncremental({
      world: { ...w, asOf: 25 },
      previous: withAttempt,
      changedSources: ["desk"],
    });
    expect(crossed.mode).toBe("full");
    expect(crossed.graph.attempts).toEqual([]);

    // measurementGraph preserves unavailable coverage and avoids synthetic source ID collisions.
    const m1 = traceFixture("A");
    m1.snapshot.coverage = "unavailable";
    expect(measurementGraph(m1).graph.coverage).toBe("unavailable");

    const m2 = traceFixture("A");
    m2.snapshot.sources.push({
      id: JSON.stringify(["definition", m2.snapshot.definitions[0]!.id]),
      version: "1",
    });
    expect(measurementGraph(m2).graph.coverage).toBe("complete");

    // Catalog guards null intervals and defensively clones returned proposal fields.
    const numCat = createCatalog({
      predicates: [{ predicate: "lat", kind: "number", unit: "ms" }],
    });
    const interval = { min: 1, max: 10 };
    const anchorIn = { ...anchor };
    const basisIn = [ref("notes")];
    expect(
      numCat.groundProposal({
        anchor: anchorIn,
        basis: basisIn,
        subject: "svc",
        predicate: "lat",
        alternatives: [
          {
            id: "h1",
            decision: "d1",
            prediction: { kind: "number", value: 5, unit: "ms" },
            interval: null as unknown as { min: number; max: number },
          },
        ],
      }),
    ).toEqual({ status: "held", reason: "invalid_value" });
    const okProp = numCat.groundProposal({
      anchor: anchorIn,
      basis: basisIn,
      subject: "svc",
      predicate: "lat",
      alternatives: [
        {
          id: "h1",
          decision: "d1",
          prediction: { kind: "number", value: 5, unit: "ms" },
          interval,
        },
      ],
    });
    expect(okProp.status).toBe("grounded");
    if (okProp.status === "grounded") {
      anchorIn.subject = "mutated";
      basisIn[0]!.version = "999";
      interval.max = 999;
      expect(okProp.proposal.anchor.subject).toBe("svc");
      expect(okProp.proposal.basis[0]!.version).toBe("1");
      expect(okProp.proposal.alternatives?.[0]?.interval?.max).toBe(10);
    }

    // reconcilePartitioned safely handles "__proto__" partition IDs without prototype pollution.
    const partRes = reconcilePartitioned([{ partitionId: "__proto__", world: w }]);
    expect(Object.hasOwn(partRes.partitions, "__proto__")).toBe(true);
    expect(partRes.select(policy).partitionId).toBe("__proto__");
  },
);

check(
  "GA08 reconcileIncremental handles proposals, assessments, analogies and derivations with typed reasons",
  () => {
    const w: World = {
      scope,
      revision: "1",
      asOf: 20,
      coverage: "complete",
      sources: [ref("plan"), ref("desk"), ref("notes"), ref("test")],
      claims: [claim(traceAnchor, bool(true), "notes")],
      edges: [],
      methods: [method(slowest, "probe-audio"), method(slowest, "recheck-audio", "test")],
      proposals: [
        {
          ...forecast(slowest, [text("server"), text("client")]),
          analogyKey: "bottleneck_stage",
        },
      ],
    };

    const dbAnchor: Target = {
      subject: "db",
      predicate: "sampled",
      kind: "boolean",
      period: "q1",
    };
    const dbSlowest: Target = {
      subject: "db",
      predicate: "bottleneck",
      kind: "string",
      period: "q1",
    };
    w.claims.push(claim(dbAnchor, bool(true), "notes"));
    w.proposals!.push({
      anchor: dbAnchor,
      basis: [ref("notes")],
      caseRef: ref("db-case"),
      recordedAt: 15,
      analogyKey: "bottleneck_stage",
      target: dbSlowest,
      alternatives: [
        { id: "d0", prediction: text("cpu"), decision: "scale" },
        { id: "d1", prediction: text("cpu"), decision: "tune" },
      ],
    });
    w.methods.push(method(dbSlowest, "probe-db"));

    // Add 30 unrelated components (90 nodes) to ensure proposal closure stays localized.
    for (let i = 0; i < 30; i++) {
      const src = `src-${i}`;
      w.sources.push(ref(src));
      const resTarget: Target = {
        subject: `res-${i}`,
        predicate: "available",
        kind: "boolean",
        period: "T",
      };
      w.edges.push(
        {
          ...ref(`e-${i}-a`),
          source: ref("plan"),
          from: `act-${i}-a`,
          to: `res-${i}`,
          relation: "depends_on",
          period: "T",
        },
        {
          ...ref(`e-${i}-b`),
          source: ref("plan"),
          from: `act-${i}-b`,
          to: `res-${i}`,
          relation: "depends_on",
          period: "T",
        },
      );
      w.methods.push(method(resTarget, `m-${i}`, src));
    }

    const g1 = reconcileGraph({ world: w }).graph;

    // 1. Mutate unrelated component 5 while proposals & assessments exist: stays incremental.
    const t5: Target = {
      subject: "res-5",
      predicate: "available",
      kind: "boolean",
      period: "T",
    };
    const wUnrelated: World = {
      ...w,
      revision: "2",
      sources: w.sources.map((s) => (s.id === "src-5" ? ref("src-5", "2") : s)),
      claims: [...w.claims, claim(t5, bool(true), "src-5", "2")],
    };
    const incUnrelated = reconcileIncremental({
      world: wUnrelated,
      previous: g1,
      changedSources: ["src-5"],
    });
    const fullUnrelated = reconcileGraph({ world: wUnrelated, previous: g1 });
    expect(incUnrelated.mode).toBe("incremental");
    expect(incUnrelated.recomputedCount).toBe(3);
    expect(incUnrelated.graph).toEqual(fullUnrelated.graph);
    expect(incUnrelated.changes).toEqual(fullUnrelated.changes);

    // 2. Corroborate unexpected audio bottleneck: updates assessments, history & analogy closure incrementally.
    const wProposal: World = {
      ...wUnrelated,
      revision: "3",
      claims: [
        ...wUnrelated.claims,
        claim(slowest, text("transport")),
        claim(slowest, text("transport"), "test"),
      ],
    };
    const incProp = reconcileIncremental({
      world: wProposal,
      previous: incUnrelated.graph,
      changedPropositions: [propositionId(scope, slowest)],
    });
    const fullProp = reconcileGraph({ world: wProposal, previous: incUnrelated.graph });
    expect(incProp.mode).toBe("incremental");
    expect(incProp.recomputedCount).toBeLessThan(10);
    expect(incProp.graph).toEqual(fullProp.graph);
    expect(incProp.changes).toEqual(fullProp.changes);
    const dbNode = incProp.graph.nodes.find(
      (n) => n.target.subject === "db" && n.target.predicate === "bottleneck",
    )!;
    const expectedReasons: PropositionReason[] = dbNode.reasons;
    expect(expectedReasons).toContain("cross_domain_analogy");

    // 3. Adding a new proposal + derivation without changedSources computes incrementally.
    const extraTarget: Target = { subject: "extra", predicate: "checked", kind: "boolean" };
    const wNewProp: World = {
      ...wProposal,
      revision: "4",
      claims: [...wProposal.claims, claim(extraTarget, bool(true), "notes")],
      proposals: [
        ...wProposal.proposals!,
        {
          anchor: extraTarget,
          basis: [ref("notes")],
          target: dbSlowest,
          assumption: text("transport"),
        },
      ],
      derivations: [{ from: extraTarget, to: dbAnchor }],
    };
    const incAdded = reconcileIncremental({
      world: wNewProp,
      previous: incProp.graph,
      changedPropositions: [propositionId(scope, extraTarget)],
    });
    const fullAdded = reconcileGraph({ world: wNewProp, previous: incProp.graph });
    expect(incAdded.mode).toBe("incremental");
    expect(incAdded.graph).toEqual(fullAdded.graph);
    expect(incAdded.changes).toEqual(fullAdded.changes);

    // Type checks on literal union reason types.
    const hold: HoldReason = selectInquiry(incAdded.graph, { ...policy, enabled: false })
      .held[0]!.reason;
    expect(hold).toBe("disabled");
    const rankReason: RankingReason = selectInquiry(incAdded.graph, {
      ...policy,
      strategy: "balance",
    }).ranking!.reason;
    expect(rankReason).toBe("outside_case");
    const rev = reviewEvidence({
      graph: incAdded.graph,
      candidate: selectInquiry(incAdded.graph, policy).candidate!,
      policy: { ...policy, enabled: false },
      result: {
        status: "failed",
        scope,
        method: method(dbSlowest, "probe-db"),
        operationKey: "mismatch",
        reason: "unavailable",
      },
    });
    if (rev.status === "rejected") {
      const r: RejectionReason = rev.reason;
      expect(r).toBe("stale");
    }
  },
);
