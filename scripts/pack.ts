import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { runCommand } from "./command.js";
import pkg from "../package.json";
const root = resolve(import.meta.dir, "..");
const out = join(root, "artifacts/pack"),
  dist = join(root, "dist");
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const emit = (dir: string, name: string, data: unknown) =>
  writeFileSync(join(dir, name), JSON.stringify(data, null, 2) + "\n");
const name = pkg.name + "-" + pkg.version + ".tgz";
mkdirSync(out, { recursive: true });
const stage = mkdtempSync(join(out, "stage-"));
try {
  rmSync(dist, { recursive: true, force: true });
  runCommand([process.execPath, "run", "build"], root);
  const files = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
    .filter((f) => f !== "graph")
    .sort()
    .map((f) => {
      if (!/^(?:graph\/)?[a-z-]+\.ts$/.test(f)) throw new Error("Unexpected source file " + f);
      return { path: "src/" + f, sha256: sha(readFileSync(join(root, "src", f))) };
    });
  const built = await import(join(dist, "index.js"));
  const graph = Object.keys(await import(join(dist, "graph/index.js"))).sort();
  const search = Object.keys(await import(join(dist, "search.js"))).sort();
  const contract = await import(join(dist, "contracts.js"));
  const values = Object.keys(built).sort();
  if (values.join() !== "evaluate,resolve" || contract.CONTRACT_VERSION !== 1)
    throw new Error("Unexpected public surface");
  let gitCommit: string | null = null;
  try {
    if (
      runCommand(["git", "rev-parse", "--show-toplevel"], root).trim() === root &&
      !runCommand(
        [
          "git",
          "status",
          "--porcelain",
          "--untracked-files=all",
          "--",
          "src",
          "package.json",
          "scripts/pack.ts",
          "tsconfig.build.json",
          "LICENSE",
        ],
        root,
      ).trim()
    )
      gitCommit = runCommand(["git", "rev-parse", "HEAD"], root).trim();
  } catch {
    /* The source digest remains authoritative for unversioned workspaces. */
  }
  const manifest = {
    package: { name: pkg.name, version: pkg.version },
    contractVersion: contract.CONTRACT_VERSION,
    exports: { ".": values, "./graph": graph, "./search": search },
    source: { gitCommit, sourceDigest: sha(JSON.stringify(files)), files },
    tools: { bun: Bun.version, typescript: pkg.devDependencies.typescript },
  };
  cpSync(dist, join(stage, "dist"), { recursive: true });
  cpSync(join(root, "LICENSE"), join(stage, "LICENSE"));
  emit(stage, "distribution-manifest.json", manifest);
  emit(stage, "package.json", {
    name: pkg.name,
    version: pkg.version,
    license: pkg.license,
    type: "module",
    sideEffects: false,
    private: true,
    exports: {
      ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
      "./search": { types: "./dist/search.d.ts", default: "./dist/search.js" },
      "./graph": { types: "./dist/graph/index.d.ts", default: "./dist/graph/index.js" },
    },
    files: ["dist", "distribution-manifest.json", "LICENSE"],
  });
  runCommand(
    [process.execPath, "pm", "pack", "--ignore-scripts", "--destination", out, "--quiet"],
    stage,
  );
  const digest = sha(readFileSync(join(out, name)));
  writeFileSync(join(out, name + ".sha256"), digest + "  " + name + "\n");
  emit(out, "distribution-manifest.json", manifest);
  const result = { artifact: name, sha256: digest, sourceDigest: manifest.source.sourceDigest };
  emit(out, "pack-result.json", result);
  console.log(JSON.stringify(result));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
