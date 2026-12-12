export const CONTRACT_VERSION = 1 as const;
/** Current, host-verified source revisions belong to exactly one snapshot context. */
export type Ref = { id: string; version: string };
export type Context = {
  principal: string;
  scope: string;
  target: string;
  trace: string;
  clock: string;
  unit: string;
  condition: string;
};
export type Point = { event: string; ordinal?: number };
export type Observation = {
  context: Context;
  point: Point;
  source: Ref;
  proof: string;
  observedAt: number;
  expiresAt?: number;
  origin: "measured" | "estimate" | "hypothesis" | "derived";
  value: number;
};
export type Comparison = {
  purpose: string;
  metric: string;
  condition: string;
  baseline: number;
  direction: "min" | "max";
};
export type Definition = Ref & {
  purpose: string;
  start: Point;
  end: Point;
  split?: Point;
  instrumented: boolean;
  before?: string;
  after?: string;
  impact: number;
  updates: string[];
};
export type Hypothesis = {
  id: string;
  intervalId: string;
  longer: "before" | "after";
  decision: string;
};
export type Trial = Comparison & {
  operationId: string;
  hypothesisId: string;
  result: number;
  source: Ref;
  evidence: Ref[];
  counterevidence: Ref[];
};
export type Asset = {
  originalUse: string;
  rejectedBecause: string;
  limitation: "incomplete_history" | "inexact_match";
  verification: Ref;
  verifiedVersion: string;
};
export type Method = Ref & {
  label?: string;
  kind: "direct" | "reuse";
  asset?: Asset;
  sourceId: string;
  scope: string;
  permitted: boolean;
  expiresAt?: number;
  cost: number;
  events: string[];
  capability: "exact_lookup" | "aggregate";
  input: "trace" | "trace_and_ordinal";
  output: "number" | "text";
  unit: string;
};
export type Snapshot = {
  contractVersion: typeof CONTRACT_VERSION;
  context: Context;
  asOf: number;
  comparison: Comparison;
  relatedGoal?: Ref;
  coverage: "complete" | "partial" | "protected" | "unavailable" | "disabled" | "denied";
  sources: Ref[];
  observations: Observation[];
  roots: string[];
  definitions: Definition[];
  /** A trusted aligned structure. Never borrow values from another trace. */
  reference?: { comparison: Comparison; definitions: Definition[] };
  trials: Trial[];
  hypotheses: Hypothesis[];
  methods: Method[];
};
export type Reason = "missing_observation" | "untested_alternative";
export type Hold =
  | "unmeasured"
  | "unavailable"
  | "contradiction"
  | "expired"
  | "insufficient_scope"
  | "stale"
  | "mismatch"
  | "not_measured"
  | "limit"
  | "cycle"
  | "add_instrumentation"
  | "equal"
  | "budget"
  | "no_impact"
  | "no_method"
  | "forgotten";
export type Derived = {
  id: string;
  intervalId: string;
  part: "total" | "before" | "after";
  value: number;
  inputs: number[];
  fraction?: number;
  unit: string;
  estimated: boolean;
  evidence: Ref[];
  definition: Ref;
};
export type Question = {
  origin: "curiosity";
  questionId: string;
  inputVersion: string;
  relatedGoal?: Ref;
  reasons: Reason[];
  evidence: Ref[];
  definitions: Ref[];
  /** Unresolved intervals only. Definitions also include resolved ancestors. */
  intervalIds: string[];
  hypotheses: Hypothesis[];
  check: {
    context: Context;
    point: Point;
    min: number;
    max: number;
    type: "finite_number";
    origin: "measured";
  };
  impact: number;
  updates: string[];
};
export type Candidate = Question & {
  operationKey: string;
  method: Ref & { kind: Method["kind"]; source: Ref; cost: number };
  reuse?: Asset & { step: "lookup_recorded_event"; rejectIf: "exact_record_missing" };
};
export type Report = { id: string; evidence: Ref[]; dependsOn: string[] };
export type Attempt = {
  operationKey: string;
  /** Stable across method aliases, including when the old method disappears. */
  sourceKey?: string;
  reason: Hold;
};
export type State = {
  context: Context;
  values: Derived[];
  open?: Candidate;
  attempts: Attempt[];
  reports: Report[];
  /** Source identifiers withheld in this context even if replayed. */
  blocked: string[];
};
export type Limits = { maxNodes: number; maxCost: number; maxDepth: number };
export type Current = {
  snapshot: Snapshot;
  previous?: State;
  changes?: { forgotten?: string[]; revoked?: string[]; changed?: string[] };
};
export type EvaluationInput = Current & { limits: Limits };
export type Evaluation = {
  state: State;
  invalidated: { values: string[]; questions: string[]; reports: string[] };
  recomputed: string[];
  inspected: number;
} & (
  | { status: "candidate"; candidate: Candidate }
  | { status: "deferred"; reason: Hold; question?: Question }
  | { status: "none"; reason: "resolved" | "no_target" }
);
export type LookupResult = { operationKey: string; method: Ref } & (
  | { status: "found"; observation: Observation }
  | { status: "failed"; reason: "unavailable" | "unmeasured" | "contradiction" | "expired" }
);
export type ResolveInput = {
  candidate: Candidate;
  current: Current;
  result: LookupResult;
  limits: Limits;
};
export type Resolution =
  | { status: "proposed"; observation: Observation; next: Evaluation }
  | { status: "rejected"; reason: Hold; attempt: Attempt };
