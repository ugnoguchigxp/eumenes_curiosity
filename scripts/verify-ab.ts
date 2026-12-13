import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { runABBenchmark } from "../test/fixtures/ab-benchmark.js";

const report = runABBenchmark();
const { baseline, curiosity, shadow } = report.totals;

assert.equal(curiosity.falseAdoptions, 0);
assert(curiosity.falseAdoptions < baseline.falseAdoptions);
assert(curiosity.wastedLookups < baseline.wastedLookups);
assert(curiosity.usefulDiscoveries >= baseline.usefulDiscoveries);
assert(curiosity.spentCost <= baseline.spentCost);
assert(curiosity.userInterventions < baseline.userInterventions);
assert(shadow.divergentChoices === report.scenarios.length);
assert(shadow.preventableWastedLookups > 0);
assert(shadow.preventableFalseAdoptions > 0);

mkdirSync("artifacts/verification", { recursive: true });
writeFileSync("artifacts/verification/ab-comparison.json", JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report.totals));
