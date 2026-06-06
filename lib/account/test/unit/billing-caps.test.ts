/**
 * Unit tests for the cap-window math in `checkActorCaps` (SPEC §7.3, §7.8) and
 * the SPEC §7.2 agent-vs-owner balance unification.
 *
 * `checkActorCaps` is a private helper inside `lib/billing.ts`; we exercise it
 * via the exported `recordUsageEvent`, which calls it before the balance
 * check. The fake `sql` is a `vi.fn()` tagged-template that returns
 * `mockResolvedValueOnce` rows in the order the function under test issues
 * its queries. The order for `recordUsageEvent` (per source) is:
 *
 *   1.  SELECT id, owner_id FROM specialists WHERE id = <actor>   -- resolve root
 *   2.  SELECT 1 FROM specialists WHERE id = <root> FOR UPDATE     -- root lock
 *   3.  SELECT *_cap_cents FROM specialists WHERE id = <actor>     -- caps load
 *   4.  SELECT sum(cost_mills) FROM usage_holds WHERE specialist_id = <actor>  -- actor's active holds
 *   5..  per non-null cap:
 *        SELECT sum(cost_mills) FROM usage_events WHERE specialist_id = <actor> AND <window>
 *   (then getEffectiveBalance against root: §7.2 query sequence)
 *
 * Each test below stubs *only* the queries it reaches. Where the cap check
 * rejects, the function returns before issuing the balance-check sequence.
 *
 * For the §7.2 balance unification test, we call `getEffectiveBalance`
 * directly with an agent specialistId and assert that the sums are taken
 * against the OWNER's id (not the agent's). The first query
 * `SELECT id, owner_id ...` is the "resolve billing root" step; the
 * subsequent queries should reference the owner.
 */

import { describe, it, expect, vi } from "vitest";
import type postgres from "postgres";
import {
  recordUsageEvent,
  getEffectiveBalance,
} from "../../src/lib/billing.js";

type FakeSql = postgres.Sql & ReturnType<typeof vi.fn> & {
  json: (v: unknown) => unknown;
};

function fakeSql(): FakeSql {
  const tag = vi.fn() as unknown as FakeSql;
  tag.json = (v) => v;
  return tag;
}

// --- recordUsageEvent — cap-window math ------------------------------------

describe("checkActorCaps (via recordUsageEvent) — daily cap window (SPEC §7.3)", () => {
  it("rejects when proposed + actor's current-day usage strictly exceeds the daily cap", async () => {
    const sql = fakeSql();
    // 1) actor row.
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]);
    // 2) root FOR UPDATE lock.
    sql.mockResolvedValueOnce([{ "?column?": 1 }]);
    // 3) caps row: daily 100c.
    sql.mockResolvedValueOnce([{ daily_cap_cents: 100, monthly_cap_cents: null, lifetime_cap_cents: null }]);
    // 4) actor's active holds total (mills).
    sql.mockResolvedValueOnce([{ sum: 0n }]);
    // 5) actor's daily window usage (mills). 950 mills = 95 cents already used.
    sql.mockResolvedValueOnce([{ sum: 950n }]);
    // Proposed 60 mills (= 6 cents). 95 + 0 + ceil(60/10) = 95 + 6 = 101 > 100.

    const out = await recordUsageEvent(sql, {
      actorSpecialistId: "actor-1",
      costMills: 60,
      identifier: "e-1",
    });
    expect(out).toEqual({ recorded: false, reason: "cap_exceeded", cap: "daily" });
    // No insert was attempted — the cap rejected before §7.3 step 4.
    // (The SELECT chain count below also implicitly confirms this.)
    expect(sql).toHaveBeenCalledTimes(5);
  });

  it("proceeds when proposed + usage equals the cap exactly (boundary: '>' rejects, '==' allows)", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]); // root resolve
    sql.mockResolvedValueOnce([{ "?column?": 1 }]); // lock
    sql.mockResolvedValueOnce([{ daily_cap_cents: 100, monthly_cap_cents: null, lifetime_cap_cents: null }]);
    sql.mockResolvedValueOnce([{ sum: 0n }]); // holds
    sql.mockResolvedValueOnce([{ sum: 950n }]); // daily usage = 95c
    // Proposed 50 mills = 5c. 95 + 5 = 100 == cap. SPEC: `>` rejects, so
    // exactly-at-cap MUST proceed. The balance check then runs — give it a
    // root that has plenty of credit.
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]); // getEffectiveBalance.read root
    sql.mockResolvedValueOnce([{ sum: 10_000 }]); // granted = $100
    sql.mockResolvedValueOnce([]); // agents list
    sql.mockResolvedValueOnce([{ sum: 950n }]); // consumed (root+agents)
    sql.mockResolvedValueOnce([{ sum: 0n }]); // held mills (root+agents)
    sql.mockResolvedValueOnce([{ sum: 950n }]); // recent 30d mills
    // §7.3 step 4 — INSERT row.
    sql.mockResolvedValueOnce([{ id: "evt-new" }]);

    const out = await recordUsageEvent(sql, {
      actorSpecialistId: "actor-1",
      costMills: 50,
      identifier: "e-boundary",
    });
    expect(out).toEqual({ recorded: true, eventId: "evt-new" });
  });

  it("proceeds when no caps are set on the actor row", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]); // root resolve
    sql.mockResolvedValueOnce([{ "?column?": 1 }]); // lock
    sql.mockResolvedValueOnce([{ daily_cap_cents: null, monthly_cap_cents: null, lifetime_cap_cents: null }]);
    // checkActorCaps returns null immediately — skips the holds + window selects.
    // Then getEffectiveBalance:
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]);
    sql.mockResolvedValueOnce([{ sum: 10_000 }]); // granted
    sql.mockResolvedValueOnce([]); // agents
    sql.mockResolvedValueOnce([{ sum: 0n }]); // consumed
    sql.mockResolvedValueOnce([{ sum: 0n }]); // held
    sql.mockResolvedValueOnce([{ sum: 0n }]); // recent
    sql.mockResolvedValueOnce([{ id: "evt-uncapped" }]); // INSERT

    const out = await recordUsageEvent(sql, {
      actorSpecialistId: "actor-1",
      costMills: 9999,
      identifier: "e-no-caps",
    });
    expect(out).toEqual({ recorded: true, eventId: "evt-uncapped" });
  });
});

