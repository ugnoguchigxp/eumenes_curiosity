import {
  inspectGraph,
  reconcileGraph,
  selectInquiry,
  reviewEvidence,
  type World,
  type Policy,
} from "eumenes-curiosity/graph";

export function explore(free: boolean) {
  const source = { id: "calendar", version: "1" };
  const world: World = {
    scope: { principal: "demo", scope: "event" },
    revision: "1",
    coverage: "complete",
    asOf: 100,
    sources: [source, { id: "requirements", version: "1" }],
    claims: [],
    edges: [
      ["meeting", "room"],
      ["recording", "room"],
      ["streaming", "network"],
    ].map(([from, to]) => ({
      id: from!,
      version: "1",
      from: from!,
      to: to!,
      relation: "depends_on",
      period: "morning",
      source: { id: "requirements", version: "1" },
    })),
    methods: [
      {
        id: "lookup",
        version: "1",
        scope: "event",
        subject: "room",
        predicate: "available",
        output: "boolean",
        kind: "direct",
        cost: 1,
        permitted: true,
        sourceId: source.id,
      },
    ],
  };
  const policy: Policy = { enabled: true, allowed: true, maxCost: 1 };
  const { graph } = reconcileGraph({ world });
  const { candidate } = selectInquiry(graph, policy);
  if (!candidate) throw new Error("No inquiry available");
  // The host checks permission and captures an independent read.
  const proposal = reviewEvidence({
    candidate,
    graph,
    policy,
    result: {
      status: "found",
      scope: world.scope,
      method: candidate.method,
      operationKey: candidate.operationKey,
      claim: {
        target: candidate.target,
        value: { kind: "boolean", value: free },
        origin: "verified",
        source,
        proof: "calendar entry",
        observedAt: 99,
      },
    },
  });
  if (proposal.status !== "proposed") throw new Error(proposal.reason);
  // Reconcile only after adoption by the source owner.
  const updated = reconcileGraph({
    world: { ...world, revision: "2", claims: [proposal.claim] },
    previous: graph,
  });
  const view = inspectGraph(updated.graph, { id: candidate.questionId });
  return {
    before: graph.unresolved.length,
    checked: candidate.target.subject,
    effects: view.links.map((l) => l.state),
    remaining: updated.graph.unresolved.length,
  };
}
