import type { Comparison, Context, Derived, Point, Question, Ref } from "./contracts.js";

export function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
export function sorted(ids: string[]) {
  return [...new Set(ids)].sort(compare);
}
export const key = (...parts: unknown[]) => JSON.stringify(parts);
export const contextKey = (c: Context) =>
  key(c.principal, c.scope, c.target, c.trace, c.clock, c.unit, c.condition);
export const pointKey = (p: Point) => key(p.event, p.ordinal ?? null);
export const revision = (r: Ref): Ref => ({ id: r.id, version: r.version });
export const refKey = (r: Ref) => key(r.id, r.version);
export function references(...refs: Ref[]) {
  const unique = new Map(refs.map((r) => [refKey(r), revision(r)]));
  return [...unique.values()].sort((a, b) => compare(refKey(a), refKey(b)));
}
export function matches(a: Comparison, b: Comparison) {
  return (
    a.purpose === b.purpose &&
    a.metric === b.metric &&
    a.condition === b.condition &&
    a.direction === b.direction &&
    a.baseline === b.baseline
  );
}
export const questionId = (context: Context, point: Point) =>
  key("q", contextKey(context), pointKey(point));
export const valueId = (context: Context, intervalId: string, part: Derived["part"]) =>
  key("value", contextKey(context), intervalId, part);
export const sourceKey = (q: Pick<Question, "questionId" | "inputVersion">, sourceId: string) =>
  key(q.questionId, q.inputVersion, sourceId);

// Public candidates can cross JSON boundaries. Key insertion order is irrelevant.
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((k) => [k, item[k]]),
        )
      : item,
  );
}