describe("checkActorCaps (via recordUsageEvent) — monthly cap window (SPEC §7.3)", () => {
  it("rejects when proposed + month-to-date usage strictly exceeds the monthly cap", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]); // root resolve
    sql.mockResolvedValueOnce([{ "?column?": 1 }]); // lock
    sql.mockResolvedValueOnce([{ daily_cap_cents: null, monthly_cap_cents: 1000, lifetime_cap_cents: null }]);
    sql.mockResolvedValueOnce([{ sum: 0n }]); // holds
    sql.mockResolvedValueOnce([{ sum: 9_991n }]); // monthly usage mills = ceil = 1000 cents
    // Proposed 100 mills (= 10c). Total ceil((9991 + 0 + 100) / 10) = ceil(10091/10) = 1010 > 1000.

    const out = await recordUsageEvent(sql, {
      actorSpecialistId: "actor-1",
      costMills: 100,
      identifier: "e-mo",
    });
    expect(out).toEqual({ recorded: false, reason: "cap_exceeded", cap: "monthly" });
  });

  it("proceeds when proposed + month-to-date is below the monthly cap", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]); // root
    sql.mockResolvedValueOnce([{ "?column?": 1 }]); // lock
    sql.mockResolvedValueOnce([{ daily_cap_cents: null, monthly_cap_cents: 1000, lifetime_cap_cents: null }]);
    sql.mockResolvedValueOnce([{ sum: 0n }]); // holds
    sql.mockResolvedValueOnce([{ sum: 5_000n }]); // monthly = 500c used
    // Proposed 100 mills. 500 + 10 = 510 ≤ 1000 → balance check & insert.
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]); // bal root
    sql.mockResolvedValueOnce([{ sum: 5_000 }]); // granted $50
    sql.mockResolvedValueOnce([]); // agents
    sql.mockResolvedValueOnce([{ sum: 0n }]); // consumed
    sql.mockResolvedValueOnce([{ sum: 0n }]); // held
    sql.mockResolvedValueOnce([{ sum: 0n }]); // recent
    sql.mockResolvedValueOnce([{ id: "evt-mo-ok" }]); // INSERT

    const out = await recordUsageEvent(sql, {
      actorSpecialistId: "actor-1",
      costMills: 100,
      identifier: "e-mo-ok",
    });
    expect(out).toEqual({ recorded: true, eventId: "evt-mo-ok" });
  });
});

