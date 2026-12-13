import { sorted, valid } from "../shared.js";
import { accepts, named, validRef, validTarget } from "./model.js";
import type {
  Answer,
  Catalog,
  CatalogSpec,
  GroundedProposalInput,
  GroundingResult,
  PredicateSpec,
  Proposal,
  Target,
} from "./types.js";

const PREDICATE_KINDS = ["boolean", "string", "entity", "number"] as const;
const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase();

/** Grounding adapter mapping LLM-friendly labels and aliases onto strict Catalog targets. */
export function createCatalog(spec: CatalogSpec): Catalog {
  valid(spec && Array.isArray(spec.predicates), "catalog.predicates");
  const byPredicate = new Map<string, PredicateSpec>();
  const predicateAliases = new Map<string, Set<string>>();
  const addAlias = (map: Map<string, Set<string>>, alias: string, canonicalName: string) => {
    const k = norm(alias);
    const set = map.get(k) ?? new Set<string>();
    set.add(canonicalName);
    map.set(k, set);
  };
  for (const p of spec.predicates) {
    valid(p && named(p.predicate), "catalog.predicates.predicate");
    valid(PREDICATE_KINDS.includes(p.kind), "catalog.predicates.kind");
    valid(
      p.kind === "number" ? named(p.unit) : p.unit === undefined,
      "catalog.predicates.unit",
    );
    valid(p.many === undefined || typeof p.many === "boolean", "catalog.predicates.many");
    valid(
      p.aliases === undefined || (Array.isArray(p.aliases) && p.aliases.every(named)),
      "catalog.predicates.aliases",
    );
    valid(!byPredicate.has(p.predicate), "catalog.predicates");
    const copy: PredicateSpec = {
      predicate: p.predicate,
      kind: p.kind,
      ...(p.unit !== undefined ? { unit: p.unit } : {}),
      ...(p.many !== undefined ? { many: p.many } : {}),
      ...(p.aliases?.length ? { aliases: [...p.aliases] } : {}),
    };
    byPredicate.set(p.predicate, copy);
    addAlias(predicateAliases, p.predicate, p.predicate);
    for (const a of p.aliases ?? []) addAlias(predicateAliases, a, p.predicate);
  }

  valid(
    spec.entities === undefined ||
      (!!spec.entities && typeof spec.entities === "object" && !Array.isArray(spec.entities)),
    "catalog.entities",
  );
  const entities = new Map<string, string[]>();
  const entityAliases = new Map<string, Set<string>>();
  for (const [id, aliases] of Object.entries(spec.entities ?? {})) {
    valid(named(id), "catalog.entities");
    valid(Array.isArray(aliases) && aliases.every(named), "catalog.entities");
    entities.set(id, [...aliases]);
    addAlias(entityAliases, id, id);
    for (const a of aliases) addAlias(entityAliases, a, id);
  }

  valid(
    spec.analogyKeys === undefined ||
      (Array.isArray(spec.analogyKeys) && spec.analogyKeys.every(named)),
    "catalog.analogyKeys",
  );
  const analogySet = spec.analogyKeys ? new Set(spec.analogyKeys) : undefined;

  const resolveEntity = (
    raw: string,
  ): { ok: true; id: string } | { ok: false; reason: "ambiguous_entity" | "invalid_value" } => {
    if (!named(raw)) return { ok: false, reason: "invalid_value" };
    const hits = entityAliases.get(norm(raw));
    if (hits && hits.size > 1) return { ok: false, reason: "ambiguous_entity" };
    if (hits && hits.size === 1) return { ok: true, id: [...hits][0]! };
    return { ok: true, id: raw.trim() };
  };

  const resolveAnswer = (
    a: Answer,
  ):
    | { ok: true; answer: Answer }
    | { ok: false; reason: "ambiguous_entity" | "invalid_value" } => {
    if (!a || typeof a !== "object") return { ok: false, reason: "invalid_value" };
    if (a.kind !== "entity") return { ok: true, answer: a };
    const resolved = resolveEntity(a.entityId);
    if (!resolved.ok) return resolved;
    return { ok: true, answer: { kind: "entity", entityId: resolved.id } };
  };

  return {
    groundProposal(input: GroundedProposalInput): GroundingResult {
      if (!input || !named(input.predicate))
        return { status: "held", reason: "unknown_predicate" };
      const predHits = predicateAliases.get(norm(input.predicate));
      if (!predHits || !predHits.size) return { status: "held", reason: "unknown_predicate" };
      if (predHits.size > 1) return { status: "held", reason: "ambiguous_predicate" };
      const pSpec = byPredicate.get([...predHits][0]!)!;

      if (input.analogyKey !== undefined) {
        if (!named(input.analogyKey)) return { status: "held", reason: "invalid_value" };
        if (analogySet && !analogySet.has(input.analogyKey))
          return { status: "held", reason: "unknown_analogy" };
        if (!input.caseRef || input.recordedAt === undefined)
          return { status: "held", reason: "invalid_value" };
      }

      const subject = resolveEntity(input.subject);
      if (!subject.ok) return { status: "held", reason: subject.reason };

      let objectId: string | undefined;
      if (input.object !== undefined) {
        if (pSpec.kind !== "boolean") return { status: "held", reason: "invalid_value" };
        const obj = resolveEntity(input.object);
        if (!obj.ok) return { status: "held", reason: obj.reason };
        objectId = obj.id;
      }

      if (
        !validTarget(input.anchor) ||
        (input.condition !== undefined && !named(input.condition)) ||
        (input.period !== undefined && !named(input.period)) ||
        !Array.isArray(input.basis) ||
        !input.basis.length ||
        !input.basis.every(validRef) ||
        (input.caseRef !== undefined && !validRef(input.caseRef)) ||
        (input.recordedAt !== undefined && !Number.isFinite(input.recordedAt)) ||
        (input.learningKey !== undefined &&
          (!named(input.learningKey) || !input.caseRef || input.recordedAt === undefined)) ||
        (input.hypothesisIds !== undefined &&
          (!input.caseRef ||
            !Array.isArray(input.hypothesisIds) ||
            !input.hypothesisIds.every(named) ||
            new Set(input.hypothesisIds).size !== input.hypothesisIds.length)) ||
        (input.premises !== undefined &&
          (!Array.isArray(input.premises) ||
            !input.premises.length ||
            !input.premises.every(
              (d) =>
                d &&
                validRef(d.source) &&
                named(d.proof) &&
                validTarget(d.target) &&
                accepts(d.target, d.value) &&
                input.basis.some((b) => b.id === d.source.id && b.version === d.source.version),
            ))) ||
        (input.comparison !== undefined && !named(input.comparison)) ||
        (input.trials !== undefined &&
          (!Array.isArray(input.trials) ||
            !input.trials.every(
              (t) =>
                t &&
                validRef(t.source) &&
                [t.operationId, t.hypothesisId, t.comparison].every(named) &&
                ["unchanged", "improved", "evidence", "refuted"].includes(t.outcome),
            )))
      )
        return { status: "held", reason: "invalid_value" };

      const target: Target = {
        subject: subject.id,
        predicate: pSpec.predicate,
        kind: pSpec.kind,
        ...(pSpec.unit !== undefined ? { unit: pSpec.unit } : {}),
        ...(pSpec.many !== undefined ? { many: pSpec.many } : {}),
        ...(objectId !== undefined ? { object: objectId } : {}),
        ...(input.condition !== undefined ? { condition: input.condition.trim() } : {}),
        ...(input.period !== undefined ? { period: input.period.trim() } : {}),
      };

      let assumption: Answer | undefined;
      if (input.assumption !== undefined) {
        const res = resolveAnswer(input.assumption);
        if (!res.ok) return { status: "held", reason: res.reason };
        if (!accepts(target, res.answer)) return { status: "held", reason: "invalid_value" };
        assumption = { ...res.answer };
      }

      let alternatives: Proposal["alternatives"];
      if (input.alternatives !== undefined) {
        if (!Array.isArray(input.alternatives))
          return { status: "held", reason: "invalid_value" };
        alternatives = [];
        const seenAltIds = new Set<string>();
        for (const alt of input.alternatives) {
          if (
            !alt ||
            !named(alt.id) ||
            !named(alt.decision) ||
            seenAltIds.has(alt.id) ||
            (alt.decisionId !== undefined && !named(alt.decisionId)) ||
            (input.hypothesisIds && !input.hypothesisIds.includes(alt.id))
          )
            return { status: "held", reason: "invalid_value" };
          seenAltIds.add(alt.id);
          const res = resolveAnswer(alt.prediction);
          if (!res.ok) return { status: "held", reason: res.reason };
          if (!accepts(target, res.answer)) return { status: "held", reason: "invalid_value" };
          if (
            alt.interval !== undefined &&
            (!alt.interval ||
              typeof alt.interval !== "object" ||
              res.answer.kind !== "number" ||
              !Number.isFinite(alt.interval.min) ||
              !Number.isFinite(alt.interval.max) ||
              alt.interval.min > res.answer.value ||
              res.answer.value > alt.interval.max)
          )
            return { status: "held", reason: "invalid_value" };
          alternatives.push({
            ...alt,
            prediction: { ...res.answer },
            ...(alt.interval !== undefined
              ? { interval: { min: alt.interval.min, max: alt.interval.max } }
              : {}),
          });
        }
      }

      const proposal: Proposal = {
        anchor: { ...input.anchor },
        basis: input.basis.map((r) => ({ id: r.id, version: r.version })),
        target,
        ...(input.caseRef !== undefined
          ? { caseRef: { id: input.caseRef.id, version: input.caseRef.version } }
          : {}),
        ...(input.recordedAt !== undefined ? { recordedAt: input.recordedAt } : {}),
        ...(input.learningKey !== undefined ? { learningKey: input.learningKey } : {}),
        ...(input.analogyKey !== undefined ? { analogyKey: input.analogyKey } : {}),
        ...(input.hypothesisIds !== undefined
          ? { hypothesisIds: [...input.hypothesisIds] }
          : {}),
        ...(input.premises !== undefined
          ? {
              premises: input.premises.map((d) => ({
                target: { ...d.target },
                value: { ...d.value },
                source: { id: d.source.id, version: d.source.version },
                proof: d.proof,
              })),
            }
          : {}),
        ...(assumption !== undefined ? { assumption } : {}),
        ...(alternatives !== undefined ? { alternatives } : {}),
        ...(input.comparison !== undefined ? { comparison: input.comparison } : {}),
        ...(input.trials !== undefined
          ? {
              trials: input.trials.map((t) => ({
                ...t,
                source: { id: t.source.id, version: t.source.version },
              })),
            }
          : {}),
      };
      return { status: "grounded", proposal };
    },

    schema() {
      return {
        predicates: sorted([...byPredicate.keys()]).map((k) => {
          const p = byPredicate.get(k)!;
          return { ...p, ...(p.aliases ? { aliases: [...p.aliases] } : {}) };
        }),
        entities: sorted([...entities.keys()]).map((id) => ({
          id,
          aliases: [...entities.get(id)!],
        })),
        analogyKeys: sorted([...(analogySet ?? [])]),
      };
    },
  };
}
