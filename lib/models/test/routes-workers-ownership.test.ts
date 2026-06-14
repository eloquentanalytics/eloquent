/**
 * routes-workers-ownership.test.ts — SPEC §9.9 cross-owner isolation.
 *
 * Proves that GET /api/workers/:id, PATCH /api/workers/:id, and
 * DELETE /api/workers/:id are scoped to the caller's ownership and return
 * 404 (not 200/204) when the requested worker belongs to a different owner.
 *
 * Uses the REAL app factory (createModelsApp) with a fake Sql seam so the
 * test exercises the actual route code in src/routes/workers.ts — not a
 * reimplemented harness.
 *
 * These tests MUST fail on origin/main because the unscoped
 * `SELECT * FROM workers WHERE id = ${id}` returns the row regardless of
 * caller ownership, producing 200 / 204 instead of 404.
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { createModelsApp, type AppDeps } from "../src/app.js";
import { makeWorker } from "./_setup.js";
import {
  buildAuthDeps,
  seedKeys,
  keyRow,
  fetchApp,
  bearer,
  OWNER_BEARER,
  type AuthTestHarness,
} from "./_auth-setup.js";

// ---------------------------------------------------------------------------
// Test data — two owners, each with a worker
// ---------------------------------------------------------------------------

/** Specialist ID of owner A (the caller). Uses the standard OWNER_BEARER. */
const OWNER_A_ID = "spec-owner-1"; // matches keyRow() default specialist_id

/** Specialist ID of owner B (a different owner). */
const OWNER_B_ID = "spec-owner-2";

/** A second bearer for owner B (only needed to seed keys). */
const OWNER_B_BEARER = "eqk-valid-owner-b-xyz";

/** Worker belonging to owner A. */
const WORKER_A = makeWorker({
  id: "worker-owner-a-1",
  specialist_id: "spec-worker-a-1",
  name: "Worker A",
});

