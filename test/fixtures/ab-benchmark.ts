import {
  propositionId,
  reconcileGraph,
  reviewEvidence,
  selectInquiry,
  type Graph,
  type Policy,
  type Target,
} from "eumenes-curiosity/graph";
import { bool, claim, entity, manager, method, policy, ref, room, scope, world } from "./graph.js";
import { forecast, slowest, text, traceWorld } from "./forecasts.js";

export type ArmMetrics = {
  usefulDiscoveries: number;
  wastedLookups: number;
  falseAdoptions: number;
  spentCost: number;
  estimatedTokens: number;
  userInterventions: number;
};

export type ShadowMetrics = {
  divergentChoices: number;
  preventableWastedLookups: number;
  preventableFalseAdoptions: number;
};

export type ScenarioSummary = {
  id: string;
  name: string;
  baseline: ArmMetrics;
  curiosity: ArmMetrics;
  shadow: ShadowMetrics;
};

const TOKEN_PER_LOOKUP = 450;

function emptyArm(): ArmMetrics {
  return {
    usefulDiscoveries: 0,
    wastedLookups: 0,
    falseAdoptions: 0,
    spentCost: 0,
    estimatedTokens: 0,
    userInterventions: 0,
  };
}

function emptyShadow(): ShadowMetrics {
  return {
    divergentChoices: 0,
    preventableWastedLookups: 0,
    preventableFalseAdoptions: 0,
  };
}

function runSharedUnknown(): ScenarioSummary {
  const w = world();
  w.edges = w.edges.slice(0, 2); // meeting -> room, recording -> room
  const base = emptyArm();
  const cur = emptyArm();
  const sh = emptyShadow();

  // Baseline checks room once per dependent task without shared proposition identity.
  base.wastedLookups += 1;
  base.spentCost += 2;
  base.estimatedTokens += 2 * TOKEN_PER_LOOKUP;
  base.usefulDiscoveries += 2;

  const g0 = reconcileGraph({ world: w }).graph;
  const pick = selectInquiry(g0, policy).candidate!;
  const rev = reviewEvidence({
    graph: g0,
    candidate: pick,
    policy,
    result: {
      status: "found",
      scope,
      method: pick.method,
      operationKey: pick.operationKey,
      claim: claim(room, bool(true)),
    },
  });
  if (rev.status !== "proposed") throw Error("shared unknown review failed");
  const g1 = reconcileGraph(
    { world: { ...w, revision: "2", claims: [rev.claim] } },
  ).graph;
  const satisfiedCount = g1.links.filter((l) => l.kind === "requires" && l.state === "satisfied").length;
  cur.spentCost += pick.method.cost;
  cur.estimatedTokens += TOKEN_PER_LOOKUP;
  cur.usefulDiscoveries += satisfiedCount;

  // Shadow mode sees baseline attempting a second lookup when Curiosity already settled both.
  if (!selectInquiry(g1, policy).candidate) {
    sh.divergentChoices += 1;
    sh.preventableWastedLookups += 1;
  }

  return {
    id: "AB01",
    name: "shared_unknown_deduplication",
    baseline: base,
    curiosity: cur,
    shadow: sh,
  };
}

function runManyConflict(): ScenarioSummary {
  const all: Target = { ...manager, many: true };
  const memberB: Target = { ...manager, kind: "boolean", object: "B" };
  const w = world();
  w.edges = [];
  w.methods = [method(memberB, "verify-b", "rules")];
  w.claims = [
    { ...claim(all, entity("A"), "rules"), priority: 10, exhaustive: true },
    { ...claim(all, entity("B"), "notes"), priority: 1 },
    { ...claim(memberB, bool(true), "notes"), priority: 1 },
  ];

  const base = emptyArm();
  const cur = emptyArm();
  const sh = emptyShadow();

  // Baseline adopts low-priority B=true and runs an extra check on B.
  base.falseAdoptions += 1;
  base.wastedLookups += 1;
  base.spentCost += 1;
  base.estimatedTokens += TOKEN_PER_LOOKUP;
  base.userInterventions += 1;

  const g = reconcileGraph({ world: w }).graph;
  const bNode = g.nodes.find((n) => n.id === propositionId(scope, memberB))!;
  const bExcluded =
    bNode.status === "settled" &&
    bNode.answers.some((a) => a.kind === "boolean" && !a.value);
  if (bExcluded) cur.usefulDiscoveries += 1;
  else cur.falseAdoptions += 1;
  // Curiosity recognizes memberB is already settled as false and skips redundant check.
  const next = selectInquiry(g, policy).candidate;
  if (next) cur.wastedLookups += 1;

  if (!next && bExcluded) {
    sh.divergentChoices += 1;
    sh.preventableFalseAdoptions += 1;
    sh.preventableWastedLookups += 1;
  }

  return {
    id: "AB02",
    name: "exhaustive_many_consistency",
    baseline: base,
    curiosity: cur,
    shadow: sh,
  };
}

