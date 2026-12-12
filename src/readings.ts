import type { Hold, Observation, Point, Ref, Snapshot } from "./contracts.js";
import { compare, contextKey, pointKey, refKey, references } from "./identity.js";

export function checkObservation(
  s: Snapshot,
  o: Observation,
  blocked: Set<string>,
  active?: Set<string>,
): Hold | undefined {
  if (contextKey(o.context) !== contextKey(s.context)) return "mismatch";
  if (blocked.has(o.source.id)) return "forgotten";
  const exists = active
    ? active.has(refKey(o.source))
    : s.sources.some((r) => refKey(r) === refKey(o.source));
  if (!exists) return "stale";
  if (o.observedAt > s.asOf || (o.expiresAt !== undefined && o.expiresAt <= s.asOf))
    return "expired";
  if (!Number.isFinite(o.value) || typeof o.proof !== "string" || !o.proof.trim())
    return "mismatch";
  if (o.origin === "hypothesis") return "not_measured";
}
export type Reading = { value: number; estimated: boolean; refs: Ref[] };
export function reader(s: Snapshot, blocked: Set<string>) {
  const byPoint = new Map<string, Observation[]>();
  const active = new Set(s.sources.map(refKey));
  const context = contextKey(s.context);
  for (const o of s.observations) {
    if (contextKey(o.context) !== context) continue;
    const k = pointKey(o.point);
    const rows = byPoint.get(k) ?? [];
    rows.push(o);
    byPoint.set(k, rows);
  }
  function select(rows: Observation[] | undefined): Reading | Hold {
    if (!rows) return "unmeasured";
    const errors: Hold[] = [];
    const usable = rows.filter((o) => {
      const error = checkObservation(s, o, blocked, active);
      if (error) errors.push(error);
      return !error;
    });
    if (!usable.length) return errors.sort(compare)[0]!;
    const measured = usable.filter((o) => o.origin === "measured");
    const used = measured.length ? measured : usable;
    const value = used[0]!.value;
    if (used.some((o) => o.value !== value)) return "contradiction";
    return {
      value,
      estimated: !measured.length,
      refs: references(...used.map((o) => o.source)),
    };
  }
  const cache = new Map<string, Reading | Hold>();
  return (p: Point) => {
    const id = pointKey(p);
    let result = cache.get(id);
    if (result === undefined) {
      result = select(byPoint.get(id));
      cache.set(id, result);
    }
    return result;
  };
}
