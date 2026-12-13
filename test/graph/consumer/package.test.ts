import { expect, afterAll } from "bun:test";
import { cpSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { check, record } from "../../support/evidence.js";
import { REPLAY_IDS } from "../../support/manifest.js";
import { runCommand } from "../../../scripts/command.js";
import pkg from "../../../package.json";

const directory = mkdtempSync(join(tmpdir(), "curiosity-graph-install-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
const local = (name: string) => join(directory, name);
const run = (args: string[], env = {}) =>
  runCommand(args, directory, {
    HOME: directory,
    BUN_INSTALL_CACHE_DIR: local("cache"),
    ...env,
  });
const root = join(import.meta.dir, "../../..");
check("GP01 offline package, license, declared graph entry and root compatibility", () => {
  const filename = pkg.name + "-" + pkg.version + ".tgz";
  const pack = join(root, "artifacts/pack", filename);
  const digest = createHash("sha256").update(readFileSync(pack)).digest("hex");
  expect(digest).toBe(readFileSync(pack + ".sha256", "utf8").split(" ")[0]!);
  cpSync(pack, local(filename));
  writeFileSync(
    local("package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      dependencies: { [pkg.name]: "file:./" + filename },
    }),
  );
  run([
    process.execPath,
    "install",
    "--offline",
    "--ignore-scripts",
    "--cache-dir",
    local("cache"),
  ]);
  const installed = local("node_modules/" + pkg.name);
  const manifest = JSON.parse(
    readFileSync(join(installed, "distribution-manifest.json"), "utf8"),
  );
  expect(readFileSync(join(installed, "LICENSE"), "utf8")).toBe(
    readFileSync(join(root, "LICENSE"), "utf8"),
  );
  cpSync(join(root, "examples/forecast.ts"), local("forecast.ts"));
  cpSync(join(root, "examples/graph.ts"), local("example.ts"));
  cpSync(join(root, "examples/search.ts"), local("examples/search.ts"));
  const files = run([
    join(root, "node_modules/.bin/tsc"),
    "--listFiles",
    "--strict",
    "--noEmit",
    "--target",
    "ES2022",
    "--module",
    "NodeNext",
    "--lib",
    "ES2022",
    "example.ts",
    "forecast.ts",
    "examples/search.ts",
  ]);
  expect(files).toContain("eumenes-curiosity/dist/graph/index.d.ts");
  expect(files).toContain("eumenes-curiosity/dist/search.d.ts");
  expect(files).not.toContain("/eumenes_curiosity/src/");
  const report = JSON.parse(
    run([
      process.execPath,
      "--no-install",
      "-e",
      `
 import * as g from "eumenes-curiosity/graph"
 import * as v1 from "eumenes-curiosity"
 import {compareForecasts} from "./forecast.ts"
 import {explore} from "./example.ts"
 console.log(JSON.stringify({exports:Object.keys(g).sort(),original:Object.keys(v1).sort(),demo:explore(false),forecast:compareForecasts("transport")}))
 `,
    ]),
  );
  expect(report.original).toEqual(["evaluate", "resolve"]);
  expect(report.exports).toEqual([
    "compileGraph",
    "createCatalog",
    "inspectGraph",
    "measurementGraph",
    "propositionId",
    "reconcileGraph",
    "reconcileIncremental",
    "reconcilePartitioned",
    "reviewEvidence",
    "selectInquiry",
  ]);
  expect(report.exports).toEqual(manifest.exports["./graph"]);
  expect(report.forecast).toMatchObject({
    observed: "settled",
    explained: "unexplained",
    verification: "corroborated",
    reads: ["timeline", "independent"],
  });
  expect(report.demo).toEqual({
    before: 2,
    checked: "room",
    effects: ["violated", "violated"],
    remaining: 1,
  });
  record(report);
});
function replay(suite: "graph" | "search") {
  const path = local(suite + ".jsonl");
  writeFileSync(local("offline.ts"), 'globalThis.fetch=()=>{throw Error("offline")}');
  for (const dir of ["fixtures", "support", suite + "/integration", suite + "/scenario"])
    cpSync(join(root, "test", dir), local("test/" + dir), { recursive: true });
  for (const dir of ["integration", "scenario"])
    run(
      [
        process.execPath,
        "test",
        "--no-install",
        "--preload",
        "./offline.ts",
        "./test/" + suite + "/" + dir,
      ],
      { CURIOSITY_EVIDENCE: path },
    );
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}
check("GP02 repeat graph host and scenarios against package", () => {
  const replays = replay("graph");
  expect(replays.map((r) => r.name.split(" ")[0])).toEqual([...REPLAY_IDS.graph]);
  record({ replays });
});
check("SP01 installed search entry and offline integration and scenario replay", () => {
  const manifest = JSON.parse(
    readFileSync(local("node_modules/eumenes-curiosity/distribution-manifest.json"), "utf8"),
  );
  const names = JSON.parse(
    run([
      process.execPath,
      "--no-install",
      "-e",
      'import * as search from "eumenes-curiosity/search";console.log(JSON.stringify(Object.keys(search).sort()))',
    ]),
  );
  expect(names).toEqual(["createRuriEmbedder", "createSearchIndex"]);
  expect(names).toEqual(manifest.exports["./search"]);
  const replays = replay("search");
  expect(replays.map((r) => r.name.split(" ")[0])).toEqual([...REPLAY_IDS.search]);
  record({ replays });
});
