import { afterAll, beforeAll, expect } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { check, record } from "../support/evidence.js";
import { runCommand } from "../../scripts/command.js";
import pkg from "../../package.json";

const root = resolve(import.meta.dir, "../..");
const pack = join(root, "artifacts/pack");
const filename = pkg.name + "-" + pkg.version + ".tgz";
const tgz = join(pack, filename);
const read = (p: string) => readFileSync(p, "utf8");
const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
let consumer = "";
const local = (p: string) => join(consumer, p);
function verifyHash(file: string, expected: string) {
  const actual = hash(file);
  if (actual !== expected) throw new Error("tarball checksum mismatch");
  return actual;
}
function run(args: string[], env: Record<string, string> = {}) {
  return runCommand(args, consumer, {
    HOME: consumer,
    BUN_INSTALL_CACHE_DIR: local("empty-cache"),
    ...env,
  });
}
beforeAll(() => {
  if (!existsSync(tgz)) runCommand([process.execPath, "run", "pack:local"], root);
  consumer = realpathSync(mkdtempSync(join(tmpdir(), "curiosity-consumer-")));
});
afterAll(() => {
  if (consumer) rmSync(consumer, { recursive: true, force: true });
});

check("P01 checksum, source digest, archive allowlist and manifest", () => {
  const sha = read(tgz + ".sha256").split(" ")[0]!;
  expect(() => verifyHash(tgz, "0".repeat(64))).toThrow("checksum mismatch");
  expect(verifyHash(tgz, sha)).toBe(sha);
  const files = run(["tar", "-tzf", tgz]).trim().split("\n").sort();
  const expected = [
    "package/LICENSE",
    "package/package.json",
    "package/distribution-manifest.json",
    ...readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
      .filter((name) => name !== "graph")
      .flatMap((name) =>
        [".js", ".d.ts"].map((ext) => "package/dist/" + name.slice(0, -3) + ext),
      ),
  ];
  expect(files).toEqual(expected.sort());
  expect(pkg.license).toBe("MIT");
  expect(run(["tar", "-xOf", tgz, "package/LICENSE"])).toBe(read(join(root, "LICENSE")));
  const manifest = JSON.parse(read(join(pack, "distribution-manifest.json")));
  expect(JSON.parse(run(["tar", "-xOf", tgz, "package/distribution-manifest.json"]))).toEqual(
    manifest,
  );
  const sources = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
    .filter((name) => name !== "graph")
    .sort()
    .map((name) => ({ path: "src/" + name, sha256: hash(join(root, "src", name)) }));
  expect(manifest.source.files).toEqual(sources);
  expect(manifest.source.sourceDigest).toBe(
    createHash("sha256").update(JSON.stringify(sources)).digest("hex"),
  );
  expect(manifest.contractVersion).toBe(1);
  expect(manifest.package).toEqual({ name: pkg.name, version: pkg.version });
  record({ sha, files, sourceDigest: manifest.source.sourceDigest });
});
check("P02 offline tarball-only install with fresh cache and real ESM", () => {
  expect(consumer.startsWith(root + sep)).toBeFalse();
  cpSync(tgz, local(filename));
  verifyHash(local(filename), read(tgz + ".sha256").split(" ")[0]!);
  writeFileSync(
    local("package.json"),
    JSON.stringify({
      name: "isolated-consumer",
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
    local("empty-cache"),
  ]);
  const installed = local("node_modules/" + pkg.name);
  expect(existsSync(join(installed, "src"))).toBeFalse();
  expect(realpathSync(installed).startsWith(consumer + sep)).toBeTrue();
  const meta = JSON.parse(read(join(installed, "package.json")));
  expect(meta.license).toBe(pkg.license);
  expect(read(join(installed, "LICENSE"))).toBe(read(join(root, "LICENSE")));
  expect(meta.dependencies).toBeUndefined();
  expect(meta.exports["."].types).toBe("./dist/index.d.ts");
  expect(meta.exports["."].default).toBe("./dist/index.js");
  const manifest = JSON.parse(read(join(installed, "distribution-manifest.json")));
  writeFileSync(
    local("run.mjs"),
    'import * as api from "eumenes-curiosity"; console.log(JSON.stringify({names:Object.keys(api).sort(),path:import.meta.resolve("eumenes-curiosity")}))',
  );
  const api = JSON.parse(run([process.execPath, "--no-install", "run.mjs"]));
  expect(api.names).toEqual(["evaluate", "resolve"]);
  expect(api.names).toEqual(manifest.exports["."]);
  expect(api.path).toContain("/node_modules/eumenes-curiosity/dist/index.js");
  record({ api: api.names, offline: true });
});
check("P03 strict consumer compiles against installed declarations alone", () => {
  cpSync(join(root, "examples/roundtrip.ts"), local("roundtrip.ts"));
  writeFileSync(
    local("tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        types: [],
        lib: ["ES2022"],
        strict: true,
        skipLibCheck: false,
        noEmit: true,
      },
      files: ["roundtrip.ts"],
    }),
  );
  const files = run([join(root, "node_modules/.bin/tsc"), "--listFiles", "-p", "tsconfig.json"])
    .trim()
    .split("\n");
  expect(files).toContain(local("node_modules/eumenes-curiosity/dist/index.d.ts"));
  for (const path of files)
    expect(path.startsWith(consumer + sep) || path.includes("/typescript/lib/lib.")).toBeTrue();
  const rows = JSON.parse(
    run([
      process.execPath,
      "--no-install",
      "-e",
      'import {replay} from "./roundtrip.ts";console.log(JSON.stringify([replay(1100),replay(1750)]))',
    ]),
  );
  expect(rows).toEqual([
    { value: 1100, intervals: [1000, 200, 800], next: "receive" },
    { value: 1750, intervals: [1000, 850, 150], next: "send" },
  ]);
  const sweep = JSON.parse(
    run([
      process.execPath,
      "--no-install",
      "-e",
      `
    import {replay} from "./roundtrip.ts"
    const counts={receive:0,send:0,equal:0}
    for(let value=900;value<=1900;value++){
      const {intervals:[total,a,b],next}=replay(value)
      const expected=value<1400?"receive":value>1400?"send":undefined
      if(total!==1000||a!==value-900||b!==1900-value||a+b!==total||next!==expected)
        throw new Error("mismatch at "+value)
      counts[next??"equal"]++
    }
    console.log(JSON.stringify(counts))
  `,
    ]),
  );
  expect(sweep).toEqual({ receive: 500, send: 500, equal: 1 });
  record({ rows, sweep, declarations: files.filter((f) => f.endsWith(".d.ts")).length });
});
check("P04 repeat all integration and end-to-end cases from isolated install", () => {
  for (const dir of ["support", "fixtures", "integration", "scenario"])
    cpSync(join(root, "test", dir), local("test/" + dir), { recursive: true });
  const path = local("replay.jsonl");
  writeFileSync(
    local("offline.ts"),
    `
    function forbidden(){throw new Error("Network access during consumer replay")}
    globalThis.fetch=forbidden
    globalThis.WebSocket=forbidden
  `,
  );
  for (const dir of ["integration", "scenario"])
    run(
      [process.execPath, "test", "--no-install", "--preload", "./offline.ts", "./test/" + dir],
      {
        CURIOSITY_EVIDENCE: path,
      },
    );
  const rows = read(path)
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  expect(rows.map((r) => r.name.split(" ")[0])).toEqual([
    "H01",
    "H02",
    "H03",
    "H04",
    "H05",
    "H06",
    "H07",
    "H08",
    "H09",
    "H10",
    "H11",
    "H12",
    "E01",
    "E02",
    "E03",
  ]);
  for (const r of rows) expect(r.passed).toBeTrue();
  // The first process ends after the provider commits and before the host
  // saves the receipt ID. No ticket is passed between the three processes.
  writeFileSync(
    local("restart.test.ts"),
    `
    import {test,expect} from "bun:test"
    import {Host,conditions} from "./test/support/host.ts"
    import {fixture} from "./test/fixtures/trace.ts"
    test("process boundary",()=>{
      const phase=process.env.PHASE
      const host=new Host("reopen.sqlite",conditions("mock"),phase==="start"?fixture():undefined)
      try{
        if(phase==="start"){
          host.begin(host.plan(),"slot","accepted")
          expect(host.counts().receipts).toEqual([[null,"pending"]])
        }else if(phase==="adopt"){
          const [key]=host.pending()
          expect(host.recover(key)).toBe("waiting")
          host.deliver(key,1100)
          expect(host.recover(key)).toBe("adopted")
        }else{
          expect(host.pending()).toEqual([])
          expect(host.counts()).toMatchObject({fetches:1,adoptions:1,spent:1})
          expect(host.read().previous.open.check.point.event).toBe("receive")
        }
      }finally{host.close()}
    })
  `,
  );
  const phases = ["start", "adopt", "verify"];
  for (const phase of phases)
    run(
      [
        process.execPath,
        "test",
        "--no-install",
        "--preload",
        "./offline.ts",
        "./restart.test.ts",
      ],
      { PHASE: phase },
    );
  record({ replays: rows, processRestart: phases });
});