/** Worker belonging to owner B. */
const WORKER_B = makeWorker({
  id: "worker-owner-b-1",
  specialist_id: "spec-worker-b-1",
  name: "Worker B",
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build a harness with two owner keys seeded, then register a value-aware
 * handler for the ownership-scoped worker lookup (the JOIN on account.specialists).
 *
 * The scoped query text (strings joined with "?") contains "account.specialists"
 * and "owner_id" and passes values [worker_id (index 0), owner_specialist_id (index 1)].
 *
 * Returns:
 *   - WORKER_A when id = WORKER_A.id  AND owner_id = OWNER_A_ID
 *   - WORKER_B when id = WORKER_B.id  AND owner_id = OWNER_B_ID
 *   - []       otherwise (cross-owner miss)
 */
async function buildOwnershipHarness(): Promise<{
  h: AuthTestHarness;
  app: Hono;
}> {
  const h = await buildAuthDeps();

  // Seed both owner keys.
  seedKeys(h.sql, {
    [OWNER_BEARER]: keyRow({
      specialist_id: OWNER_A_ID,
      owner_id: null, // owner_id IS NULL → top-level owner
    }),
    [OWNER_B_BEARER]: keyRow({
      key_id: "key-owner-b",
      specialist_id: OWNER_B_ID,
      owner_id: null,
    }),
  });

  // ---- POST-FIX path: ownership-scoped worker lookup ----
  //
  // After the fix, GET/PATCH/DELETE :id replace the plain SELECT with:
  //   SELECT w.* FROM workers w
  //   JOIN account.specialists s ON s.id = w.specialist_id
  //   WHERE w.id = ${id} AND s.owner_id = ${auth.specialistId}
  //
  // The query text (template strings joined with "?") contains
  // "account.specialists". Values = [worker_id (index 0), owner_id (index 1)].
  //
  // Bearer auth uses account.api_keys (never account.specialists), so this
  // handler only fires for the scoped worker query — no collision with auth.
  h.sql.onQuery("account.specialists", (values: unknown[]) => {
    const wid = values[0];
    const oid = values[1];
    if (wid === WORKER_A.id && oid === OWNER_A_ID) return [WORKER_A];
    if (wid === WORKER_B.id && oid === OWNER_B_ID) return [WORKER_B];
    // Cross-owner miss or unknown id → not found
    return [];
  });

  // ---- PRE-FIX path (origin/main): unscoped worker lookup ----
  //
  // On origin/main the three :id handlers use:
  //   SELECT * FROM workers WHERE id = ${id}
  //
  // That query text contains "FROM workers WHERE id" and does NOT contain
  // "account.specialists", so it falls through to this handler. The fake
  // returns whichever worker has a matching id, regardless of owner — which
  // exactly replicates the bug. The cross-owner tests then see 200/204
  // instead of 404 and FAIL, confirming the tests detect the bug.
  //
  // After the fix this handler is never reached because "account.specialists"
  // matches first.
  h.sql.onQuery("FROM workers WHERE id", (values: unknown[]) => {
    const wid = values[0];
    if (wid === WORKER_A.id) return [WORKER_A];
    if (wid === WORKER_B.id) return [WORKER_B];
    return [];
  });

  // Seed a list result so the GET /api/workers list route doesn't return
  // spurious rows in unrelated tests.
  h.sql.onQuery("w.status != 'disabled'", [WORKER_A]);

  const app = createModelsApp(h.deps as unknown as AppDeps);
  return { h, app };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("worker :id ops — cross-owner isolation (SPEC §9.9)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    ({ h, app } = await buildOwnershipHarness());
  });

  // -------------------------------------------------------------------------
  // GET /api/workers/:id
  // -------------------------------------------------------------------------

  it("GET own worker → 200", async () => {
    const res = await fetchApp(app, `/api/workers/${WORKER_A.id}`, {
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.name).toBe("Worker A");
  });

  it("GET another owner's worker → 404 (not 200)", async () => {
    // On origin/main this returns 200 because the lookup is unscoped.
    // After the fix it returns 404.
    const res = await fetchApp(app, `/api/workers/${WORKER_B.id}`, {
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({ error: "Worker not found" });
  });

  // -------------------------------------------------------------------------
  // PATCH /api/workers/:id
  // -------------------------------------------------------------------------

  it("PATCH own worker → 200 and row is updated", async () => {
    // Seed the UPDATE RETURNING result for the own worker.
    h.sql.onQuery("UPDATE workers SET", () => [
      { ...WORKER_A, name: "Worker A Updated" },
    ]);

    const res = await fetchApp(app, `/api/workers/${WORKER_A.id}`, {
      method: "PATCH",
      headers: bearer(OWNER_BEARER),
      body: JSON.stringify({ name: "Worker A Updated" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.name).toBe("Worker A Updated");
  });

  it("PATCH another owner's worker → 404 and worker is unchanged", async () => {
    const updatesBefore = h.sql.calls.filter((c) =>
      c.text.includes("UPDATE workers"),
    ).length;

    const res = await fetchApp(app, `/api/workers/${WORKER_B.id}`, {
      method: "PATCH",
      headers: bearer(OWNER_BEARER),
      body: JSON.stringify({ name: "Hijacked" }),
    });

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({ error: "Worker not found" });

    // No UPDATE should have been issued — route must bail before the UPDATE.
    const updatesAfter = h.sql.calls.filter((c) =>
      c.text.includes("UPDATE workers"),
    ).length;
    expect(updatesAfter).toBe(updatesBefore);
  });

  // -------------------------------------------------------------------------
  // DELETE /api/workers/:id
  // -------------------------------------------------------------------------

  it("DELETE another owner's worker → 404 and worker not disabled", async () => {
    const res = await fetchApp(app, `/api/workers/${WORKER_B.id}`, {
      method: "DELETE",
      headers: bearer(OWNER_BEARER),
    });

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({ error: "Worker not found" });

    // No UPDATE SET status = 'disabled' should have been issued.
    const disableCalls = h.sql.calls.filter(
      (c) => c.text.includes("UPDATE workers") && c.text.includes("status"),
    );
    expect(disableCalls).toHaveLength(0);

    // AccountClient.disableSpecialist must NOT have been called.
    expect(h.accountClient.disableCalls).toHaveLength(0);
  });

  it("DELETE own worker → 204", async () => {
    const res = await fetchApp(app, `/api/workers/${WORKER_A.id}`, {
      method: "DELETE",
      headers: bearer(OWNER_BEARER),
    });
    expect(res.status).toBe(204);
    // accountClient.disableSpecialist should have been called for Worker A's specialist.
    expect(h.accountClient.disableCalls).toHaveLength(1);
    expect(h.accountClient.disableCalls[0].id).toBe(WORKER_A.specialist_id);
  });
});
