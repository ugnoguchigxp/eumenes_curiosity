import type {
  Context,
  Definition,
  EvaluationInput,
  Method,
  Observation,
  Point,
  Ref,
} from "eumenes-curiosity";
export const ref = (id: string, version = "1"): Ref => ({ id, version });
export const point = (event: string, ordinal?: number): Point =>
  ordinal === undefined ? { event } : { event, ordinal };
export function observation(
  context: Context,
  event: string,
  value: number,
  id = event,
  ordinal?: number,
): Observation {
  return {
    context: { ...context },
    point: point(event, ordinal),
    source: ref(id),
    proof: "verified",
    observedAt: 40,
    origin: "measured",
    value,
  };
}
export const arrival = (input: EvaluationInput, value: number) =>
  observation(input.snapshot.context, "arrival", value, "log", 0);
export function fixture(mode: "A" | "B" | "C" = "C"): EvaluationInput {
  const context = {
    principal: "p",
    scope: "s",
    target: "session",
    trace: "t",
    clock: "monotonic",
    unit: "ms",
    condition: "lab",
  };
  const comparison = {
    purpose: "latency",
    metric: "duration",
    condition: "lab",
    baseline: 1900,
    direction: "min" as const,
  };
  const events = ["stop", "asr", "token", "ready", "play"];
  const observations = [0, 250, 650, 900, 1900].map((v, i) =>
    observation(context, events[i]!, v),
  );
  const definition = (id: string, start: Point, split: Point, end: Point): Definition => ({
    ...ref(id),
    purpose: comparison.purpose,
    start,
    split,
    end,
    instrumented: true,
    impact: 1,
    updates: [id + "-a", id + "-b"],
  });
  const mid = point("arrival", 0);
  const definitions = [
    {
      ...definition("main", point("ready"), mid, point("play")),
      before: "first",
      after: "second",
    },
    definition("first", point("ready"), point("send"), mid),
    definition("second", mid, point("receive"), point("play")),
  ];
  const direct: Method = {
    ...ref("read"),
    kind: "direct",
    sourceId: "log",
    scope: "s",
    permitted: true,
    cost: 1,
    events: ["send", "receive"],
    capability: "exact_lookup",
    input: "trace_and_ordinal",
    output: "number",
    unit: "ms",
  };
  const methods: Method[] = [direct];
  if (mode !== "C") direct.events.push("arrival");
  else
    methods.push({
      ...direct,
      id: "matcher",
      label: "trace join",
      kind: "reuse",
      events: ["arrival"],
      asset: {
        originalUse: "duplicate detection",
        rejectedBecause: "missing records",
        limitation: "incomplete_history",
        verification: ref("test"),
        verifiedVersion: "1",
      },
    });
  const trials =
    mode === "A"
      ? []
      : [1900, 1920, 1910].map((result, i) => ({
          ...comparison,
          result,
          operationId: "op" + i,
          hypothesisId: "h1",
          source: ref("run" + i),
          evidence: [],
          counterevidence: [],
        }));
  return {
    snapshot: {
      context,
      contractVersion: 1,
      asOf: 50,
      comparison,
      coverage: "complete",
      observations,
      definitions,
      methods,
      trials,
      roots: ["main"],
      hypotheses: [
        { id: "h1", intervalId: "main", longer: "before", decision: "change production" },
        { id: "h2", intervalId: "main", longer: "after", decision: "change transport" },
      ],
      sources: [...events, "log", "test", ...trials.map((t) => t.source.id)].map((id) =>
        ref(id),
      ),
    },
    limits: { maxNodes: 64, maxDepth: 1, maxCost: 2 },
  };
}
