import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "bun:test";
import {
  evaluate,
  resolve,
  type Candidate,
  type EvaluationInput,
  type Evaluation,
  type LookupResult,
  type Ref,
  type State,
} from "eumenes-curiosity";
import { fixture, ref } from "../fixtures/trace.js";
import { inspect, record } from "./evidence.js";

export type Conditions = {
  mode: "disabled" | "observe" | "mock";
  foreground: "idle" | "typing" | "asr" | "inference" | "speaking" | "unknown";
  priority: "none" | "goal" | "promise" | "work" | "other_conversation" | "report";
  permitted: boolean;
  autonomous: boolean;
  stopped: boolean;
  budget: number;
  reserved: number;
  unknown: boolean;
};
type Ticket = { generation: number; candidate: Candidate };
type Job = {
  k: string;
  slot: string;
  fee: number;
  ticket: string | null;
  receipt: number | null;
  status: string;
};
type Receipt = { id: number; result: string | null; cancelled: number };
type Saved = EvaluationInput & { generation: number; spent: number };
export function conditions(mode: Conditions["mode"] = "disabled"): Conditions {
  return {
    mode,
    foreground: "idle",
    priority: "none",
    stopped: false,
    autonomous: true,
    budget: 4,
    reserved: 0,
    permitted: true,
    unknown: false,
  };
}
const effects = ["goal", "slot", "ask", "external", "speak", "model", "report"];
const schema = `
 CREATE TABLE host(id INTEGER PRIMARY KEY, body TEXT NOT NULL);
 CREATE TABLE jobs(k TEXT PRIMARY KEY, lookup TEXT UNIQUE NOT NULL, slot TEXT UNIQUE NOT NULL, ticket TEXT, fee REAL NOT NULL,
  receipt INTEGER, status TEXT NOT NULL);
 CREATE TABLE provider(id INTEGER PRIMARY KEY, k TEXT UNIQUE NOT NULL, result TEXT, cancelled INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE events(name TEXT NOT NULL);`;

// Source withdrawal is a host responsibility even while evaluation is off.
// Remove dependent saved material without expanding a single measurement.
function withhold(s: Saved, changes: EvaluationInput["changes"]) {
  const ids = [...(changes?.forgotten ?? []), ...(changes?.revoked ?? [])];
  if (!ids.length) return;
  const state: State = (s.previous ??= {
    context: s.snapshot.context,
    blocked: [],
    values: [],
    attempts: [],
    reports: [],
  });
  state.blocked = [...new Set([...state.blocked, ...ids])].sort();
  const lost = (r: Ref) => state.blocked.includes(r.id);
  const removed = new Set<string>();
  for (const v of state.values) if (v.evidence.some(lost)) removed.add(v.id);
  state.values = state.values.filter((v) => !removed.has(v.id));
  if (state.open?.evidence.some(lost)) {
    removed.add(state.open.questionId);
    delete state.open;
  }
  let size;
  do {
    size = removed.size;
    for (const r of state.reports) {
      if (r.evidence.some(lost) || r.dependsOn.some((id) => removed.has(id))) removed.add(r.id);
    }
  } while (size !== removed.size);
  state.reports = state.reports.filter((r) => !removed.has(r.id));
}

