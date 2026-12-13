import type { Answer, Proposal, Target, World } from "eumenes-curiosity/graph";
import { bool, claim, method, ref, world } from "./graph.js";
export const anchor: Target = {
  subject: "audio",
  predicate: "recorded",
  kind: "boolean",
  period: "trace-1",
};
export const slowest: Target = { ...anchor, predicate: "longest", kind: "string" };
export const text = (value: string): Answer => ({ kind: "string", value });
export function forecast(target: Target, values: Answer[], id = "latency"): Proposal {
  return {
    anchor,
    basis: [ref("notes")],
    caseRef: ref(id),
    recordedAt: 9,
    target,
    alternatives: values.map((prediction, i) => ({
      id: "h" + i,
      prediction,
      decision: "action-" + i,
    })),
  };
}
export function traceWorld(): World {
  const w = world();
  w.edges = [];
  w.claims = [claim(anchor, bool(true), "notes")];
  w.proposals = [forecast(slowest, [text("server"), text("client")])];
  w.methods = [
    method(slowest, "first"),
    { ...method(slowest, "second", "plan"), origins: [ref("desk")] },
    method(slowest, "third", "test"),
  ];
  return w;
}
