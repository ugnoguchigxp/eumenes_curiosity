import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { experiment } from "../test/fixtures/learning-benchmark.js";

const modes = ["original", "eliminate", "balance", "deadline"] as const;
const results = [];
for (const seed of [130827, 91633]) {
  for (const [depth, pool] of [
    [2, undefined],
    [3, undefined],
    [3, 5700],
  ] as const) {
    const scores = modes.map((mode) => ({ mode, ...experiment(seed, 256, depth, mode, pool) }));
    const result = { seed, depth, pool: pool ?? null, scores };
    for (const s of scores) {
      assert.equal(s.tested, 2048);
      if (pool) assert.equal(s.reads, pool);
    }
    if (seed === 130827 && !pool) {
      assert.deepEqual(
        scores.map((s) => s.identified),
        depth === 2 ? [289, 356, 96, 588] : [922, 1348, 1856, 1895],
      );
      if (depth === 3)
        assert.deepEqual(
          scores.map((s) => s.reads),
          [5849, 5782, 6048, 6067],
        );
    }
    if (pool) {
      assert(scores[3]!.identified > scores[0]!.identified);
      assert(scores[2]!.remaining < scores[0]!.remaining);
    }
    console.log(JSON.stringify(result));
    results.push(result);
  }
}
mkdirSync("artifacts/verification", { recursive: true });
writeFileSync(
  "artifacts/verification/learning.json",
  JSON.stringify(
    {
      scope:
        "Synthetic binary observations with equal cost, exhaustive hypotheses and no noise",
      results,
    },
    null,
    2,
  ) + "\n",
);
