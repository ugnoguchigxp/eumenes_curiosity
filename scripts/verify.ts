import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import pkg from "../package.json";
import { runCommand } from "./command.js";
const root = resolve(import.meta.dir, ".."),
  out = join(root, "artifacts/verification");
mkdirSync(out, { recursive: true });
const trace = join(out, "cases.jsonl"),
  report = join(out, "result.json");
for (const path of [trace, report]) rmSync(path, { force: true });
const commands: string[] = [];
const cases = () =>
  readFileSync(trace, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const steps: [string, string, number][] = [
  ["typecheck", "", 0],
  ["test:unit", "U", 21],
  ["test:graph:unit", "GU", 16],
  ["test:search:unit", "SU", 8],
  ["test:integration", "H", 12],
  ["test:graph:integration", "GH", 5],
  ["test:search:integration", "SH", 3],
  ["test:scenario", "E", 3],
  ["test:graph:scenario", "GE", 4],
  ["test:search:scenario", "SE", 2],
  ["pack:local", "", 0],
  ["test:consumer", "P", 4],
  ["test:graph:consumer", "GP", 2],
];
for (const [task, prefix, count] of steps) {
  const cmd = "bun run " + task;
  const args = [process.execPath, "run", task];
  console.log(cmd);
  runCommand(args, root, { CURIOSITY_EVIDENCE: trace });
  commands.push(cmd);
  if (count) {
    const ids = cases()
      .filter((r) => r.name.startsWith(prefix) && r.passed)
      .map((r) => r.name.split(" ")[0])
      .sort();
    const expected = Array.from(
      { length: count },
      (_, i) => prefix + String(i + 1).padStart(2, "0"),
    );
    if (JSON.stringify(ids) !== JSON.stringify(expected))
      throw new Error("Missing or duplicate cases in " + task);
    console.log(ids.length + " groups passed");
  }
}
const rows = cases();
const evidence = (id: string) => rows.find((r) => r.name.startsWith(id + " ")).traces;
const { replays, processRestart } = evidence("P04")[0];
const controls = rows.filter((r) => /^[HE]\d/.test(r.name));
if (JSON.stringify(replays) !== JSON.stringify(controls))
  throw new Error("Installed behavior differs from source");
const graphReplays = evidence("GP02")[0].replays;
if (
  JSON.stringify(graphReplays) !== JSON.stringify(rows.filter((r) => /^G[HE]\d/.test(r.name)))
)
  throw new Error("Graph replay differs from source");
const consumer = rows.filter((r) => /^SP\d/.test(r.name));
if (consumer.length !== 1 || !consumer[0].name.startsWith("SP01 ") || !consumer[0].passed)
  throw new Error("Missing search consumer test");
const searchReplays = evidence("SP01")[0].replays;
if (
  JSON.stringify(searchReplays) !== JSON.stringify(rows.filter((r) => /^S[HE]\d/.test(r.name)))
)
  throw new Error("Search replay differs from source");
const result = {
  ...JSON.parse(readFileSync(join(root, "artifacts/pack/pack-result.json"), "utf8")),
  package: pkg.name,
  version: pkg.version,
  contractVersion: 1,
  bun: Bun.version,
  typescript: pkg.devDependencies.typescript,
  commands,
  build: "bun run build (inside pack:local)",
  passed: rows.length,
  failed: 0,
  skipped: 0,
  installedReplays: replays.length + graphReplays.length + searchReplays.length,
  search: {
    passed: rows.filter((r) => r.name.startsWith("S")).length,
    installedReplays: searchReplays.length,
  },
  graph: {
    passed: rows.filter((r) => r.name.startsWith("G")).length,
    installedReplays: graphReplays.length,
  },
  processRestart,
  sweep: evidence("P03")[0].sweep,
  scenarios: ["E01", "E02", "E03"].map((id) => {
    const traces = evidence(id);
    const counters = traces.at(-1);
    return {
      id,
      steps: traces.filter((r: Record<string, unknown>) => "next" in r),
      fetches: counters.fetches,
      adoptions: counters.adoptions,
      spent: counters.spent,
    };
  }),
  scope:
    "Only synthetic inputs and a temporary SQLite host. No production connection, live media or model evaluation.",
};
writeFileSync(report, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result));
