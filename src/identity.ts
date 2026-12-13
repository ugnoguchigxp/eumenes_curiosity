import type { Comparison, Context, Derived, Point, Question } from "./contracts.js";
import { key } from "./shared.js";
export { canonical, compare, key, refKey, references, revision, sorted } from "./shared.js";

export const contextKey = (c: Context) =>
  key(c.principal, c.scope, c.target, c.trace, c.clock, c.unit, c.condition);
export const pointKey = (p: Point) => key(p.event, p.ordinal ?? null);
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
