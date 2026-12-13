/** Current, host-verified source revisions belong to exactly one snapshot context. */
export type Ref = { id: string; version: string };
export type Asset = {
  originalUse: string;
  rejectedBecause: string;
  limitation: "incomplete_history" | "inexact_match";
  verification: Ref;
  verifiedVersion: string;
};

/** `reason` is a field path such as "world.scope", never an input value. */
export function valid(ok: unknown, reason?: string): asserts ok {
  if (!ok)
    throw new TypeError(
      reason ? `Invalid curiosity input: ${reason}` : "Invalid curiosity input",
    );
}

export const named = (x: unknown): x is string =>
  typeof x === "string" &&
  // A printable ASCII first character is never whitespace, so skip trimming.
  ((x.charCodeAt(0) > 32 && x.charCodeAt(0) < 127) || !!x.trim());

export function validRef(r: Ref) {
  return (
    !!r &&
    typeof r === "object" &&
    !Array.isArray(r) &&
    named(r.id) &&
    named(r.version)
  );
}

export function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sorted<T extends string>(ids: T[]): T[] {
  if (ids.length < 2) return [...ids];
  const unique = [...new Set(ids)];
  if (unique.length < 2) return unique;
  // Without a comparator strings sort by UTF-16 code units, exactly as `compare` does.
  return unique.every((id) => typeof id === "string") ? unique.sort() : unique.sort(compare);
}

export const key = (...parts: unknown[]) => JSON.stringify(parts);
export const revision = (r: Ref): Ref => ({ id: r.id, version: r.version });
export const refKey = (r: Ref) => key(r.id, r.version);
export function references(...refs: Ref[]) {
  const unique = new Map(refs.map((r) => [refKey(r), revision(r)]));
  return [...unique.values()].sort((a, b) => compare(refKey(a), refKey(b)));
}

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
