import { canonical, compare, refKey, valid } from "../shared.js";
import { named } from "./model.js";
import { validateAttempts } from "./run.js";
import type { Graph, Inquiry, Policy, RankingReason, Selection } from "./types.js";

export function compareInquiryPriority(a: Inquiry, b: Inquiry): number {
  return (
    b.impact - a.impact ||
    b.contrasts.length - a.contrasts.length ||
    b.affects.length - a.affects.length ||
    a.method.cost - b.method.cost
  );
}

export function compareInquiry(a: Inquiry, b: Inquiry): number {
  return compareInquiryPriority(a, b) || compare(a.questionId, b.questionId);
}

type Choice = { inquiry: Inquiry; predictions: string[] };
type Ranking = NonNullable<Selection["ranking"]>;
type Score = { solved: number; pairs: number; cost: number; choice?: Choice };
const terminal = (count: number): Score => ({
  solved: Number(count === 1),
  pairs: (count * (count - 1)) / 2,
  cost: 0,
});
function split(ids: number[], option: Choice) {
  const groups = new Map<string, number[]>();
  for (const i of ids) {
    const k = option.predictions[i]!;
    const bucket = groups.get(k) ?? [];
    bucket.push(i);
    groups.set(k, bucket);
  }
  return [...groups.values()];
}
function smaller(a: Score, b: Score) {
  return (
    b.solved - a.solved ||
    a.pairs - b.pairs ||
    a.cost - b.cost ||
    compare(a.choice?.inquiry.questionId ?? "", b.choice?.inquiry.questionId ?? "")
  );
}

// The only hypothetical operations here are partitions of a small array of
// hypothesis IDs. A previously used test is constant within its branch.
function search(ids: number[], options: Choice[], depth: number, limit: number) {
  const memo = new Map<string, Score>();
  let states = 0,
    exhausted = false;
  function solve(set: number[], left: number): Score {
    if (!left || set.length <= 1 || exhausted) return terminal(set.length);
    const key = left + "|" + set.join(",");
    const cached = memo.get(key);
    if (cached) return cached;
    if (states >= limit) {
      exhausted = true;
      return terminal(set.length);
    }
    states++;
    let best = terminal(set.length);
    for (const choice of options) {
      const branches = split(set, choice);
      if (branches.length <= 1) continue;
      const score: Score = { choice, solved: 0, pairs: 0, cost: set.length };
      for (const branch of branches) {
        const s = solve(branch, left - 1);
        score.solved += s.solved;
        score.pairs += s.pairs;
        score.cost += s.cost;
      }
      if (smaller(score, best) < 0) best = score;
    }
    memo.set(key, best);
    return best;
  }
  const best = solve(ids, depth);
  return { choice: exhausted ? undefined : best.choice, states };
}

function informationGain(sizes: number[], total: number): number {
  let ig = 0;
  for (const s of sizes) {
    if (s > 0) {
      const p = s / total;
      ig -= p * Math.log2(p);
    }
  }
  return ig;
}

