import {
  evaluate,
  resolve,
  type Context,
  type Definition,
  type EvaluationInput,
  type Observation,
  type Point,
  type Ref,
} from "eumenes-curiosity";

const context: Context = {
  principal: "demo",
  scope: "lab",
  target: "playback",
  trace: "one",
  clock: "mono",
  unit: "ms",
  condition: "fixed",
};
const source: Ref = { id: "events", version: "1" };
const observation = (point: Point, value: number): Observation => ({
  context,
  source,
  point,
  value,
  proof: "synthetic",
  observedAt: 10,
  origin: "measured",
});
const ready = { event: "ready" },
  received = { event: "arrival", ordinal: 0 },
  play = { event: "play" };
function interval(id: string, start: Point, split: Point, end: Point): Definition {
  return {
    id,
    version: "1",
    purpose: "latency",
    start,
    split,
    end,
    instrumented: true,
    impact: 1,
    updates: [id],
  };
}
const input: EvaluationInput = {
  snapshot: {
    contractVersion: 1,
    context,
    asOf: 20,
    coverage: "complete",
    sources: [source],
    comparison: {
      purpose: "latency",
      metric: "duration",
      condition: "fixed",
      direction: "min",
      baseline: 1900,
    },
    observations: [observation(ready, 900), observation(play, 1900)],
    roots: ["parent"],
    definitions: [
      { ...interval("parent", ready, received, play), before: "first", after: "second" },
      interval("first", ready, { event: "send" }, received),
      interval("second", received, { event: "receive" }, play),
    ],
    hypotheses: [],
    trials: [],
    methods: [
      {
        id: "lookup",
        version: "1",
        kind: "direct",
        sourceId: source.id,
        permitted: true,
        scope: context.scope,
        cost: 1,
        events: ["arrival", "send", "receive"],
        capability: "exact_lookup",
        input: "trace_and_ordinal",
        output: "number",
        unit: "ms",
      },
    ],
  },
  limits: { maxCost: 1, maxNodes: 8, maxDepth: 1 },
};

// The host controls admission. Each call simulates an independent read.
export function replay(value: number) {
  const evaluation = evaluate(input);
  if (evaluation.status !== "candidate") throw new Error(evaluation.reason);
  const { candidate } = evaluation;
  const result = resolve({
    candidate,
    current: input,
    limits: input.limits,
    result: {
      status: "found",
      operationKey: candidate.operationKey,
      method: candidate.method,
      observation: observation(received, value),
    },
  });
  if (result.status !== "proposed") throw new Error(result.reason);
  const { state } = result.next;
  return {
    value,
    intervals: state.values.map((v) => v.value),
    next: state.open?.check.point.event,
  };
}