describe("checkActorCaps (via recordUsageEvent) — lifetime cap (SPEC §7.3)", () => {
  it("rejects when proposed + all-time usage strictly exceeds the lifetime cap", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]); // root
    sql.mockResolvedValueOnce([{ "?column?": 1 }]); // lock
    sql.mockResolvedValueOnce([{ daily_cap_cents: null, monthly_cap_cents: null, lifetime_cap_cents: 10_000 }]);
    sql.mockResolvedValueOnce([{ sum: 0n }]); // holds
    // Lifetime usage mills — ceil((99_999 + 0 + 100) / 10) = 10_010 > 10_000.
    sql.mockResolvedValueOnce([{ sum: 99_999n }]);

    const out = await recordUsageEvent(sql, {
      actorSpecialistId: "actor-1",
      costMills: 100,
      identifier: "e-life",
    });
    expect(out).toEqual({ recorded: false, reason: "cap_exceeded", cap: "lifetime" });
  });

  it("counts active holds toward the cap (SPEC §7.3 step 2)", async () => {
    // Holds count toward caps regardless of window — exercise this on the
    // daily cap by stuffing a large hold and a tiny usage figure. The hold
    // should push us over.
    const sql = fakeSql();
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]); // root
    sql.mockResolvedValueOnce([{ "?column?": 1 }]); // lock
    sql.mockResolvedValueOnce([{ daily_cap_cents: 100, monthly_cap_cents: null, lifetime_cap_cents: null }]);
    sql.mockResolvedValueOnce([{ sum: 1_001n }]); // active holds = 101c (over the cap alone)
    sql.mockResolvedValueOnce([{ sum: 0n }]); // daily usage = 0c
    // Proposed 0 mills. ceil((0 + 1001 + 0)/10) = 101 > 100.

    const out = await recordUsageEvent(sql, {
      actorSpecialistId: "actor-1",
      costMills: 0,
      identifier: "e-hold-pushed",
    });
    expect(out).toEqual({ recorded: false, reason: "cap_exceeded", cap: "daily" });
  });

  it("tolerates a missing usage_holds table (42P01) and continues the cap check", async () => {
    // SPEC: holds table may not yet exist; checkActorCaps must swallow the
    // undefined_table error and continue with hold-total = 0.
    const sql = fakeSql();
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]); // root
    sql.mockResolvedValueOnce([{ "?column?": 1 }]); // lock
    sql.mockResolvedValueOnce([{ daily_cap_cents: 100, monthly_cap_cents: null, lifetime_cap_cents: null }]);
    // Active holds query → undefined_table (42P01).
    sql.mockRejectedValueOnce(Object.assign(new Error("missing table"), { code: "42P01" }));
    // Daily usage = 0c.
    sql.mockResolvedValueOnce([{ sum: 0n }]);
    // Balance lookup (root).
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]);
    sql.mockResolvedValueOnce([{ sum: 10_000 }]); // granted
    sql.mockResolvedValueOnce([]); // agents
    sql.mockResolvedValueOnce([{ sum: 0n }]); // consumed
    // Held in getEffectiveBalance: also missing table.
    sql.mockRejectedValueOnce(Object.assign(new Error("missing"), { code: "42P01" }));
    sql.mockResolvedValueOnce([{ sum: 0n }]); // recent
    sql.mockResolvedValueOnce([{ id: "evt-tolerant" }]); // INSERT

    const out = await recordUsageEvent(sql, {
      actorSpecialistId: "actor-1",
      costMills: 50,
      identifier: "e-tolerant",
    });
    expect(out).toEqual({ recorded: true, eventId: "evt-tolerant" });
  });
});

// --- recordUsageEvent — duplicate identifier --------------------------------

describe("recordUsageEvent — duplicate identifier (SPEC §7.3 step 5)", () => {
  it("returns {recorded:false, reason:'duplicate'} on UNIQUE-violation 23505", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]); // root resolve
    sql.mockResolvedValueOnce([{ "?column?": 1 }]); // lock
    sql.mockResolvedValueOnce([{ daily_cap_cents: null, monthly_cap_cents: null, lifetime_cap_cents: null }]); // no caps
    // Balance: large grant, no usage, no holds.
    sql.mockResolvedValueOnce([{ id: "actor-1", owner_id: null }]);
    sql.mockResolvedValueOnce([{ sum: 10_000 }]); // granted
    sql.mockResolvedValueOnce([]); // agents
    sql.mockResolvedValueOnce([{ sum: 0n }]); // consumed
    sql.mockResolvedValueOnce([{ sum: 0n }]); // held
    sql.mockResolvedValueOnce([{ sum: 0n }]); // recent
    // INSERT raises postgres UNIQUE violation.
    sql.mockRejectedValueOnce(Object.assign(new Error("dup"), { code: "23505" }));

    const out = await recordUsageEvent(sql, {
      actorSpecialistId: "actor-1",
      costMills: 100,
      identifier: "e-dup",
    });
    expect(out).toEqual({ recorded: false, reason: "duplicate" });
  });
});

// --- §7.2 agent ↔ owner balance unification --------------------------------

