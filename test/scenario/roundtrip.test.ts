import { expect } from "bun:test";
import { check, record } from "../support/evidence.js";
import { withHost } from "../support/host.js";
import type { State } from "eumenes-curiosity";

function verify(s: State, before: number, after: number, next: string, version: string) {
  expect(s.values.map((v) => v.value)).toEqual([1000, before, after]);
  expect(s.values[2]!.fraction).toBe(after / 1000);
  expect(s.values[1]!.evidence).toContainEqual({ id: "log", version });
  expect(s.open?.check.point.event).toBe(next);
  expect(s.open?.reasons).toEqual(["missing_observation"]);
  expect(s.open?.hypotheses).toEqual([]);
  expect(s.open?.definitions).toHaveLength(2);
  record({ before, after, next, version });
}
for (const [id, n, before, after, next] of [
  ["E01", 1100, 200, 800, "receive"],
  ["E02", 1750, 850, 150, "send"],
] as const) {
  check(id + " from no prompt to one lookup and one new question, reply " + n, () =>
    withHost(({ host: h }) => {
      const ticket = h.plan()!;
      const c = ticket.candidate;
      expect(c.check.point).toEqual({ event: "arrival", ordinal: 0 });
      expect(c.reasons).toEqual(["missing_observation", "untested_alternative"]);
      expect(c.method.kind).toBe("reuse");
      expect(h.read().snapshot.observations).toHaveLength(5);
      const k = h.begin(ticket)!;
      h.deliver(k, n);
      expect(h.recover(k)).toBe("adopted");
      verify(h.read().previous!, before, after, next, "1");
      expect(h.begin(h.plan()!)).toBeUndefined();
      expect(h.counts()).toMatchObject({ fetches: 1, spent: 1, adoptions: 1 });
    }),
  );
}
check("E03 corrected measurement, no second lookup", () =>
  withHost((t) => {
    const h = t.host,
      k = h.start();
    h.deliver(k, 1100);
    expect(h.recover(k)).toBe("adopted");
    const prior = h.read().previous!;
    verify(prior, 200, 800, "receive", "1");
    const correction = h.update(
      (i) => {
        const o = i.snapshot.observations.find((r) => r.source.id === "log")!;
        o.value = 1750;
        o.source.version = "2";
        i.snapshot.sources.find((r) => r.id === "log")!.version = "2";
      },
      { changed: ["log"] },
    );
    if (!correction) throw new Error("correction was not evaluated");
    expect(correction.invalidated.questions).toEqual([prior.open!.questionId]);
    expect(correction.invalidated.values).toEqual(prior.values.slice(1).map((v) => v.id));
    expect(correction.recomputed).toEqual(correction.invalidated.values);
    const recovered = t.reopen();
    verify(recovered.read().previous!, 850, 150, "send", "2");
    expect(recovered.recover(k)).toBe("closed");
    expect(recovered.counts()).toMatchObject({ fetches: 1, spent: 1, adoptions: 1 });
  }),
);