export function checkPolicy(policy: Policy) {
  valid(!!policy && typeof policy === "object", "policy");
  valid(
    !policy.strategy || ["legacy", "balance", "deadline", "value"].includes(policy.strategy),
    "policy.strategy",
  );
  valid(
    policy.focus === undefined || ["all", "practical", "epistemic"].includes(policy.focus),
    "policy.focus",
  );
  for (const [field, list] of [
    ["policy.pending", policy.pending],
    ["policy.completed", policy.completed],
  ] as const)
    valid(list === undefined || (Array.isArray(list) && list.every(named)), field);
  for (const value of [policy.remainingChecks, policy.maxSearchStates])
    valid(value === undefined || (Number.isSafeInteger(value) && value >= 0), "policy.limit");
  for (const value of [policy.remainingBudget, policy.unavailableBackoff])
    valid(value === undefined || (Number.isFinite(value) && value >= 0), "policy.limit");
  valid(policy.deadlineAt === undefined || Number.isFinite(policy.deadlineAt), "policy.limit");
  if (policy.ledger !== undefined) {
    valid(policy.ledger && typeof policy.ledger === "object", "policy.ledger");
    for (const [field, list] of [
      ["policy.ledger.pending", policy.ledger.pending],
      ["policy.ledger.completed", policy.ledger.completed],
      ["policy.ledger.blocked", policy.ledger.blocked],
    ] as const)
      valid(list === undefined || (Array.isArray(list) && list.every(named)), field);
    validateAttempts(policy.ledger.attempts, "policy.ledger.attempts");
  }
}
export function rank(
  graph: Graph,
  viable: Inquiry[],
  policy: Policy,
): Pick<Selection, "candidate" | "ranking"> {
  const first = viable[0];
  if (!first) return {};
  if (!policy.strategy || policy.strategy === "legacy") return { candidate: first };
  const fallback = (reason: RankingReason) => ({
    candidate: first,
    ranking: { strategy: "legacy" as const, states: 0, reason },
  });
  const main = first.proposals[0]?.caseRef;
  if (!main || first.proposals.length !== 1 || first.reasons.includes("independent_check"))
    return fallback("outside_case");
  const group = graph.assessments?.find((g) => refKey(g.caseRef) === refKey(main));
  if (!group || group.remaining.length < 2) return fallback("outside_case");
  const options: Choice[] = [];
  for (const inquiry of viable) {
    if (inquiry.impact !== first.impact) continue;
    if (!inquiry.proposals.some((p) => p.caseRef && refKey(p.caseRef) === refKey(main)))
      continue;
    const p = inquiry.proposals[0]!;
    if (
      inquiry.proposals.length !== 1 ||
      p.target.many ||
      p.target.kind === "number" ||
      inquiry.reasons.includes("independent_check")
    )
      return fallback("incomparable");
    if (policy.strategy !== "value" && inquiry.method.cost !== first.method.cost)
      return fallback("unequal_cost");
    const predictions: string[] = [];
    const byId = new Map(p.alternatives?.map((a) => [a.id, a.prediction]));
    for (const id of group.remaining) {
      const value = byId.get(id);
      if (!value) return fallback("missing_prediction");
      predictions.push(canonical(value));
    }
    if (new Set(predictions).size < 2) return fallback("independent_reason");
    options.push({ inquiry, predictions });
  }
  if (!options.length) return fallback("outside_case");
  const ids = group.remaining.map((_, i) => i);
  if (policy.strategy === "value") {
    const total = ids.length;
    const EPS = 1e-12;
    const scored = options.map((o) => {
      const sizes = split(ids, o).map((b) => b.length);
      const ig = informationGain(sizes, total);
      const cost = o.inquiry.method.cost;
      const freeInformative = cost === 0 && ig > EPS;
      const efficiency = cost === 0 ? (ig > EPS ? Infinity : 0) : ig / cost;
      const effKey = efficiency === Infinity ? Infinity : Math.round(efficiency * 1e12);
      const igKey = Math.round(ig * 1e12);
      return { choice: o, ig, cost, freeInformative, effKey, igKey };
    });
    scored.sort((a, b) => {
      if (a.freeInformative !== b.freeInformative) return a.freeInformative ? -1 : 1;
      if (a.effKey !== b.effKey) {
        if (a.effKey === Infinity) return -1;
        if (b.effKey === Infinity) return 1;
        return b.effKey - a.effKey;
      }
      if (a.igKey !== b.igKey) return b.igKey - a.igKey;
      if (a.cost !== b.cost) return a.cost - b.cost;
      return compare(a.choice.inquiry.questionId, b.choice.inquiry.questionId);
    });
    const best = scored[0]!;
    return {
      candidate: best.choice.inquiry,
      ranking: {
        strategy: "value",
        caseRef: main,
        remaining: total,
        reason: "maximize_information_gain_per_cost",
        states: 0,
        informationGain: Math.round(best.ig * 1e6) / 1e6,
        groups: split(ids, best.choice)
          .map((b) => b.length)
          .sort((a, b) => a - b),
      },
    };
  }
  const balanced = options
    .map((choice) => {
      const sizes = split(ids, choice).map((b) => b.length);
      return {
        choice,
        max: sizes.reduce((m, s) => Math.max(m, s), 0),
        sum: sizes.reduce((n, s) => n + s * s, 0),
      };
    })
    .sort(
      (a, b) =>
        a.max - b.max ||
        a.sum - b.sum ||
        compare(a.choice.inquiry.questionId, b.choice.inquiry.questionId),
    )[0]!.choice;
  let choice = balanced;
  const ranking: Ranking = {
    strategy: "balance",
    caseRef: main,
    remaining: ids.length,
    reason: "minimize_largest_group",
    states: 0,
  };
  if (policy.strategy === "deadline") {
    const cost = first.method.cost;
    const totalBudget = policy.remainingBudget ?? policy.maxCost;
    const checkBound =
      policy.remainingChecks ?? (policy.remainingBudget !== undefined ? options.length : 0);
    const depth = Math.min(
      checkBound,
      cost ? Math.floor(totalBudget / cost) : options.length,
      options.length,
    );
    if (!depth || ids.length > 8 || options.length > 5 || depth > 3)
      ranking.reason = "outside_search_bounds";
    else {
      const result = search(ids, options, depth, Math.min(policy.maxSearchStates ?? 256, 256));
      ranking.states = result.states;
      if (result.choice) {
        choice = result.choice;
        ranking.strategy = "deadline";
        ranking.reason = "maximize_identified";
      } else ranking.reason = "search_limit";
    }
  }
  ranking.groups = split(ids, choice)
    .map((b) => b.length)
    .sort((a, b) => a - b);
  return { candidate: choice.inquiry, ranking };
}
