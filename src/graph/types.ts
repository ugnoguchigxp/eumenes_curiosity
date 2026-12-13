import type { Ref, Asset } from "../contracts.js";
export type { Ref };
export type GraphScope = { principal: string; scope: string };
export type Answer =
  | { kind: "boolean"; value: boolean }
  | { kind: "number"; value: number; unit: string }
  | { kind: "string"; value: string }
  | { kind: "entity"; entityId: string };
export type Target = {
  subject: string;
  predicate: string;
  kind: Answer["kind"];
  object?: string;
  condition?: string;
  period?: string;
  unit?: string;
  many?: boolean;
};
export type Requirement = { target: Target; equals?: Answer };
export type Claim = {
  target: Target;
  value: Answer;
  source: Ref;
  proof: string;
  observedAt: number;
  origin: "verified" | "estimate" | "hypothesis" | "derived";
  scope?: GraphScope;
  expiresAt?: number;
  priority?: number;
  exhaustive?: boolean;
  roots?: Ref[];
};
export type Relationship = Ref & {
  from: string;
  to: string;
  relation: string;
  source: Ref;
  period?: string;
  condition?: Requirement;
  status?: "active" | "disputed" | "candidate";
  freshness?: "fresh" | "stale" | "unknown";
  requires?: Requirement[];
  impact?: number;
  /** Past this time the relationship stops being verified and expands nothing. */
  expiresAt?: number;
};
export type Hypothesis = { id: string; prediction: Answer; decision: string };
export type ContrastTrial = {
  operationId: string;
  hypothesisId: string;
  comparison: string;
  source: Ref;
  outcome: "unchanged" | "improved" | "evidence" | "refuted";
};
/** An interpretation, never a source of verified facts or execution permission. */
export type Proposal = {
  target: Target;
  basis: Ref[];
  anchor: Target;
  assumption?: Answer;
  alternatives?: Hypothesis[];
  comparison?: string;
  trials?: ContrastTrial[];
};
export type Method = Ref & {
  scope: string;
  kind: "direct" | "reuse";
  subject?: string;
  predicate: string;
  output: Answer["kind"];
  unit?: string;
  sourceId: string;
  permitted: boolean;
  cost: number;
  expiresAt?: number;
  inputs?: Target[];
  asset?: Asset;
};
export type World = {
  scope: GraphScope;
  revision: string;
  asOf: number;
  coverage: "complete" | "partial" | "denied" | "unavailable";
  sources: Ref[];
  claims: Claim[];
  edges: Relationship[];
  methods: Method[];
  proposals?: Proposal[];
  gaps?: { edgeId: string; kind: string }[];
};
export type Status = "open" | "tentative" | "settled" | "disputed";
export type Assessment = { status: Status; answers: Answer[] };
export type History = Assessment & { asOf: number; evidence: Ref[] };
export type Proposition = Assessment & {
  id: string;
  target: Target;
  evidence: Claim[];
  history: History[];
  basis: Ref[];
  reasons: string[];
  impact: number;
  contrasts: string[];
  proposals: Proposal[];
  methods: Method[];
};
export type Link = {
  from: string;
  to: string;
  kind: "requires" | "input" | "assumes" | "condition" | "member" | "derived";
  via?: string;
  equals?: Answer;
  state: "satisfied" | "violated" | "unknown";
};
export type Attempt = { sourceKey: string; operationKey: string; reason: string; basis: Ref[] };
export type Graph = {
  scope: GraphScope;
  revision: string;
  asOf: number;
  coverage: World["coverage"];
  sources: Ref[];
  nodes: Proposition[];
  links: Link[];
  unresolved: string[];
  blocked: string[];
  attempts: Attempt[];
  cursor?: { revision: string; offset: number; expanded: number };
};
export type GraphInput = {
  world: World;
  previous?: Graph;
  changes?: { forgotten?: string[]; revoked?: string[] };
  limits?: { maxNodes: number };
  attempts?: Attempt[];
};
export type GraphRevision = {
  graph: Graph;
  inspected: number;
  changes: {
    discovered: string[];
    settled: string[];
    reopened: string[];
    changed: string[];
    removed: string[];
    affected: string[];
  };
};
export type Inspection = {
  nodes: Proposition[];
  links: Link[];
  methods: Method[];
  partial: boolean;
};
export type Query = ({ entity: string } | { id: string }) & {
  direction?: "in" | "out" | "both";
  maxNodes?: number;
  maxDepth?: number;
};
export type Policy = {
  enabled: boolean;
  allowed: boolean;
  maxCost: number;
  pending?: string[];
};
export type Inquiry = {
  origin: "curiosity";
  questionId: string;
  target: Target;
  inputVersion: string;
  operationKey: string;
  sourceKey: string;
  scope: GraphScope;
  revision: string;
  method: Method & { source: Ref };
  basis: Ref[];
  inputs: { id: string; answers: Answer[] }[];
  impact: number;
  contrasts: string[];
  proposals: Proposal[];
  affects: string[];
  reasons: string[];
};
export type Selection = {
  candidate?: Inquiry;
  held: { id: string; reason: string }[];
  remaining: string[];
};
export type EvidenceResult = { operationKey: string; method: Ref; scope: GraphScope } & (
  | { status: "found"; claim: Claim }
  | { status: "failed"; reason: "unavailable" | "absent" | "expired" | "contradiction" }
);
export type Review =
  | { status: "proposed"; claim: Claim }
  | { status: "rejected"; reason: string; attempt: Attempt };