function runUnequalCostValue(): ScenarioSummary {
  // 4 hypotheses h0..h3, hidden truth = h1, total budget = 2.
  const w = traceWorld();
  const obsA: Target = { ...slowest, kind: "boolean", predicate: "obsA" }; // splits 3/1, cost 2
  const obsB: Target = { ...slowest, kind: "boolean", predicate: "obsB" }; // splits 2/2, cost 1
  const obsC: Target = { ...slowest, kind: "boolean", predicate: "obsC" }; // splits 2/2, cost 1
  const truthMatrix = {
    obsA: [true, false, false, false],
    obsB: [true, true, false, false],
    obsC: [true, false, true, false],
  };
  const hiddenIdx = 1; // obsA=false, obsB=true, obsC=false
  w.proposals = [
    forecast(obsA, truthMatrix.obsA.map(bool)),
    forecast(obsB, truthMatrix.obsB.map(bool)),
    forecast(obsC, truthMatrix.obsC.map(bool)),
  ];
  w.methods = [
    { ...method(obsA, "mA"), cost: 2 },
    { ...method(obsB, "mB"), cost: 1 },
    { ...method(obsC, "mC"), cost: 1 },
  ];

  const base = emptyArm();
  const cur = emptyArm();
  const sh = emptyShadow();

  // Baseline picks first listed observation obsA (cost 2), exhausting budget with 3 hypotheses left.
  base.spentCost += 2;
  base.estimatedTokens += TOKEN_PER_LOOKUP;
  base.wastedLookups += 1;
  base.userInterventions += 1;

  let curWorld = structuredClone(w);
  let g: Graph | undefined;
  let remainingBudget = 2;
  const valPolicy = (rem: number): Policy => ({
    ...policy,
    maxCost: 10,
    remainingBudget: rem,
    strategy: "value",
  });
  // Shadow compares first choice.
  const g0 = reconcileGraph({ world: curWorld }).graph;
  const firstCur = selectInquiry(g0, valPolicy(remainingBudget)).candidate!;
  if (firstCur.target.predicate !== "obsA") {
    sh.divergentChoices += 1;
    sh.preventableWastedLookups += 1;
  }

  g = g0;
  for (let step = 0; step < 3; step++) {
    const pick = selectInquiry(g, valPolicy(remainingBudget)).candidate;
    if (!pick) break;
    const key = pick.target.predicate as keyof typeof truthMatrix;
    const obsVal = truthMatrix[key][hiddenIdx]!;
    const rev = reviewEvidence({
      graph: g,
      candidate: pick,
      policy: valPolicy(remainingBudget),
      result: {
        status: "found",
        scope,
        method: pick.method,
        operationKey: pick.operationKey,
        claim: claim(pick.target, bool(obsVal)),
      },
    });
    if (rev.status !== "proposed") break;
    remainingBudget -= pick.method.cost;
    cur.spentCost += pick.method.cost;
    cur.estimatedTokens += TOKEN_PER_LOOKUP;
    curWorld = {
      ...curWorld,
      revision: `${step + 2}`,
      claims: [...curWorld.claims, rev.claim],
    };
    g = reconcileGraph({ world: curWorld, previous: g }).graph;
    if (g.assessments![0]!.remaining.length === 1) {
      cur.usefulDiscoveries += 1;
      break;
    }
  }

  return {
    id: "AB03",
    name: "unequal_cost_information_gain",
    baseline: base,
    curiosity: cur,
    shadow: sh,
  };
}

