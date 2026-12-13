import { expect } from "bun:test";
import { check, record } from "../../support/evidence.js";
import { world, room, network, bool, claim, ref, graph, scope } from "../../fixtures/graph.js";
import { propositionId } from "eumenes-curiosity/graph";
import { withGraphHost } from "./harness.js";
const roomId = propositionId(scope, room);
check("GH01 world edge gaps refer to one resource, absence and false differ", () => {
  for (const state of [undefined, false, true]) {
    const w = world();
    // Same contract as the public findResearchGaps result. Resource state
    // comes from the snapshot, not an interpretation of a missing gap.
    w.gaps = w.edges
      .filter((e) => e.to === "network" || !state)
      .map((e) => ({
        edgeId: e.id,
        kind:
          e.to === "room" && state === false ? "MISSING_RESOURCE" : "RESOURCE_STATE_UNKNOWN",
      }));
    if (state !== undefined) w.claims.push(claim(room, bool(state)));
    const g = graph(w);
    expect(g.unresolved).toHaveLength(state === undefined ? 2 : 1);
    expect(g.links.filter((l) => l.to === roomId).map((l) => l.state)).toEqual(
      Array(2).fill(state === undefined ? "unknown" : state ? "satisfied" : "violated"),
    );
  }
});
check("GH02 mode, owner and reservations govern dispatch", () => {
  for (const gate of [
    { mode: "off" },
    { mode: "observe" },
    { busy: true },
    { stopped: true },
    { reserved: true },
    {},
  ])
    withGraphHost((h) => {
      Object.assign(h.gate, gate);
      record(gate);
      h.start("a", claim(room, bool(true)));
      h.start("a", claim(room, bool(true)));
      const s = h.read();
      expect(s.reads).toBe(Object.keys(gate).length ? 0 : 1);
      if (gate.mode === "off") expect(s.evaluations).toBe(0);
    });
});
check("GH03 recover at receipt and world commit boundaries", () => {
  for (const cut of [false, true])
    withGraphHost((h) => {
      h.start("a", claim(room, bool(false)));
      h.reopen();
      expect(h.recover(false, true)).toBe("unknown");
      h.start("b", claim(room, bool(true)));
      expect(h.recover(cut)).toBe("adopted");
      h.reopen();
      expect(h.recover()).toBe("closed");
      expect(h.read()).toMatchObject({ reads: 1, adoptions: 1 });
      expect(h.read().graph!.nodes.find((n) => n.id === roomId)!.answers).toEqual([
        bool(false),
      ]);
    });
});
check("GH04 interruption and withdrawal erase pending evidence", () => {
  for (const cause of ["interrupt", "forgotten", "revoked"] as const)
    withGraphHost((h) => {
      h.start("a", claim(room, bool(true)));
      if (cause === "interrupt") h.interrupt();
      else h.change(() => {}, { [cause]: ["desk"] });
      h.reopen();
      expect(h.recover()).toBe("closed");
      expect(h.read()).toMatchObject({ reads: 1, cancels: 1, adoptions: 0 });
      const g = h.view();
      expect(g.unresolved).toContain(roomId);
      if (cause !== "interrupt")
        expect(g.nodes.find((n) => n.id === roomId)!.methods).toEqual([]);
    });
});
check("GH05 dependent reports invalidated, unrelated retained after correction", () => {
  withGraphHost((h) => {
    h.start("a", claim(room, bool(true)));
    h.recover();
    h.update((s) => {
      s.reports = [
        { id: "meeting", dependsOn: s.graph!.links.find((l) => l.to === roomId)!.from },
        { id: "independent", dependsOn: propositionId(scope, network) },
      ];
    });
    h.change((w) => {
      w.sources[1] = ref("desk", "2");
      w.claims = [claim(room, bool(false), "desk", "2")];
    });
    expect(h.read().reports.map((r) => r.id)).toEqual(["independent"]);
    expect(h.read().graph!.links.filter((l) => l.state === "violated")).toHaveLength(2);
  });
});
