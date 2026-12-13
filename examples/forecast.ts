import {
  reconcileGraph,
  reviewEvidence,
  selectInquiry,
  type Answer,
  type Target,
  type World,
  type Graph,
  type Policy,
} from "eumenes-curiosity/graph";

// Observer and sources are synthetic. Only the host sees the answer before a read.
export function compareForecasts(actual: string) {
  const ref = (id: string) => ({ id, version: "1" });
  const text = (value: string): Answer => ({ kind: "string", value });
  const target: Target = {
    subject: "audio",
    predicate: "longest",
    kind: "string",
    period: "trace-1",
  };
  const anchor: Target = { ...target, predicate: "recorded", kind: "boolean" };
  const world: World = {
    scope: { principal: "example", scope: "lab" },
    revision: "1",
    asOf: 10,
    coverage: "complete",
    edges: [],
    sources: ["record", "timeline", "independent"].map(ref),
    claims: [
      {
        target: anchor,
        value: { kind: "boolean", value: true },
        source: ref("record"),
        proof: "trace",
        origin: "verified",
        observedAt: 1,
      },
    ],
    proposals: [
      {
        caseRef: ref("timing"),
        recordedAt: 2,
        anchor,
        basis: [ref("record")],
        target,
        alternatives: ["server", "client"].map((id) => ({
          id,
          prediction: text(id),
          decision: "inspect " + id,
        })),
      },
    ],
    methods: ["timeline", "independent"].map((sourceId, i) => ({
      ...ref("read-" + i),
      scope: "lab",
      sourceId,
      kind: "direct",
      predicate: target.predicate,
      subject: target.subject,
      period: target.period,
      output: target.kind,
      permitted: true,
      cost: 1,
    })),
  };
  const completed: string[] = [],
    reads: string[] = [];
  const policy: Policy = { allowed: true, enabled: true, maxCost: 1, completed };
  let graph: Graph = reconcileGraph({ world }).graph;
  for (let turn = 1; turn <= 3; turn++) {
    const candidate = selectInquiry(graph, policy).candidate;
    if (!candidate) break;
    const { method, operationKey, scope } = candidate;
    reads.push(method.sourceId);
    const review = reviewEvidence({
      graph,
      policy,
      candidate,
      result: {
        status: "found",
        operationKey,
        method,
        scope,
        claim: {
          target: candidate.target,
          value: text(actual),
          source: method.source,
          origin: "verified",
          observedAt: world.asOf,
          proof: "trace-" + method.sourceId,
        },
      },
    });
    if (review.status !== "proposed") throw Error(review.reason);
    // In a real host the receipt and the source record commit together.
    world.claims.push(review.claim);
    completed.push(candidate.sourceKey);
    world.revision = String(turn + 1);
    graph = reconcileGraph({ world, previous: graph }).graph;
  }
  const assessment = graph.assessments![0]!;
  const observation = assessment.observations[0]!;
  return {
    actual,
    reads,
    observed: graph.nodes.find((n) => n.id === observation.questionId)!.status,
    explained: assessment.status,
    remaining: assessment.remaining,
    verification: observation.verification,
  };
}
