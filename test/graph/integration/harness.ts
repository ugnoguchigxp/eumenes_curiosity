import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  reconcileGraph,
  selectInquiry,
  reviewEvidence,
  type Graph,
  type World,
  type Inquiry,
  type Claim,
  type GraphInput,
  type Policy,
} from "eumenes-curiosity/graph";
import { policy, world } from "../../fixtures/graph.js";
import { record } from "../../support/evidence.js";

type State = {
  world: World;
  graph?: Graph;
  pending?: Inquiry;
  reports: { id: string; dependsOn: string }[];
  reads: number;
  adoptions: number;
  cancels: number;
  idle: string[];
  evaluations: number;
};
// Two durable boundaries: accepted by the mock owner, then adopted into
// the world. Restart reconstructs the projection from the owner revision.
export function withGraphHost(
  run: (instance: ReturnType<typeof host>) => void,
  initial = world(),
) {
  const dir = mkdtempSync(join(tmpdir(), "graph-host-"));
  const path = join(dir, "state.sqlite");
  let db = new Database(path);
  db.exec(
    "CREATE TABLE state(payload TEXT);CREATE TABLE receipt(id TEXT PRIMARY KEY,answer TEXT)",
  );
  db.run("INSERT INTO state VALUES (?)", [
    JSON.stringify({
      world: initial,
      reports: [],
      reads: 0,
      adoptions: 0,
      cancels: 0,
      idle: [],
      evaluations: 0,
    }),
  ]);
  function read(): State {
    return JSON.parse(
      db.query<{ payload: string }, []>("SELECT payload FROM state").get()!.payload,
    );
  }
  function update<R>(f: (s: State) => R) {
    return db.transaction(() => {
      const s = read();
      const r = f(s);
      db.run("UPDATE state SET payload=?", [JSON.stringify(s)]);
      return r;
    })();
  }
  function host() {
    const gate = {
      mode: "active" as "off" | "observe" | "active",
      busy: false,
      stopped: false,
      reserved: false,
    };
    function refresh(s: State, changes?: GraphInput["changes"]) {
      const result = reconcileGraph({ world: s.world, previous: s.graph, changes });
      s.evaluations++;
      s.graph = result.graph;
      s.reports = s.reports.filter(
        (r) =>
          !result.changes.affected.includes(r.dependsOn) &&
          s.graph!.nodes.some((n) => n.id === r.dependsOn),
      );
      record({ changes: result.changes, open: s.graph.unresolved });
      return result.graph;
    }
    function cancel(s: State) {
      if (s.pending) {
        db.run("DELETE FROM receipt WHERE id=?", [s.pending.operationKey]);
        delete s.pending;
        s.cancels++;
      }
    }
    const allowed = () =>
      gate.mode === "active" && !gate.busy && !gate.stopped && !gate.reserved;
    return {
      read,
      gate,
      update,
      reopen() {
        db.close();
        db = new Database(path);
      },
      start(
        idle: string,
        answer:
          | Claim
          | {
              failed: "unavailable" | "absent" | "expired" | "contradiction";
              retryAfter?: number;
            },
        policyOverride?: Partial<Policy>,
      ) {
        return update((s) => {
          if (
            gate.mode === "off" ||
            gate.busy ||
            gate.stopped ||
            gate.reserved ||
            s.pending ||
            s.idle.includes(idle)
          )
            return;
          const graph = refresh(s);
          const p = policyOverride ? { ...policy, ...policyOverride } : policy;
          const c = selectInquiry(graph, p).candidate;
          if (!c || !allowed()) return;
          db.run("INSERT INTO receipt VALUES (?,?)", [c.operationKey, JSON.stringify(answer)]);
          s.pending = c;
          s.reads++;
          s.idle.push(idle);
        });
      },
      recover(cut = false, unknown = false, policyOverride?: Partial<Policy>) {
        return update((s) => {
          const c = s.pending;
          if (!c) {
            if (gate.mode !== "off" && s.graph?.revision !== s.world.revision) refresh(s);
            return "closed";
          }
          if (!allowed()) {
            cancel(s);
            return "cancelled";
          }
          const receipt = db
            .query<{ answer: string }, [string]>("SELECT answer FROM receipt WHERE id=?")
            .get(c.operationKey);
          if (!receipt || unknown) return "unknown";
          const parsed = JSON.parse(receipt.answer) as
            | Claim
            | {
                failed: "unavailable" | "absent" | "expired" | "contradiction";
                retryAfter?: number;
              };
          const p = policyOverride ? { ...policy, ...policyOverride } : policy;
          const result = reviewEvidence({
            candidate: c,
            graph: refresh(s),
            policy: p,
            result:
              "failed" in parsed
                ? {
                    scope: s.world.scope,
                    operationKey: c.operationKey,
                    method: c.method,
                    status: "failed",
                    reason: parsed.failed,
                    ...(parsed.retryAfter !== undefined ? { retryAfter: parsed.retryAfter } : {}),
                  }
                : {
                    scope: s.world.scope,
                    operationKey: c.operationKey,
                    method: c.method,
                    status: "found",
                    claim: parsed,
                  },
          });
          db.run("DELETE FROM receipt WHERE id=?", [c.operationKey]);
          delete s.pending;
          if (result.status === "rejected") {
            s.graph!.attempts.push(result.attempt);
            return "rejected";
          }
          s.world.claims.push(result.claim);
          s.world.revision += "+";
          s.adoptions++;
          if (!cut) refresh(s);
          return "adopted";
        });
      },
      view() {
        return update((s) => refresh(s));
      },
      interrupt() {
        update(cancel);
      },
      change(fn: (w: World) => void, changes?: GraphInput["changes"]) {
        update((s) => {
          fn(s.world);
          s.world.revision += "+";
          const lost = [...(changes?.revoked ?? []), ...(changes?.forgotten ?? [])];
          if (s.pending?.basis.some((r) => lost.includes(r.id))) cancel(s);
          s.world.claims = s.world.claims.filter((c) => !lost.includes(c.source.id));
          refresh(s, changes);
        });
      },
    };
  }
  try {
    run(host());
    const { reads, adoptions, cancels, evaluations } = read();
    record({ reads, adoptions, cancels, evaluations });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
