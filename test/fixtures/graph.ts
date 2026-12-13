import type {
  World,
  Target,
  Claim,
  Method,
  Graph,
  GraphScope,
  Answer,
  Inquiry,
} from "eumenes-curiosity/graph";
import { selectInquiry, reconcileGraph } from "eumenes-curiosity/graph";
import { record } from "../support/evidence.js";
export const ref = (id: string, version = "1") => ({ id, version });
export const scope: GraphScope = { principal: "P", scope: "lab" };
export const bool = (value: boolean): Answer => ({ kind: "boolean", value });
export const entity = (id: string): Answer => ({ kind: "entity", entityId: id });
export const room: Target = {
  subject: "room",
  predicate: "available",
  period: "T",
  kind: "boolean",
};
export const network: Target = { ...room, subject: "network" };
export const approval: Target = { ...room, predicate: "approved" };
export const manager: Target = { subject: "room", predicate: "manager", kind: "entity" };
export const claim = (
  target: Target,
  value: Answer,
  source = "desk",
  version = "1",
): Claim => ({
  target,
  value,
  origin: "verified",
  proof: "synthetic",
  source: ref(source, version),
  observedAt: 10,
});
export const method = (target: Target, id = "lookup", sourceId = "desk"): Method => ({
  ...ref(id),
  scope: "lab",
  kind: "direct",
  subject: target.subject,
  predicate: target.predicate,
  output: target.kind,
  permitted: true,
  sourceId,
  cost: 1,
});
export function world(): World {
  const requirements = [
    ["meeting", "room"],
    ["recording", "room"],
    ["stream", "network"],
  ] as const;
  return {
    scope,
    revision: "1",
    asOf: 20,
    coverage: "complete",
    sources: ["plan", "desk", "notes", "rules", "test"].map((id) => ref(id)),
    claims: [],
    edges: requirements.map(([from, to]) => ({
      ...ref(from + "-need"),
      source: ref("plan"),
      from,
      to,
      relation: "depends_on",
      period: "T",
    })),
    methods: [method(room)],
  };
}
export function graph(
  current: World,
  previous?: Graph,
  extra: Partial<Parameters<typeof reconcileGraph>[0]> = {},
) {
  const result = reconcileGraph({ world: current, previous, ...extra });
  record({
    changes: result.changes,
    status: result.graph.coverage,
    nodes: result.graph.nodes.map((n) => [
      n.id,
      n.status,
      n.answers,
      n.evidence.map((e) => e.source),
    ]),
    links: result.graph.links,
  });
  return result.graph;
}
export const policy = { enabled: true, allowed: true, maxCost: 4 };
export function pick(g: Graph): Inquiry {
  const result = selectInquiry(g, policy);
  record(result);
  if (!result.candidate) throw new Error("no candidate");
  return result.candidate;
}
