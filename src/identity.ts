import type { Comparison, Context, Derived, Point, Question, Ref } from "./contracts.js";

export function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
export function sorted(ids: string[]) {
  if (ids.length < 2) return [...ids];
  const unique = [...new Set(ids)];
  if (unique.length < 2) return unique;
  // Without a comparator strings sort by UTF-16 code units, exactly as `compare` does.
  return unique.every((id) => typeof id === "string") ? unique.sort() : unique.sort(compare);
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
function canonicalSlow(value: unknown): string {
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

const unsupported = new Error("canonical fast path unsupported");

function sortedKeys(item: object) {
  const keys = Object.keys(item);
  if (keys.length > 12) return keys.sort();
  for (let i = 1; i < keys.length; i++) {
    const k = keys[i]!;
    let j = i - 1;
    for (; j >= 0 && keys[j]! > k; j--) keys[j + 1] = keys[j]!;
    keys[j + 1] = k;
  }
  return keys;
}

/**
 * Rebuilds plain JSON data with sorted keys so one native `JSON.stringify` yields
 * exactly what `canonicalSlow` does. Anything whose output could differ (toJSON,
 * integer-like keys, which `Object.fromEntries` would reorder, and `__proto__`)
 * bails out to the slow path.
 */
function sortedCopy(v: unknown, depth: number): unknown {
  if (v === null || typeof v !== "object") return v;
  if (depth > 64 || typeof (v as { toJSON?: unknown }).toJSON === "function") throw unsupported;
  if (Array.isArray(v)) return v.map((x) => sortedCopy(x, depth + 1));
  const item = v as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const k of sortedKeys(item)) {
    const c = k.charCodeAt(0);
    if ((c >= 48 && c <= 57) || k === "__proto__") throw unsupported;
    copy[k] = sortedCopy(item[k], depth + 1);
  }
  return copy;
}

export function canonical(value: unknown): string {
  if (value !== null && typeof value === "object") {
    try {
      return JSON.stringify(sortedCopy(value, 0));
    } catch (e) {
      if (e !== unsupported) throw e;
    }
  }
  return canonicalSlow(value);
}
