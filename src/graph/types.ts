import type { Ref, Asset } from "../shared.js";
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
export type Premise = { target: Target; source: Ref; proof: string; value: Answer };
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
  /** Specific premises of a derived value. Roots alone identify whole sources. */
  dependencies?: Premise[];
  /** Symmetric measurement error in the target's unit. */
  errorBound?: number;
};
export type Relationship = Ref & {
  from: string;
  to: string;
  relation: string;
  source: Ref;
  observedAt?: number;
  period?: string;
  condition?: Requirement;
  status?: "active" | "disputed" | "candidate";
  freshness?: "fresh" | "stale" | "unknown";
  requires?: Requirement[];
  impact?: number;
  /** Past this time the relationship stops being verified and expands nothing. */
  expiresAt?: number;
};
export type Hypothesis = {
  id: string;
  prediction: Answer;
  decision: string;
  /** Stable owner-issued identity for a decision, independent of its wording. */
  decisionId?: string;
  /** Numeric predictions are comparable only with an explicit closed interval. */
  interval?: { min: number; max: number };
};
export type ContrastTrial = {
  operationId: string;
  hypothesisId: string;
  comparison: string;
  source: Ref;
  outcome: "unchanged" | "improved" | "evidence" | "refuted";
};
/** An interpretation, never a source of verified facts or execution permission. */
export type Proposal = {
  /** Same scoped, immutable set of hypotheses across multiple observations. */
  caseRef?: Ref;
  recordedAt?: number;
  /** Owner explicitly permits comparing separate periods of the same metric. */
  learningKey?: string;
  /** Explicit structural analogy key connecting distinct subjects or domains. */
  analogyKey?: string;
  /** Explicit roster also accounts for hypotheses with no prediction yet. */
  hypothesisIds?: string[];
  /** Explicit live claims behind a question generated from a counterexample. */
  premises?: Premise[];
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
  period?: string;
  condition?: string;
  object?: string;
  many?: boolean;
  /** Aliases or copies of an underlying record are not independent sources. */
  origins?: Ref[];
  page?: string;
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
  coverageReasons?: string[];
  gaps?: { edgeId: string; kind: string }[];
  derivations?: { from: Target; to: Target }[];
};
export type Status = "open" | "tentative" | "settled" | "disputed";
export type PropositionReason =
  | "condition"
  | "conditional"
  | "conflict"
  | "cross_domain_analogy"
  | "dependency"
  | "expired"
  | "implicit_premise"
  | "inapplicable"
  | "independent_check"
  | "method_input"
  | "prediction"
  | "prior_exception"
  | "untested_alternative";
export type FailureReason = "unavailable" | "absent" | "expired" | "contradiction";
export type RejectionReason = FailureReason | "stale" | "mismatch";
export type AttemptReason = RejectionReason | (string & {});
export type KnownHoldReason =
  | RejectionReason
  | "alternative_ready"
  | "budget"
  | "completed"
  | "condition"
  | "deadline"
  | "disabled"
  | "focus"
  | "incomplete"
  | "lower_priority"
  | "missing_input"
  | "no_gain"
  | "no_method"
  | "pending";
export type HoldReason = KnownHoldReason | (string & {});
export type RankingReason =
  | "incomparable"
  | "independent_reason"
  | "maximize_identified"
  | "maximize_information_gain_per_cost"
  | "minimize_largest_group"
  | "missing_prediction"
  | "outside_case"
  | "outside_search_bounds"
  | "search_limit"
  | "unequal_cost";