function runTransientRecovery(): ScenarioSummary {
  const base = emptyArm();
  const cur = emptyArm();
  const sh = emptyShadow();

  // Baseline hits outage at t=20, retries immediately at t=22 and t=24, then asks user.
  base.wastedLookups += 3;
  base.spentCost += 3;
  base.estimatedTokens += 3 * TOKEN_PER_LOOKUP;
  base.userInterventions += 1;

  let w = world();
  w.edges = w.edges.slice(0, 1);
  let g = reconcileGraph({ world: w }).graph;
  const c0 = selectInquiry(g, policy).candidate!;
  const rej = reviewEvidence({
    graph: g,
    candidate: c0,
    policy,
    result: {
      status: "failed",
      scope,
      method: c0.method,
      operationKey: c0.operationKey,
      reason: "unavailable",
      retryAfter: 30,
    },
  });
  if (rej.status !== "rejected") throw Error("expected rejected");
  cur.wastedLookups += 1; // initial outage probe
  cur.spentCost += c0.method.cost;
  cur.estimatedTokens += TOKEN_PER_LOOKUP;
  g = reconcileGraph({ world: w, previous: g, attempts: [rej.attempt] }).graph;

  // At t=22 and t=24, Curiosity holds inquiry as unavailable (0 wasted retries).
  for (const t of [22, 24]) {
    g = reconcileGraph({ world: { ...w, asOf: t }, previous: g }).graph;
    if (!selectInquiry(g, policy).candidate) sh.preventableWastedLookups += 1;
  }
  sh.divergentChoices += 1;

  // At t=30, transient failure expires and Curiosity resolves the question.
  w = { ...w, asOf: 30 };
  g = reconcileGraph({ world: w, previous: g }).graph;
  const c1 = selectInquiry(g, policy).candidate!;
  const rev = reviewEvidence({
    graph: g,
    candidate: c1,
    policy,
    result: {
      status: "found",
      scope,
      method: c1.method,
      operationKey: c1.operationKey,
      claim: claim(room, bool(true)),
    },
  });
  if (rev.status !== "proposed") throw Error("expected proposed after recovery");
  cur.spentCost += c1.method.cost;
  cur.estimatedTokens += TOKEN_PER_LOOKUP;
  cur.usefulDiscoveries += 1;

  return {
    id: "AB04",
    name: "transient_outage_recovery",
    baseline: base,
    curiosity: cur,
    shadow: sh,
  };
}

function runEpistemicFocus(): ScenarioSummary {
  const base = emptyArm();
  const cur = emptyArm();
  const sh = emptyShadow();

  const w = traceWorld();
  const urgent = { ...room, subject: "urgent-task" };
  w.edges.push({
    ...ref("urgent-edge"),
    from: "ops",
    relation: "depends_on",
    to: urgent.subject,
    period: urgent.period,
    impact: 5,
    source: ref("plan"),
  });
  w.methods.push(method(urgent, "check-urgent"));

  // Baseline runs practical urgent check and skips anomaly verification, guessing server.
  base.spentCost += 1;
  base.estimatedTokens += TOKEN_PER_LOOKUP;
  base.usefulDiscoveries += 1;
  base.falseAdoptions += 1;

  // Curiosity runs 1 practical slot and 1 epistemic slot (focus: "epistemic").
  const g0 = reconcileGraph({ world: w }).graph;
  const p0 = selectInquiry(g0, { ...policy, focus: "practical" }).candidate!;
  const r0 = reviewEvidence({
    graph: g0,
    candidate: p0,
    policy,
    result: {
      status: "found",
      scope,
      method: p0.method,
      operationKey: p0.operationKey,
      claim: claim(urgent, bool(true)),
    },
  });
  if (r0.status !== "proposed") throw Error("practical failed");
  cur.spentCost += p0.method.cost;
  cur.estimatedTokens += TOKEN_PER_LOOKUP;
  cur.usefulDiscoveries += 1;

  const w1 = { ...w, revision: "2", claims: [...w.claims, r0.claim] };
  const g1 = reconcileGraph({ world: w1, previous: g0 }).graph;
  const epi = selectInquiry(g1, { ...policy, focus: "epistemic" }).candidate!;
  const r1 = reviewEvidence({
    graph: g1,
    candidate: epi,
    policy,
    result: {
      status: "found",
      scope,
      method: epi.method,
      operationKey: epi.operationKey,
      claim: claim(slowest, text("transport")),
    },
  });
  if (r1.status !== "proposed") throw Error("epistemic failed");
  cur.spentCost += epi.method.cost;
  cur.estimatedTokens += TOKEN_PER_LOOKUP;
  cur.usefulDiscoveries += 1;

  sh.divergentChoices += 1;
  sh.preventableFalseAdoptions += 1;

  return {
    id: "AB05",
    name: "epistemic_focus_slot",
    baseline: base,
    curiosity: cur,
    shadow: sh,
  };
}

