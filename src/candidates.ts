import type { Question, Snapshot } from "./contracts.js";
import { compare, key, references, sorted } from "./identity.js";
import { explain } from "./alternatives.js";

export function merge(s: Snapshot, questions: Question[], blocked: Set<string>) {
  const groups = new Map<string, Question[]>();
  for (const q of questions) {
    const rows = groups.get(q.questionId) ?? [];
    rows.push(q);
    groups.set(q.questionId, rows);
  }
  const merged: Question[] = [];
  for (const rows of groups.values()) {
    const q = rows[0]!;
    const check = {
      ...q.check,
      min: Math.max(...rows.map((x) => x.check.min)),
      max: Math.min(...rows.map((x) => x.check.max)),
    };
    const combined = {
      ...q,
      check,
      inputVersion: key(sorted(rows.map((x) => x.inputVersion))),
      evidence: references(...rows.flatMap((x) => x.evidence)),
      definitions: references(...rows.flatMap((x) => x.definitions)),
      intervalIds: sorted(rows.flatMap((x) => x.intervalIds)),
      impact: Math.max(...rows.map((x) => x.impact)),
      updates: sorted(rows.flatMap((x) => x.updates)),
    };
    merged.push(explain(s, combined, blocked));
  }
  return merged.sort((a, b) => b.impact - a.impact || compare(a.questionId, b.questionId));
}
