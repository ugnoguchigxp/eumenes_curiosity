import { expect } from "bun:test";
import { check, record } from "../support/evidence.js";
import { withHost, type Host, type Conditions } from "../support/host.js";
import { fixture, point, ref } from "../fixtures/trace.js";

check("H01 disabled, observe and mock-only execution", () => {
  for (const mode of ["disabled", "observe", "mock"] as const)
    withHost((t) => {
      const h = t.host;
      h.env.mode = mode;
      const c = h.plan();
      expect(!!c).toBe(mode !== "disabled");
      if (c) h.begin(c);
      expect(h.counts().evaluations === 0).toBe(mode === "disabled");
      expect(h.counts().fetches).toBe(mode === "mock" ? 1 : 0);
      if (mode !== "mock") expect(h.counts().jobs).toBe(0);
    });
});
function blocked(patch: Partial<Conditions>) {
  withHost(({ host: h }) => {
    Object.assign(h.env, patch);
    const p = h.plan();
    if (p) h.begin(p);
    expect(h.counts()).toMatchObject({ fetches: 0, jobs: 0 });
  });
}
check("H02 foreground, stop and unknown states prevent admission", () => {
  for (const foreground of ["typing", "asr", "inference", "speaking", "unknown"] as const)
    blocked({ foreground });
  blocked({ stopped: true });
  blocked({ autonomous: false });
});
check(
  "H03 runnable goals, other conversations, promises, pending reports and reserved budget",
  () => {
    for (const priority of ["goal", "other_conversation", "promise", "work", "report"] as const)
      blocked({ priority });
    blocked({ budget: 1, reserved: 1 });
    blocked({ budget: 0 });
    blocked({ permitted: false });
    const affordable = fixture();
    affordable.snapshot.methods[1]!.cost = 2;
    affordable.snapshot.roots.push("cheaper");
    affordable.snapshot.definitions.push({
      ...affordable.snapshot.definitions[0]!,
      id: "cheaper",
      impact: 0.5,
      split: point("send"),
    });
    withHost(({ host: h }) => {
      h.env.budget = 2;
      h.env.reserved = 1;
      expect(h.plan()!.candidate.check.point.event).toBe("send");
      h.start();
      expect(h.counts().fetches).toBe(1);
    }, affordable);
    const i = fixture();
    i.snapshot.relatedGoal = ref("adopted");
    withHost(({ host: h }) => {
      h.env.permitted = false;
      const p = h.plan();
      if (p) h.begin(p);
      expect(h.counts().fetches).toBe(0);
    }, i);
  },
);
const changes: Record<string, (h: Host) => void> = {
  generation: (h) => h.foreground(),
  higher: (h) => (h.env.priority = "goal"),
  permission: (h) => (h.env.permitted = false),
  input: (h) =>
    h.update((i) => {
      i.snapshot.definitions[0]!.version = "2";
    }),
  source: (h) =>
    h.update((i) => {
      i.snapshot.sources.find((r) => r.id === "ready")!.version = "2";
      i.snapshot.observations[3]!.source.version = "2";
    }),
  asset: (h) =>
    h.update((i) => {
      const m = i.snapshot.methods[1]!;
      m.version = m.asset!.verifiedVersion = "2";
    }),
  budget: (h) => (h.env.budget = 0),
  stopped: (h) => (h.env.stopped = true),
};
check("H04 revalidate every gate at both boundaries", () => {
  for (const [name, change] of Object.entries(changes))
    for (const at of ["before", "after"])
      withHost((t) => {
        const h = t.host,
          p = h.plan()!;
        record({ name, at });
        if (at === "before") {
          change(h);
          expect(h.begin(p)).toBeUndefined();
          expect(h.counts().fetches).toBe(0);
        } else {
          const k = h.begin(p)!;
          h.deliver(k, 1100);
          change(h);
          expect(t.reopen().recover(k)).not.toBe("adopted");
          expect(t.host.counts().adoptions).toBe(0);
          expect(t.host.read().snapshot.observations).toHaveLength(5);
        }
      });
});
check("H05 interruption persists; no late result or new job while busy", () => {
  for (const reopen of [true, false])
    withHost((t) => {
      const k = t.host.start();
      t.host.env.foreground = "typing";
      t.host.interrupt();
      expect(t.host.plan()).toBeUndefined();
      const h = reopen ? t.reopen() : t.host;
      h.env.foreground = "idle";
      h.deliver(k, 1100);
      h.recover(k);
      const renewed = h.plan();
      if (renewed) expect(h.begin(renewed, "later")).toBeUndefined();
      expect(h.counts()).toMatchObject({ fetches: 1, adoptions: 0, cancellations: 1 });
      expect(h.read().previous?.open?.check.point.event).not.toBe("receive");
    });
});
check("H06 reopen before/after receipt, after delivery and inside adoption", () => {
  for (const cut of ["before-id", "after-id", "after-result", "rollback"] as const)
    withHost((t) => {
      const h = t.host,
        k = h.begin(h.plan()!, "slot", cut === "before-id" ? "accepted" : undefined)!;
      record({ cut });
      if (cut === "after-result" || cut === "rollback") h.deliver(k, 1100);
      if (cut === "rollback") {
        expect(() => h.recover(k, true)).toThrow("simulated crash");
        expect(h.counts()).toMatchObject({ spent: 0, adoptions: 0 });
      }
      const restarted = t.reopen();
      if (cut === "before-id" || cut === "after-id") {
        expect(restarted.recover(k)).toBe("waiting");
        restarted.deliver(k, 1100);
      }
      expect(restarted.recover(k)).toBe("adopted");
      expect(restarted.counts()).toMatchObject({ spent: 1, fetches: 1, adoptions: 1, jobs: 1 });
    });
});
check("H07 uncertain receipt freezes dispatch; result replay after adoption", () => {
  withHost((t) => {
    const k = t.host.start();
    t.host.deliver(k, 1100);
    const h = t.reopen();
    h.env.unknown = true;
    expect(h.recover(k)).toBe("unknown");
    expect(h.begin(h.plan()!, "again")).toBeUndefined();
    h.env.unknown = false;
    expect(h.recover(k)).toBe("adopted");
    const recovered = t.reopen();
    recovered.deliver(k, 1100);
    expect(recovered.recover(k)).toBe("closed");
    expect(recovered.counts()).toMatchObject({ spent: 1, adoptions: 1, fetches: 1 });
  });
  withHost((t) => {
    const h = t.host,
      k = h.begin(h.plan()!, "first", "pending")!;
    expect(t.reopen().recover(k)).toBe("unknown");
    expect(t.host.begin(t.host.plan()!, "second")).toBeUndefined();
    expect(t.host.counts()).toMatchObject({ fetches: 0, spent: 0 });
  });
});
check(
  "H08 no restoration after correction, forgetting or revocation; unrelated reports survive",
  () => {
    for (const reason of ["forgotten", "revoked", "changed"] as const)
      withHost((t) => {
        const h = t.host,
          k = h.start();
        h.deliver(k, 1100);
        h.recover(k);
        const next = h.start("next");
        h.update(
          (i) => {
            i.previous!.reports = [
              { id: "depends", evidence: [ref("log")], dependsOn: [] },
              { id: "other", evidence: [ref("token")], dependsOn: [] },
            ];
            if (reason === "changed") {
              i.snapshot.observations[5]!.value = 1750;
              i.snapshot.observations[5]!.source.version = "2";
              i.snapshot.sources.find((r) => r.id === "log")!.version = "2";
            }
          },
          { [reason]: ["log"] },
        );
        const restarted = t.reopen();
        restarted.deliver(next, 1400);
        expect(restarted.recover(next)).not.toBe("adopted");
        const i = restarted.read();
        expect(i.previous!.reports.map((r) => r.id)).toEqual(["other"]);
        expect(i.previous!.values[0]!.value).toBe(1000);
        expect(i.previous!.open?.check.point.event).toBe(
          reason === "changed" ? "send" : undefined,
        );
        expect(
          i.snapshot.observations.some((o) => o.value === 1100 || o.value === 1400),
        ).toBeFalse();
      });
  },
);
check("H09 bounded cycles, updates and replay under both time and count caps", () => {
  for (const [nodes, ticks] of [
    [5, 20],
    [20, 5],
  ] as const)
    withHost((t) => {
      const h = t.host,
        k = h.start();
      h.deliver(k, 1100);
      h.recover(k);
      const key = h.plan()!.candidate.operationKey;
      const same = h.update(
        (i) => {
          i.snapshot.sources.find((r) => r.id === "log")!.version = "2";
          i.snapshot.observations[5]!.source.version = "2";
        },
        { changed: ["log"] },
      );
      expect(same?.state.open?.operationKey).toBe(key);
      expect(h.recover(k)).toBe("closed");
      expect(h.update(() => {})?.recomputed).toEqual([]);
      h.update((i) => {
        i.snapshot.definitions[0]!.after = "main";
      });
      const stats = h.drain(100, nodes, ticks);
      expect(stats.inspected).toBeLessThanOrEqual(nodes);
      expect(stats.elapsed).toBeLessThanOrEqual(ticks);
      expect(stats.rounds).toBeGreaterThan(0);
      expect(stats.rounds).toBeLessThan(100);
      expect(h.plan()).toBeUndefined();
      expect(h.counts().fetches).toBe(1);
    });
});
check("H10 one slot, no duplicate after resolution or failed exact match", () => {
  const i = fixture(),
    s = i.snapshot;
  s.roots.push("competing");
  s.definitions.push({
    ...s.definitions[0]!,
    id: "competing",
    impact: 0.5,
    split: point("send"),
  });
  withHost(({ host: h }) => {
    const p = h.plan()!;
    expect(p.candidate.check.point.event).toBe("arrival");
    const k = h.begin(p)!;
    expect(h.begin(p)).toBeUndefined();
    h.deliver(k, 1100);
    expect(h.recover(k)).toBe("adopted");
    expect(h.begin(h.plan()!)).toBeUndefined();
    expect(h.counts().fetches).toBe(1);
  }, i);
  withHost(({ host: h }) => {
    const k = h.start();
    h.deliver(k, 3000);
    expect(h.recover(k)).toBe("rejected");
    expect(h.plan()).toBeUndefined();
    expect(h.counts()).toMatchObject({ fetches: 1, adoptions: 0 });
  });
  withHost(({ host: h }) => {
    const k = h.start();
    h.deliver(k, 1100);
    h.recover(k);
    const second = h.start("second");
    h.deliver(second, 1300);
    h.recover(second);
    expect(h.plan()).toBeUndefined();
    expect(h.counts().fetches).toBe(2);
  });
});
check("H11 reopening with a renamed lookup never revisits the failed source", () => {
  withHost((t) => {
    const first = t.host.start();
    t.host.interrupt();
    const h = t.reopen();
    h.update((i) => {
      i.snapshot.methods[1]!.id = "renamed";
    });
    h.deliver(first, 1100);
    expect(h.recover(first)).toBe("closed");
    const ticket = h.plan();
    if (ticket) expect(h.begin(ticket, "after-interruption")).toBeUndefined();
    expect(h.counts()).toMatchObject({ fetches: 1, adoptions: 0, cancellations: 1 });
  });
  withHost((t) => {
    const k = t.host.start();
    t.host.deliver(k, 3000);
    expect(t.host.recover(k)).toBe("rejected");
    const h = t.reopen();
    h.update((i) => {
      i.snapshot.definitions[0]!.version = "2";
      i.snapshot.methods[1]!.id = "a0";
    });
    expect(h.plan()).toBeUndefined();
    expect(h.counts().fetches).toBe(1);
    h.update((i) => {
      i.snapshot.sources.push(ref("independent"));
      i.snapshot.methods.push({
        ...i.snapshot.methods[1]!,
        id: "alternative",
        sourceId: "independent",
      });
    });
    const p = h.plan()!;
    expect(p.candidate.method.source.id).toBe("independent");
    const retry = h.begin(p, "next")!;
    h.deliver(retry, 1100);
    expect(h.recover(retry)).toBe("adopted");
    expect(h.counts()).toMatchObject({ fetches: 2, adoptions: 1, spent: 2 });
  });
});
check(
  "H12 disabled updates and drains run no evaluation, forgetting still takes effect",
  () => {
    for (const reason of ["forgotten", "revoked"] as const)
      withHost((t) => {
        const h = t.host,
          first = h.start();
        h.deliver(first, 1100);
        expect(h.recover(first)).toBe("adopted");
        const second = h.start("second");
        const before = h.counts().evaluations;
        h.env.mode = "disabled";
        h.update(
          (i) => {
            const [parent, part] = i.previous!.values;
            i.previous!.reports = [
              { id: "other", dependsOn: [parent!.id], evidence: [] },
              { id: "indirect", dependsOn: ["part"], evidence: [] },
              { id: "part", dependsOn: [part!.id], evidence: [] },
            ];
          },
          { [reason]: ["log"] },
        );
        const after = t.reopen();
        expect(after.counts()).toMatchObject({ evaluations: before, cancellations: 1 });
        expect(after.read().previous!.values.map((v) => v.value)).toEqual([1000]);
        expect(after.read().previous!.reports.map((r) => r.id)).toEqual(["other"]);
        expect(
          after.read().snapshot.observations.some((o) => o.source.id === "log"),
        ).toBeFalse();
        after.env.mode = "mock";
        after.deliver(second, 1300);
        expect(after.recover(second)).toBe("closed");
        expect(after.plan()).toBeUndefined();
        expect(after.counts()).toMatchObject({ fetches: 2, adoptions: 1 });
      });
    withHost((t) => {
      const h = t.host;
      h.env.mode = "disabled";
      h.update((i) => {
        i.snapshot.asOf++;
      });
      h.update(() => {}, { forgotten: ["log"] });
      expect(h.drain(10, 10, 10)).toEqual({ rounds: 0, inspected: 0, elapsed: 0 });
      expect(h.counts()).toMatchObject({ evaluations: 0, fetches: 0, jobs: 0 });
      const reopened = t.reopen();
      reopened.env.mode = "mock";
      expect(reopened.read().snapshot.asOf).toBe(51);
      expect(reopened.plan()).toBeUndefined();
      expect(reopened.counts().fetches).toBe(0);
    });
  },
);
