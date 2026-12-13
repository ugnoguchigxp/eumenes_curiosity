export const CASE_COUNTS = {
  U: 22,
  H: 12,
  E: 3,
  P: 4,
  GU: 16,
  GI: 8,
  GQ: 8,
  GR: 12,
  GL: 17,
  GA: 8,
  GH: 5,
  GE: 11,
  GP: 2,
  SU: 10,
  SH: 3,
  SE: 2,
  SP: 1,
} as const;

export type CasePrefix = keyof typeof CASE_COUNTS;

export function caseIds(prefix: CasePrefix): string[] {
  return Array.from(
    { length: CASE_COUNTS[prefix] },
    (_, i) => prefix + String(i + 1).padStart(2, "0"),
  );
}

export const REPLAY_IDS = {
  core: [...caseIds("H"), ...caseIds("E")],
  graph: [...caseIds("GH"), ...caseIds("GE")],
  search: [...caseIds("SH"), ...caseIds("SE")],
} as const;