describe("getEffectiveBalance — agent input resolves to the OWNER's pool (SPEC §7.2)", () => {
  it("queries grants against the owner id when the input row has owner_id set", async () => {
    // The first SELECT returns the agent row with owner_id set; every
    // subsequent SELECT should reference the owner id, never the agent id.
    const OWNER = "owner-1";
    const AGENT = "agent-1";

    const sql = fakeSql();
    // 1) readSpecialist(agent) → {id: agent, owner_id: owner}.
    sql.mockResolvedValueOnce([{ id: AGENT, owner_id: OWNER }]);
    // 2) granted sum (specialist_id = OWNER) → $100.
    sql.mockResolvedValueOnce([{ sum: 10_000 }]);
    // 3) listAgentsOfRoot(OWNER) → [AGENT].
    sql.mockResolvedValueOnce([{ id: AGENT }]);
    // 4) consumed mills across {OWNER, AGENT}.
    sql.mockResolvedValueOnce([{ sum: 1_000n }]); // 100 cents
    // 5) held mills across {OWNER, AGENT}.
    sql.mockResolvedValueOnce([{ sum: 0n }]);
    // 6) recent 30d mills.
    sql.mockResolvedValueOnce([{ sum: 1_000n }]);

    const out = await getEffectiveBalance(sql, AGENT);
    expect(out).toEqual({
      balanceCents: 10_000 - 100,
      usageCents: 100,
      heldCents: 0,
    });

    // Inspect the substituted values on each tagged-template call. For
    // postgres.js, `sql.mock.calls[i]` is `[stringsArray, ...values]`.
    // Call index 1 (granted) — values should contain the OWNER, NEVER the agent.
    const grantedValues = sql.mock.calls[1].slice(1);
    expect(grantedValues).toContain(OWNER);
    expect(grantedValues).not.toContain(AGENT);

    // Call index 2 (listAgentsOfRoot) — same: filters by owner_id = OWNER.
    const listAgentsValues = sql.mock.calls[2].slice(1);
    expect(listAgentsValues).toContain(OWNER);

    // Calls 3, 4, 5 (consumed/held/recent) filter by `specialist_id = ANY(...)`
    // — the array passed in is {OWNER, AGENT}. The order matters in the
    // source (root first), so we assert root is the first element.
    for (const idx of [3, 4, 5]) {
      const values = sql.mock.calls[idx].slice(1);
      // The ANY-array shows up as a values[] entry. Find it and check it.
      const actorArrays = values.filter((v) => Array.isArray(v)) as string[][];
      expect(actorArrays.length).toBeGreaterThan(0);
      const allActors = actorArrays[0];
      expect(allActors[0]).toBe(OWNER);
      expect(allActors).toContain(AGENT);
    }
  });

  it("self-querying an owner returns the SAME numbers as querying via their agent", async () => {
    const OWNER = "owner-1";

    // Owner self-query: readSpecialist returns the owner row (owner_id null).
    const sqlOwner = fakeSql();
    sqlOwner.mockResolvedValueOnce([{ id: OWNER, owner_id: null }]);
    sqlOwner.mockResolvedValueOnce([{ sum: 10_000 }]); // granted
    sqlOwner.mockResolvedValueOnce([{ id: "agent-1" }]); // listAgentsOfRoot
    sqlOwner.mockResolvedValueOnce([{ sum: 1_000n }]); // consumed
    sqlOwner.mockResolvedValueOnce([{ sum: 0n }]); // held
    sqlOwner.mockResolvedValueOnce([{ sum: 1_000n }]); // recent
    const ownerView = await getEffectiveBalance(sqlOwner, OWNER);

    // Agent query: same scenario, just routed via the agent id.
    const sqlAgent = fakeSql();
    sqlAgent.mockResolvedValueOnce([{ id: "agent-1", owner_id: OWNER }]);
    sqlAgent.mockResolvedValueOnce([{ sum: 10_000 }]); // granted (against OWNER)
    sqlAgent.mockResolvedValueOnce([{ id: "agent-1" }]); // listAgentsOfRoot
    sqlAgent.mockResolvedValueOnce([{ sum: 1_000n }]); // consumed
    sqlAgent.mockResolvedValueOnce([{ sum: 0n }]); // held
    sqlAgent.mockResolvedValueOnce([{ sum: 1_000n }]); // recent
    const agentView = await getEffectiveBalance(sqlAgent, "agent-1");

    expect(ownerView).toEqual(agentView);
  });
});

// --- Follow-ups --------------------------------------------------------------

describe("recordUsageEvent — concurrent contention (deferred)", () => {
  it.skip("FOLLOW-UP: two concurrent recordUsageEvent calls on the same root cannot both pass the balance check", () => {
    // Cannot simulate cleanly under a vi.fn() tagged-template stub because
    // we can't model real row-level locks (`SELECT ... FOR UPDATE`) or a
    // real serializable isolation level here. The §7.3 atomicity guarantee
    // requires an integration test against a real Postgres — flagged as a
    // follow-up. The implementation does take `FOR UPDATE` on the root
    // specialist row before the check-and-insert; verifying that holds
    // belongs in `test/integration/`.
  });
});