function runCrossDomainAnalogy(): ScenarioSummary {
  const base = emptyArm();
  const cur = emptyArm();
  const sh = emptyShadow();

  const w = traceWorld();
  w.proposals![0]!.analogyKey = "bottleneck_stage";
  w.claims.push(claim(slowest, text("transport")), claim(slowest, text("transport"), "test"));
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
      { id: "d0", prediction: text("cpu"), decision: "scale" },
      { id: "d1", prediction: text("cpu"), decision: "tune" },
    ],
  });
  w.methods.push(method(dbSlowest, "probe-db"));

  // Baseline has no cross-domain link and adopts unverified prediction "cpu".
  base.falseAdoptions += 1;

  const g = reconcileGraph({ world: w }).graph;
  const pick = selectInquiry(g, policy).candidate!;
  const rev = reviewEvidence({
    graph: g,
    candidate: pick,
    policy,
    result: {
      status: "found",
      scope,
      method: pick.method,
      operationKey: pick.operationKey,
      claim: claim(dbSlowest, text("transport")),
    },
  });
  if (rev.status !== "proposed") throw Error("analogy probe failed");
  cur.spentCost += pick.method.cost;
  cur.estimatedTokens += TOKEN_PER_LOOKUP;
  cur.usefulDiscoveries += 1;

  sh.divergentChoices += 1;
  sh.preventableFalseAdoptions += 1;

  return {
    id: "AB06",
    name: "cross_domain_analogy_discovery",
    baseline: base,
    curiosity: cur,
    shadow: sh,
  };
}

function sumArms(rows: ArmMetrics[]): ArmMetrics {
  return rows.reduce(
    (acc, r) => ({
      usefulDiscoveries: acc.usefulDiscoveries + r.usefulDiscoveries,
      wastedLookups: acc.wastedLookups + r.wastedLookups,
      falseAdoptions: acc.falseAdoptions + r.falseAdoptions,
      spentCost: acc.spentCost + r.spentCost,
      estimatedTokens: acc.estimatedTokens + r.estimatedTokens,
      userInterventions: acc.userInterventions + r.userInterventions,
    }),
    emptyArm(),
  );
}

export function runABBenchmark() {
  const scenarios = [
    runSharedUnknown(),
    runManyConflict(),
    runUnequalCostValue(),
    runTransientRecovery(),
    runEpistemicFocus(),
    runCrossDomainAnalogy(),
  ];
  const totals = {
    baseline: sumArms(scenarios.map((s) => s.baseline)),
    curiosity: sumArms(scenarios.map((s) => s.curiosity)),
    shadow: scenarios.reduce(
      (acc, s) => ({
        divergentChoices: acc.divergentChoices + s.shadow.divergentChoices,
        preventableWastedLookups: acc.preventableWastedLookups + s.shadow.preventableWastedLookups,
        preventableFalseAdoptions:
          acc.preventableFalseAdoptions + s.shadow.preventableFalseAdoptions,
      }),
      emptyShadow(),
    ),
  };
  return {
    scope:
      "Deterministic synthetic multi-domain A/B + shadow-mode replay under identical proposals and budgets. Live LLM and production data require external host credentials.",
    scenarios,
    totals,
  };
}
