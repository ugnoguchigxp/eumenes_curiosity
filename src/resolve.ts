import type { Hold, Resolution, ResolveInput } from "./contracts.js";
import { evaluate } from "./evaluate.js";
import { canonical, contextKey, pointKey, refKey, sourceKey } from "./identity.js";
import { checkObservation } from "./readings.js";
import { context, point, valid } from "./validate.js";

export function resolve({ candidate, current, result, limits }: ResolveInput): Resolution {
  const reject = (reason: Hold): Resolution => ({
    status: "rejected",
    reason,
    attempt: {
      operationKey: candidate.operationKey,
      sourceKey: sourceKey(candidate, candidate.method.source.id),
      reason,
    },
  });
  const e = evaluate({ ...current, limits });
  if (e.status !== "candidate" || canonical(e.candidate) !== canonical(candidate))
    return reject("stale");
  const { check, method, operationKey } = e.candidate;
  if (result.operationKey !== operationKey || refKey(result.method) !== refKey(method))
    return reject("mismatch");
  if (result.status === "failed") {
    valid(["unmeasured", "unavailable", "contradiction", "expired"].includes(result.reason));
    return reject(result.reason);
  }
  valid(result.status === "found");
  const o = result.observation,
    s = current.snapshot;
  if (
    !context(o.context) ||
    !point(o.point) ||
    pointKey(o.point) !== pointKey(check.point) ||
    contextKey(o.context) !== contextKey(check.context) ||
    refKey(o.source) !== refKey(method.source) ||
    !Number.isFinite(o.observedAt) ||
    (o.expiresAt !== undefined && !Number.isFinite(o.expiresAt))
  )
    return reject("mismatch");
  if (o.origin !== "measured") return reject("not_measured");
  const error = checkObservation(s, o, new Set(e.state.blocked));
  if (error) return reject(error);
  if (o.value < check.min || o.value > check.max) return reject("mismatch");
  const next = evaluate({
    ...current,
    previous: current.previous ?? e.state,
    limits,
    snapshot: { ...s, observations: [...s.observations, o] },
  });
  return { status: "proposed", observation: o, next };
}
