import { compare, refKey, references, sorted } from "../shared.js";
import { groundedClaims } from "./learning.js";
import {
  assess,
  isLiveVerified,
  manyEntityKey,
  memberTarget,
  ordered,
  propositionId,
  refsOf,
  sameScope,
} from "./model.js";
import type { Run } from "./run.js";
import type { Answer, Claim, Ref } from "./types.js";

/** Facts, plus consistent member boolean propositions for every "many" fact. */
export function ingestClaims(run: Run) {
  const { world } = run;
  const live = ordered(world.claims, run.canon).filter(
    (c) =>
      (!c.scope || sameScope(world.scope, c.scope)) &&
      run.current(c.source) &&
      (!c.roots || c.roots.every(run.current)) &&
      c.observedAt <= world.asOf,
  );
  const grounded = groundedClaims(live, world.asOf);
  for (const c of grounded) {
    const id = propositionId(world.scope, c.target);
    if (!run.fitsId(id)) continue;
    run.add(c, id);
  }
  const manyNodes = [...run.nodes.values()]
    .filter((n) => n.target.many && n.target.kind === "entity")
    .sort((a, b) => compare(a.id, b.id));
  const standaloneByManyKey = new Map<string, Map<string, Claim[]>>();
  const syntheticByMemberId = new Map<string, Claim[]>();
  if (manyNodes.length) {
    for (const c of grounded) {
      if (c.target.kind !== "boolean" || c.target.object === undefined) continue;
      const manyKey = manyEntityKey(c.target);
      let byEntity = standaloneByManyKey.get(manyKey);
      if (!byEntity) {
        byEntity = new Map();
        standaloneByManyKey.set(manyKey, byEntity);
      }
      const list = byEntity.get(c.target.object) ?? [];
      list.push(c);
      byEntity.set(c.target.object, list);
    }
    for (const n of manyNodes) {
      const liveVerified = n.evidence.filter((c) => isLiveVerified(c, world.asOf));
      const topPriority = liveVerified.reduce(
        (m, c) => Math.max(m, c.priority ?? 0),
        -Infinity,
      );
      const topClaims = liveVerified.filter((c) => (c.priority ?? 0) === topPriority);
      const exhaustiveBySource = new Map<
        string,
        { key: string; members: Set<string>; claim?: Claim }
      >();
      for (const c of topClaims) {
        if (c.value.kind !== "entity") continue;
        const sk = refKey(c.source);
        const entry = exhaustiveBySource.get(sk) ?? {
          key: sk,
          members: new Set<string>(),
        };
        entry.members.add(c.value.entityId);
        if (c.exhaustive === true && !entry.claim) entry.claim = c;
        exhaustiveBySource.set(sk, entry);
      }
      const exhaustiveSources = [...exhaustiveBySource.values()]
        .filter((e): e is { key: string; members: Set<string>; claim: Claim } => !!e.claim)
        .sort((a, b) => compare(a.key, b.key));
      const standaloneMap = standaloneByManyKey.get(manyEntityKey(n.target));
      const entityIds = new Set<string>();
      for (const c of n.evidence)
        if (c.value.kind === "entity") entityIds.add(c.value.entityId);
      if (standaloneMap) for (const eid of standaloneMap.keys()) entityIds.add(eid);
      const relevantEntities = sorted([...entityIds]);
      const addSynthetic = (memberClaim: Claim, memberId: string) => {
        const list = syntheticByMemberId.get(memberId) ?? [];
        list.push(memberClaim);
        syntheticByMemberId.set(memberId, list);
        if (run.fitsId(memberId)) run.add(memberClaim, memberId);
      };
      for (const c of n.evidence) {
        if (c.value.kind !== "entity") continue;
        if (
          isLiveVerified(c, world.asOf) &&
          topPriority > -Infinity &&
          (c.priority ?? 0) < topPriority &&
          !exhaustiveSources.length
        )
          continue;
        const member = memberTarget(n.target, c.value.entityId);
        const memberId = run.idOf(member);
        const { exhaustive: _, ...baseClaim } = c;
        addSynthetic(
          { ...baseClaim, target: member, value: { kind: "boolean", value: true } },
          memberId,
        );
      }
      for (const src of exhaustiveSources) {
        const { exhaustive: _, ...baseClaim } = src.claim;
        for (const entityId of relevantEntities) {
          if (src.members.has(entityId)) continue;
          const member = memberTarget(n.target, entityId);
          const memberId = run.idOf(member);
          addSynthetic(
            { ...baseClaim, target: member, value: { kind: "boolean", value: false } },
            memberId,
          );
        }
      }
    }
  }
  for (const n of run.nodes.values())
    Object.assign(n, assess(n.target, n.evidence, world.asOf));
  for (const n of manyNodes) {
    const standaloneMap = standaloneByManyKey.get(manyEntityKey(n.target));
    if (standaloneMap) {
      const originallySettled = n.status === "settled";
      const originallyDisputed = n.status === "disputed";
      if (!originallyDisputed) {
        let disputed = false;
        let reopened = false;
        const removed = new Set<string>();
        const added: Answer[] = [];
        const extraBasis: Ref[] = [];
        for (const entityId of sorted([...standaloneMap.keys()])) {
          const rawStandalone = standaloneMap.get(entityId)!;
          const standaloneLive = rawStandalone.filter((c) => isLiveVerified(c, world.asOf));
          if (!standaloneLive.length) continue;
          const member = memberTarget(n.target, entityId);
          const memberId = run.idOf(member);
          const existing = run.nodes.get(memberId);
          const memberOutcome = existing
            ? { status: existing.status, answers: existing.answers }
            : assess(
                member,
                ordered(
                  [...rawStandalone, ...(syntheticByMemberId.get(memberId) ?? [])],
                  run.canon,
                ),
                world.asOf,
              );
          const inAnswers = n.answers.some(
            (a) => a.kind === "entity" && a.entityId === entityId,
          );
          if (inAnswers) {
            if (memberOutcome.status === "disputed") {
              disputed = true;
              extraBasis.push(...standaloneLive.flatMap(refsOf));
            } else if (
              memberOutcome.status === "settled" &&
              memberOutcome.answers.some((a) => a.kind === "boolean" && !a.value)
            ) {
              removed.add(entityId);
              if (originallySettled) reopened = true;
              extraBasis.push(...standaloneLive.flatMap(refsOf));
            }
          } else if (standaloneLive.some((c) => c.value.kind === "boolean" && c.value.value)) {
            if (memberOutcome.status === "disputed" && originallySettled) {
              disputed = true;
              extraBasis.push(...standaloneLive.flatMap(refsOf));
            } else if (
              memberOutcome.status === "settled" &&
              memberOutcome.answers.some((a) => a.kind === "boolean" && a.value)
            ) {
              added.push({ kind: "entity", entityId });
              if (originallySettled) reopened = true;
              extraBasis.push(...standaloneLive.flatMap(refsOf));
            }
          }
        }
        if (extraBasis.length) n.basis = references(...n.basis, ...extraBasis);
        if (disputed) {
          n.status = "disputed";
          n.answers = [];
        } else {
          if (removed.size)
            n.answers = n.answers.filter(
              (a) => !(a.kind === "entity" && removed.has(a.entityId)),
            );
          if (added.length) n.answers = ordered([...n.answers, ...added]);
          if (reopened && n.status === "settled") n.status = "open";
        }
      }
    }
    for (const a of n.answers)
      if (a.kind === "entity") {
        const member = run.nodes.get(run.idOf(memberTarget(n.target, a.entityId)));
        if (member) run.connect(n, member, "member");
      }
  }
}
