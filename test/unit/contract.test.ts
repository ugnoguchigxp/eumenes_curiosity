import { expect } from "bun:test";
import { check as test, record } from "../support/evidence.js";
import { evaluate, resolve, type Evaluation, type ResolveInput } from "eumenes-curiosity";
import { fixture } from "../fixtures/trace.js";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

test("U01 public operations and self-contained, deterministic sources", () => {
  expect(typeof evaluate).toBe("function");
  expect(typeof resolve).toBe("function");
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .sort();
  for (const file of files) {
    const code = readFileSync("src/" + file, "utf8");
    expect(code).not.toMatch(
      /\b(?:Bun|process|Date|performance|fetch|XMLHttpRequest|crypto|require)\b|Math\.random|import\s*\(/,
    );
    for (const match of code.matchAll(/(?:from|import)\s+["']([^"']+)["']/g)) {
      expect(match[1]).toMatch(/^\.{1,2}\//);
      expect(files).toContain(join(dirname(file), match[1]!.replace(/\.js$/, ".ts")));
    }
  }
  record({ files, operations: [evaluate.name, resolve.name] });
});
test("U02 the response is absent from both evaluation inputs", () => {
  const inputs = [1100, 1750].map((value) => ({ input: fixture(), reply: () => value }));
  expect(inputs[0]!.input).toEqual(inputs[1]!.input);
  expect(inputs[0]!.input.snapshot.observations.map((x) => x.value)).toEqual([
    0, 250, 650, 900, 1900,
  ]);
  const text = JSON.stringify(inputs[0]!.input);
  record({
    events: inputs[0]!.input.snapshot.observations.map((o) => o.point),
    equalInputs: true,
  });
  expect(text).not.toMatch(
    /1100|1750|questionId|untested_alternative|missing_observation|chosenMethod|nextQuestion/,
  );
});
function checkTypes(ev: Evaluation, args: Omit<ResolveInput, "candidate">) {
  if (ev.status === "candidate") resolve({ ...args, candidate: ev.candidate });
  else {
    // @ts-expect-error Non-executable evaluations cannot provide candidates
    resolve({ ...args, candidate: ev.candidate });
  }
}
test("U03 only executable candidates can be resolved (compiled by typecheck)", () => {
  const noMethod = fixture();
  noMethod.snapshot.methods = [];
  const blocked = evaluate(noMethod);
  expect(blocked.status).toBe("deferred");
  expect(blocked).not.toHaveProperty("candidate");
  noMethod.snapshot.roots = [];
  const empty = evaluate(noMethod);
  expect(empty.status).toBe("none");
  expect(empty).not.toHaveProperty("candidate");
  record({ statuses: [blocked.status, empty.status], typeCheck: checkTypes.name });
});