export type Assessment = { status: Status; answers: Answer[] };
export type History = Assessment & { asOf: number; evidence: Ref[] };
export type Proposition = Assessment & {
  id: string;
  target: Target;
  evidence: Claim[];
  history: History[];
  basis: Ref[];
  reasons: PropositionReason[];
  impact: number;
  contrasts: string[];
  proposals: Proposal[];
  methods: Method[];
  /** Recheck this settled observation, without reopening the observed fact. */
  verification?: { cases: Ref[]; exclude: Ref[] };
  precedents?: Precedent[];
};
export type Precedent = {
  caseRef: Ref;
  questionId: string;
  observed: Answer;
  basis: Ref[];
  analogyKey?: string;
};
export type PredictionAssessment = {
  questionId: string;
  matched: string[];
  refuted: string[];
  unknown: string[];
  evidence: Ref[];
  verification?: "needed" | "corroborated";
};
export type CaseAssessment = {
  caseRef: Ref;
  basis: Ref[];
  observations: PredictionAssessment[];
  remaining: string[];
  status: "untested" | "inconclusive" | "consistent" | "unexplained";
};
export type Link = {
  from: string;
  to: string;
  kind: "requires" | "input" | "assumes" | "predicts" | "condition" | "member" | "derived";
  via?: string;
  equals?: Answer;
  state: "satisfied" | "violated" | "unknown";
};
export type Attempt = {
  sourceKey: string;
  operationKey: string;
  reason: AttemptReason;
  basis: Ref[];
  recordedAt?: number;
  retryAfter?: number;
  sourceId?: string;
};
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
  coverageReasons?: string[];
  assessments?: CaseAssessment[];
  assessmentHistory?: { asOf: number; assessment: CaseAssessment }[];
  cursor?: { revision: string; offset: number; expanded: number };
};
/** Unified execution-control state separated from the knowledge projection (`Graph`). */
export type InquiryLedger = {
  pending?: string[];
  completed?: string[];
  attempts?: Attempt[];
  blocked?: string[];
};
export type GraphInput = {
  world: World;
  previous?: Graph;
  /** Reuse an immutable authorized revision only between visibility/expiry boundaries. */
  resumeClock?: boolean;
  changes?: { forgotten?: string[]; revoked?: string[]; recovered?: string[] };
  limits?: { maxNodes: number };
  attempts?: Attempt[];
  ledger?: InquiryLedger;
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
  assessments?: CaseAssessment[];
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
  /** Successful owner receipts for this scope, by Inquiry.sourceKey (including aliases). */
  completed?: string[];
  strategy?: "legacy" | "balance" | "deadline" | "value";
  focus?: "all" | "practical" | "epistemic";
  remainingChecks?: number;
  remainingBudget?: number;
  deadlineAt?: number;
  unavailableBackoff?: number;
  maxSearchStates?: number;
  ledger?: InquiryLedger;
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
  precedents?: Precedent[];
  reasons: PropositionReason[];
};
export type Selection = {
  ranking?: {
    strategy: NonNullable<Policy["strategy"]>;
    reason: RankingReason;
    states: number;
    caseRef?: Ref;
    remaining?: number;
    groups?: number[];
    informationGain?: number;
  };
  candidate?: Inquiry;
  held: { id: string; reason: HoldReason }[];
  remaining: string[];
};
export type EvidenceResult = { operationKey: string; method: Ref; scope: GraphScope } & (
  | { status: "found"; claim: Claim }
  | {
      status: "failed";
      reason: FailureReason;
      retryAfter?: number;
    }
);
export type Review =
  | { status: "proposed"; claim: Claim }
  | { status: "rejected"; reason: RejectionReason; attempt: Attempt };
export type CompiledGraph = {
  readonly graph: Graph;
  inspect(query: Query): Inspection;
  select(policy: Policy): Selection;
  review(input: { candidate: Inquiry; policy: Policy; result: EvidenceResult }): Review;
};
export type PredicateSpec = {
  predicate: string;
  kind: Answer["kind"];
  unit?: string;
  many?: boolean;
  aliases?: string[];
};
export type CatalogSpec = {
  predicates: PredicateSpec[];
  entities?: Record<string, string[]>;
  analogyKeys?: string[];
};
export type GroundedProposalInput = {
  anchor: Target;
  basis: Ref[];
  subject: string;
  predicate: string;
  object?: string;
  condition?: string;
  period?: string;
  caseRef?: Ref;
  recordedAt?: number;
  learningKey?: string;
  analogyKey?: string;
  hypothesisIds?: string[];
  premises?: Premise[];
  assumption?: Answer;
  alternatives?: Hypothesis[];
  comparison?: string;
  trials?: ContrastTrial[];
};
export type GroundingResult =
  | { status: "grounded"; proposal: Proposal }
  | {
      status: "held";
      reason:
        | "unknown_predicate"
        | "ambiguous_predicate"
        | "ambiguous_entity"
        | "unknown_analogy"
        | "invalid_value";
    };
export type Catalog = {
  groundProposal(input: GroundedProposalInput): GroundingResult;
  schema(): {
    predicates: PredicateSpec[];
    entities: { id: string; aliases: string[] }[];
    analogyKeys: string[];
  };
};
export type PartitionWorld = GraphInput & { partitionId: string };
export type PartitionedResult = {
  partitions: Record<string, GraphRevision>;
  completePartitions: string[];
  incompletePartitions: string[];
  select(policy: Policy): { partitionId?: string; selection: Selection };
};
export type IncrementalInput = GraphInput & {
  previous: Graph;
  changedSources?: string[];
  changedPropositions?: string[];
};
export type IncrementalRevision = GraphRevision & {
  mode: "incremental" | "full";
  recomputedCount: number;
};
