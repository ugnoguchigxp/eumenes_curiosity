#!/bin/sh
# Run from a workspace that permits changes to the Eumenes checkout.
set -eu
here="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
patch="$here/curiosity-0.4.0.patch"
mode="${1:---check}"
target="${2:-$here/../../../eumenes}"
case "$mode" in
  --check|--apply|--deploy|--status) ;;
  *) printf '%s\n' 'Usage: sh apply.sh [--check|--apply|--deploy|--status] [eumenes directory]' >&2; exit 2 ;;
esac
cd "$target"
test -f api/application/agency/curiosity-graph.ts
test -f vendor/curiosity/manifest.json
check_server() {
  bun -e '
import { loadProcessConfig } from "./api/infrastructure/config";
import { readApiToken } from "./api/infrastructure/auth-config";
import { createTransport } from "./client/transport";
const { port } = loadProcessConfig();
const transport = createTransport("http://127.0.0.1:" + port, readApiToken(process.env), { startingWaitMs: 30000 });
let state;
for (let attempt = 0; attempt < 12; attempt++) {
  try {
    const response = await transport.call("/api/agency/curiosity", {
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(32000)
    });
    state = await response.json();
    if (!["active","observe","off"].includes(state?.mode) || typeof state.connected !== "boolean" ||
        typeof state.enabled !== "boolean") throw Error("unexpected_curiosity_status");
    if (state.connected || state.mode === "off" || state.last === "disabled") break;
  } catch (error) {
    if (error.status === 401 || error.status === 403 || attempt === 11) {
      console.error("Cannot verify the running Eumenes API.", error.status || error.code || error.name);
      process.exit(1);
    }
  }
  await Bun.sleep(500);
}
const {mode,connected,enabled,reads,adopted,usedToday,limit,last,reason} = state;
console.log(JSON.stringify({mode,connected,enabled,reads,adopted,usedToday,limit,last,reason}));
if (mode !== "active" || !connected || !enabled) {
  console.error("Curiosity is not active. Check mode, Agency permissions and Memory readiness.");
  process.exitCode = 1;
}'
}
if [ "$mode" = "--status" ]; then check_server; exit 0; fi
if git apply --reverse --check "$patch" 2>/dev/null; then
  printf '%s\n' "Curiosity 0.4.0 and the Agency runtime are already applied."
else
  git apply --check "$patch"
  printf '%s\n' "Patch applies to $(pwd)."
  if [ "$mode" != "--check" ]; then
    git apply "$patch"
  fi
fi
if [ "$mode" = "--check" ]; then exit 0; fi

archive="$(bun -e 'console.log(require("./vendor/curiosity/manifest.json").artifact)')"
sha="$(bun -e 'console.log(require("./vendor/curiosity/manifest.json").sha256)')"
bun install --offline --ignore-scripts --frozen-lockfile
bun scripts/verify-curiosity.ts "vendor/curiosity/$archive" "$sha"
bun -e '
import { readdirSync } from "node:fs";
import { resolve, sep } from "node:path";
const m = require("./vendor/curiosity/manifest.json");
const dir = resolve("node_modules/eumenes-curiosity");
const installed = await Bun.file(dir + "/distribution-manifest.json").json();
if (m.version !== "0.4.0" || installed.source.sourceDigest !== m.sourceDigest)
  throw Error("installed Curiosity digest mismatch");
const files = await new Bun.Archive(await Bun.file("vendor/curiosity/" + m.artifact).bytes()).files();
const expected = new Set();
for (const [path,file] of files) {
  if (!path.startsWith("package/")) throw Error("unexpected archive entry " + path);
  const rel = path.slice("package/".length);
  if (!rel || rel.startsWith("/") || rel.includes("\\") || rel.split("/").includes(".."))
    throw Error("unsafe archive path " + path);
  const dest = resolve(dir, rel);
  if (!dest.startsWith(dir + sep)) throw Error("archive path escapes package dir " + path);
  expected.add(rel);
  const local = await Bun.file(dest).bytes();
  if (!Buffer.from(local).equals(await file.bytes())) throw Error("different installed file " + path);
}
const walk = (base, prefix = "") => {
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    const rel = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isDirectory()) walk(resolve(base, entry.name), rel);
    else if (entry.isFile() && !expected.has(rel)) throw Error("unexpected installed file " + rel);
  }
};
walk(dir);
'
bun test \
  ./api/application/agency/curiosity-server.test.ts \
  ./api/application/agency/always-on-step-scope.test.ts \
  ./api/infrastructure/config.test.ts \
  ./api/application/agency/curiosity-graph.test.ts \
  ./api/application/agency/curiosity-flow.test.ts \
  ./api/application/agency/curiosity-host.test.ts \
  ./api/application/agency/curiosity-recovery.test.ts \
  ./api/application/agency/curiosity-search.test.ts \
  ./api/application/agency/curiosity-input.test.ts \
  ./api/application/agency/curiosity-learning.test.ts \
  ./api/domains/dialogue/test/curiosity-storage.test.ts
if [ "$mode" = "--deploy" ]; then
  bun run dev:apply
  check_server
fi