// A test-only, durable host and independently committed fake provider. SQLite
// is opened here only; the library neither accepts a handle nor schedules work.
export class Host {
  private db: Database;
  constructor(
    path: string,
    readonly env: Conditions,
    input?: EvaluationInput,
  ) {
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode=WAL");
    if (input) {
      this.db.exec(schema);
      this.save({ ...input, generation: 0, spent: 0 });
    }
  }
  close() {
    this.db.close();
  }
  private save(s: Saved) {
    this.db.run("INSERT OR REPLACE INTO host VALUES (1,?)", [JSON.stringify(s)]);
  }
  read(): Saved {
    return JSON.parse(this.db.query<{ body: string }, []>("SELECT body FROM host").get()!.body);
  }
  pending() {
    return this.db
      .query<{ k: string }, []>("SELECT k FROM jobs WHERE ticket IS NOT NULL")
      .all()
      .map((row) => row.k);
  }
  private receipt(k: string) {
    return this.db.query<Receipt, [string]>("SELECT * FROM provider WHERE k=?").get(k);
  }
  private job(k: string) {
    return this.db.query<Job, [string]>("SELECT * FROM jobs WHERE k=?").get(k);
  }
  private log(name: string) {
    this.db.run("INSERT INTO events VALUES (?)", [name]);
  }
  private allowed() {
    const e = this.env;
    return (
      e.mode !== "disabled" &&
      e.autonomous &&
      !e.stopped &&
      e.permitted &&
      e.foreground === "idle" &&
      e.priority === "none"
    );
  }
  private current(s: Saved) {
    this.log("evaluate");
    const e = evaluate(s);
    record(inspect(e));
    return e;
  }
  private available(s: Saved) {
    return {
      ...s.limits,
      maxCost: Math.max(
        0,
        Math.min(s.limits.maxCost, this.env.budget - this.env.reserved - s.spent),
      ),
    };
  }
  plan(): Ticket | undefined {
    if (!this.allowed()) return;
    const s = this.read(),
      e = this.current({ ...s, limits: this.available(s) });
    if (e.status === "candidate") return { generation: s.generation, candidate: e.candidate };
  }
  private admits(s: Saved, t: Ticket) {
    return (
      this.allowed() &&
      this.env.mode === "mock" &&
      t.generation === s.generation &&
      s.spent + this.env.reserved + t.candidate.method.cost <= this.env.budget
    );
  }
  start(slot = "idle") {
    const p = this.plan();
    if (!p) throw new Error("no plan");
    const key = this.begin(p, slot);
    if (!key) throw new Error("no dispatch");
    return key;
  }
  begin(t: Ticket, slot = "idle", cut?: "pending" | "accepted") {
    const c = t.candidate,
      k = c.operationKey;
    const reserved = this.db.transaction(() => {
      const s = this.read();
      if (
        !this.admits(s, t) ||
        this.db.query("SELECT 1 FROM jobs WHERE ticket IS NOT NULL").get()
      )
        return false;
      const e = this.current({ ...s, limits: this.available(s) });
      if (e.status !== "candidate" || JSON.stringify(c) !== JSON.stringify(e.candidate))
        return false;
      return (
        this.db.run(
          "INSERT OR IGNORE INTO jobs(k,lookup,slot,ticket,fee,status) VALUES (?,?,?,?,?,'pending')",
          [
            k,
            JSON.stringify([c.questionId, c.inputVersion, c.method.source.id]),
            slot,
            JSON.stringify(t),
            c.method.cost,
          ],
        ).changes === 1
      );
    })();
    if (!reserved) return;
    if (cut === "pending") return k;
    // The mock only accepts an exact lookup. No second dispatch on recovery.
    this.db.run("INSERT INTO provider(k) VALUES (?)", [k]);
    if (cut !== "accepted") this.link(k, this.receipt(k)!.id);
    return k;
  }
  private link(k: string, id: number) {
    this.db.run(
      "UPDATE jobs SET receipt=?,status='accepted' WHERE k=? AND ticket IS NOT NULL",
      [id, k],
    );
  }
  deliver(k: string, n: number) {
    const job = this.job(k);
    if (!job?.ticket) return;
    const { candidate: c } = JSON.parse(job.ticket) as Ticket;
    const result: LookupResult = {
      status: "found",
      operationKey: k,
      method: ref(c.method.id, c.method.version),
      observation: {
        context: c.check.context,
        point: c.check.point,
        source: c.method.source,
        observedAt: this.read().snapshot.asOf,
        value: n,
        proof: "exact mock receipt",
        origin: "measured",
      },
    };
    this.db.run("UPDATE provider SET result=? WHERE k=? AND result IS NULL AND cancelled=0", [
      JSON.stringify(result),
      k,
    ]);
  }
  private finish(s: Saved, j: Job, status: string) {
    if (this.receipt(j.k)) s.spent += j.fee;
    this.db.run("UPDATE jobs SET status=?,ticket=NULL WHERE k=?", [status, j.k]);
    this.db.run("UPDATE provider SET result=NULL WHERE k=?", [j.k]);
    this.save(s);
  }
  recover(k: string, rollback = false) {
    return this.db.transaction(() => {
      const j = this.job(k);
      if (!j?.ticket) return "closed";
      const receipt = this.env.unknown ? undefined : this.receipt(k);
      if (!receipt) return "unknown";
      if (j.receipt !== null && receipt.id !== j.receipt) return "unknown";
      this.link(k, receipt.id);
      const s = this.read(),
        t = JSON.parse(j.ticket) as Ticket;
      if (receipt.cancelled || !this.admits(s, t)) {
        this.finish(s, j, "stale");
        return "stale";
      }
      if (!receipt.result) return "waiting";
      const result: LookupResult = JSON.parse(receipt.result);
      const reply = resolve({
        candidate: t.candidate,
        current: s,
        limits: this.available(s),
        result,
      });
      if (reply.status === "rejected") {
        const next = this.current(s);
        s.previous = next.state;
        if (next.state.open?.operationKey === k) {
          s.previous.attempts.push(reply.attempt);
          delete s.previous.open;
        }
        record(reply);
        this.finish(s, j, "rejected");
        return "rejected";
      }
      s.snapshot.observations.push(reply.observation);
      s.previous = reply.next.state;
      this.finish(s, j, "adopted");
      if (rollback) throw new Error("simulated crash");
      record(inspect(reply.next));
      return "adopted";
    })();
  }
  foreground() {
    this.db.transaction(() => {
      const s = this.read();
      s.generation++;
      this.save(s);
    })();
  }
  interrupt() {
    this.db.transaction(() => {
      const s = this.read();
      s.generation++;
      for (const j of this.db
        .query<Job, []>("SELECT * FROM jobs WHERE ticket IS NOT NULL")
        .all()) {
        this.db.run("UPDATE provider SET cancelled=1 WHERE k=?", [j.k]);
        this.finish(s, j, "cancelled");
      }
      this.save(s);
    })();
  }
  update(
    edit: (i: EvaluationInput) => void,
    changes?: EvaluationInput["changes"],
  ): Evaluation | undefined {
    return this.db.transaction(() => {
      const s = this.read();
      edit(s);
      const e = this.env.mode === "disabled" ? undefined : this.current({ ...s, changes });
      if (e) s.previous = e.state;
      else withhold(s, changes);
      const blocked = s.previous?.blocked ?? [];
      s.snapshot.observations = s.snapshot.observations.filter(
        (o) => !blocked.includes(o.source.id),
      );
      if (blocked.length) {
        for (const j of this.db
          .query<Job, []>("SELECT * FROM jobs WHERE ticket IS NOT NULL")
          .all()) {
          const ticket = JSON.parse(j.ticket!) as Ticket;
          if (ticket.candidate.evidence.some((r) => blocked.includes(r.id))) {
            this.db.run("UPDATE provider SET cancelled=1 WHERE k=?", [j.k]);
            this.finish(s, j, "cancelled");
          }
        }
      }
      this.save(s);
      return e;
    })();
  }
  // One tick per expansion, with per-call limits set before invoking the library.
  drain(count: number, nodes: number, ticks: number) {
    let inspected = 0,
      elapsed = 0,
      rounds = 0;
    while (this.allowed() && rounds < count && inspected < nodes && elapsed < ticks) {
      const s = this.read();
      s.limits.maxNodes = Math.min(s.limits.maxNodes, nodes - inspected, ticks - elapsed);
      const e = this.current(s);
      inspected += e.inspected;
      elapsed += Math.max(1, e.inspected);
      rounds++;
    }
    const stats = { rounds, inspected, elapsed };
    record(stats);
    return stats;
  }
  counts() {
    const events = this.db.query<{ name: string }, []>("SELECT name FROM events").all();
    const jobs = this.db.query<Job, []>("SELECT * FROM jobs ORDER BY slot").all();
    const receipts = this.db.query<Receipt, []>("SELECT id,cancelled FROM provider").all();
    return {
      fetches: receipts.length,
      adoptions: jobs.filter((j) => j.status === "adopted").length,
      spent: this.read().spent,
      cancellations: receipts.filter((r) => r.cancelled).length,
      jobs: jobs.length,
      evaluations: events.filter((e) => e.name === "evaluate").length,
      effects: events.filter((e) => effects.includes(e.name)),
      receipts: jobs.map((j) => [j.receipt, j.status]),
    };
  }
}
export function withHost(
  fn: (t: { host: Host; reopen: () => Host }) => void,
  input = fixture(),
) {
  const dir = mkdtempSync(join(tmpdir(), "curiosity-"));
  const path = join(dir, "test.sqlite");
  const env = conditions("mock");
  let host: Host | undefined;
  try {
    host = new Host(path, env, input);
    const t = {
      get host() {
        return host!;
      },
      reopen: () => {
        host!.close();
        host = new Host(path, env);
        return host;
      },
    };
    fn(t);
    const counters = host.counts();
    expect(counters.effects).toEqual([]);
    record({ mode: env.mode, ...counters });
  } finally {
    try {
      host?.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
