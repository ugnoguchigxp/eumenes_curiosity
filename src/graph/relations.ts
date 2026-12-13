import { canonical, key } from "../shared.js";
import { assess, propositionId, truth } from "./model.js";
import { expired, type Run, type Task } from "./run.js";
import type { GraphScope, Relationship, Requirement, Target } from "./types.js";

export function relationshipTarget(
  scope: GraphScope,
  e: Relationship,
  idOf: (t: Target) => string = (t) => propositionId(scope, t),
): Target {
  return {
    subject: e.from,
    predicate: e.relation,
    object: e.to,
    kind: "boolean",
    ...(e.period ? { period: e.period } : {}),
    ...(e.condition
      ? { condition: canonical([idOf(e.condition.target), e.condition.equals ?? null]) }
      : {}),
  };
}

export function edgeRequirements(e: Relationship): Requirement[] {
  return (
    e.requires ??
    (e.relation === "depends_on"
      ? [
          {
            target: {
              subject: e.to,
              predicate: "available",
              kind: "boolean",
              ...(e.period ? { period: e.period } : {}),
            },
            equals: { kind: "boolean", value: true },
          },
        ]
      : [])
  );
}

/** Store relations as first-class propositions even with no retrieval method. */
export function ingestRelationships(run: Run, edges: Relationship[]) {
  const { world } = run;
  const disputed = new Set<string>();
  const ids: string[] = [];
  const targets = edges.map((e) => relationshipTarget(world.scope, e, (t) => run.idOf(t)));
  for (const t of targets) ids.push(run.idOf(t));
  // A condition may itself be a relationship. Finish all evidence for the
  // prerequisite before consulting it, including competing sources. Admission
  // in dependency order also avoids a provisional history entry across pages.
  const pending = new Map<string, number>();
  const waiting = new Map<string, number[]>();
  const queue: number[] = [];
  if (edges.some((e) => e.condition)) {
    for (const id of ids) pending.set(id, (pending.get(id) ?? 0) + 1);
    for (const [i, e] of edges.entries()) {
      const dep = e.condition && run.idOf(e.condition.target);
      if (!dep || !pending.has(dep)) queue.push(i);
      else {
        const group = waiting.get(dep) ?? [];
        group.push(i);
        waiting.set(dep, group);
      }
    }
  } else for (const i of edges.keys()) queue.push(i);
  const ingest = (i: number, grounded: boolean) => {
    const e = edges[i]!,
      target = targets[i]!;
    if (!run.fits(target)) return;
    const node = run.ensure(target);
    const condition = e.condition ? run.nodes.get(run.idOf(e.condition.target)) : undefined;
    const applies =
      !e.condition || (condition && truth(condition, e.condition.equals) === "satisfied");
    const adopted =
      grounded &&
      applies &&
      (!e.status || e.status === "active") &&
      (!e.freshness || e.freshness === "fresh");
    run.add({
      target,
      value: { kind: "boolean", value: true },
      origin: adopted ? "verified" : "hypothesis",
      source: e.source,
      observedAt: e.observedAt ?? (world.asOf < 0 ? Number.MIN_SAFE_INTEGER : 0),
      proof: key(e.id, e.version),
      ...(e.expiresAt !== undefined ? { expiresAt: e.expiresAt } : {}),
    });
    Object.assign(node, assess(node.target, node.evidence, world.asOf));
    if (e.status === "disputed" && !expired(e, world.asOf)) disputed.add(node.id);
    if (disputed.has(node.id)) {
      node.status = "disputed";
      node.answers = [];
    }
  };
  for (const i of queue) {
    ingest(i, true);
    if (!pending.size) continue;
    const id = ids[i]!,
      count = pending.get(id)! - 1;
    if (count) pending.set(id, count);
    else {
      pending.delete(id);
      for (const child of waiting.get(id) ?? []) queue.push(child);
    }
  }
  // No member of an unsupported cycle can certify the others.
  if (queue.length < edges.length) {
    const complete = new Set(queue);
    for (const i of edges.keys()) if (!complete.has(i)) ingest(i, false);
  }
  return ids;
}

/** One task per stored relationship: attach its condition, then its requirements. */
export function edgeTasks(run: Run, edges: Relationship[], ids: string[]): Task[] {
  const { world } = run;
  const tasks: Task[] = [];
  for (const [i, e] of edges.entries()) {
    const parentId = ids[i]!;
    if (!run.nodes.has(parentId)) continue;
    tasks.push({
      id: key("edge", e.id),
      apply() {
        // The validated cursor prefix can replace the object for this ID.
        // Attach the condition and its hold to the active record.
        const parent = run.nodes.get(parentId)!;
        if (e.condition) {
          if (!run.fits(e.condition.target)) return;
          const test =
            run.nodes.get(run.idOf(e.condition.target)) ??
            run.need(e.condition.target, "condition", [e.source], e.impact);
          run.connect(parent, test, "condition", e.id, e.condition.equals);
          const state = truth(test, e.condition.equals);
          if (state !== "satisfied") {
            parent.reasons.push(state === "violated" ? "inapplicable" : "conditional");
            return;
          }
        }
        if (
          (e.status !== undefined && e.status !== "active") ||
          (e.freshness !== undefined && e.freshness !== "fresh") ||
          expired(e, world.asOf) ||
          parent.status !== "settled" ||
          !parent.answers.some((a) => a.kind === "boolean" && a.value)
        )
          return;
        const requested = edgeRequirements(e);
        for (const r of requested) {
          if (!run.fits(r.target)) return;
          const child = run.need(r.target, "dependency", [e.source], e.impact);
          run.connect(parent, child, "requires", e.id, r.equals);
        }
      },
    });
  }
  return tasks;
}
