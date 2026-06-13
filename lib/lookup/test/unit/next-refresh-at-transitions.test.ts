/**
 * Tests for next_refresh_at maintenance on PATCH /api/lookup/:key
 * (option C behaviour — see SPEC §3.1, §5.1).
 *
 * Transition A — null → N:
 *   When refresh_interval_hours is set from null to N, next_refresh_at must
 *   be updated to approximately now() + N hours so the key becomes scheduled.
 *
 * Transition B — N → null:
 *   When refresh_interval_hours is cleared to null, next_refresh_at must be
 *   set to NULL so the scheduler no longer selects this key.
 *   Additionally, findDueKeys must only return keys whose
 *   refresh_interval_hours IS NOT NULL.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import { createLookupRoutes } from "../../src/routes/lookup.js";
import type { KeyStore } from "../../src/lib/store.js";
import { createMemoryKeyStore } from "../_memory-store.js";
import { EQ_AUTH_KEY } from "eloquentsurfaces/auth";

const BASE = "http://localhost";

function buildApp(store: KeyStore): Hono {
  const app = new Hono();
  app.use("/api/*", async (c, next) => {
    c.set(EQ_AUTH_KEY as "eqAuth", {
      specialistId: null,
      email: null,
      isOwner: true,
      isMaster: true,
      method: "master",
    });
    await next();
  });
  app.route("/", createLookupRoutes({ store }));
  return app;
}

async function patchKey(
  app: Hono,
  key: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: any }> {
  const res = await app.fetch(
    new Request(`${BASE}/api/lookup/${key}`, {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

describe("PATCH /api/lookup/:key — next_refresh_at transitions (option C)", () => {
  let store: KeyStore;

  beforeEach(() => {
    store = createMemoryKeyStore();
  });

  it("transition null→N: setting refresh_interval_hours from null sets next_refresh_at ≈ now()+N", async () => {
    // Key starts with no interval (manual-only mode).
    await store.upsertKey({ key: "k", refreshIntervalHours: null });
    const beforePatch = await store.getKey("k");
    expect(beforePatch?.nextRefreshAt).toBe(null);

    const app = buildApp(store);
    const before = Date.now();
    const { status, body } = await patchKey(app, "k", { refresh_interval_hours: 24 });
    const after = Date.now();

    expect(status).toBe(200);
    expect(body.key.refresh_interval_hours).toBe(24);

    // next_refresh_at must now be set (not null).
    expect(body.key.next_refresh_at).not.toBe(null);

    // It should be approximately now + 24 hours.
    const nra = new Date(body.key.next_refresh_at).getTime();
    const expectedMin = before + 24 * 3_600_000;
    const expectedMax = after + 24 * 3_600_000;
    expect(nra).toBeGreaterThanOrEqual(expectedMin);
    expect(nra).toBeLessThanOrEqual(expectedMax);

    // The key must now appear in findDueKeys at the right time.
    const nowPlus25h = new Date(Date.now() + 25 * 3_600_000);
    const due = await store.findDueKeys(nowPlus25h, 10);
    expect(due.map((d) => d.key)).toContain("k");
  });

  it("transition N→null: clearing refresh_interval_hours sets next_refresh_at to NULL", async () => {
    // Key starts with a 24-hour interval and a stale next_refresh_at.
    await store.upsertKey({ key: "k", refreshIntervalHours: 24 });
    // Simulate a past assessment so next_refresh_at is in the past.
    await store.insertAssessment({
      key: "k",
      value: "v",
      confidence: 1,
      source: "llm",
      assessedAt: new Date(Date.now() - 48 * 3_600_000),
    });
    const beforePatch = await store.getKey("k");
    expect(beforePatch?.nextRefreshAt).not.toBe(null);

    // findDueKeys must currently select the key (it's overdue).
    const nowTs = new Date();
    const dueBeforePatch = await store.findDueKeys(nowTs, 10);
    expect(dueBeforePatch.map((d) => d.key)).toContain("k");

    // Now clear the interval.
    const app = buildApp(store);
    const { status, body } = await patchKey(app, "k", { refresh_interval_hours: null });
    expect(status).toBe(200);
    expect(body.key.refresh_interval_hours).toBe(null);

    // next_refresh_at must be cleared.
    expect(body.key.next_refresh_at).toBe(null);

    // The store record must also reflect null.
    const afterPatch = await store.getKey("k");
    expect(afterPatch?.nextRefreshAt).toBe(null);

    // findDueKeys must NOT return this key any more (no runaway re-assessment).
    const dueAfterPatch = await store.findDueKeys(nowTs, 10);
    expect(dueAfterPatch.map((d) => d.key)).not.toContain("k");
  });

  it("findDueKeys does not return keys with null refresh_interval_hours even if next_refresh_at is set", async () => {
    // This tests the `AND refresh_interval_hours IS NOT NULL` guard in
    // findDueKeys. Without the fix a key whose interval was cleared but whose
    // next_refresh_at was left stale would still be returned.
    const store2 = createMemoryKeyStore();

    // Manually create the broken state: interval=null but next_refresh_at in
    // the past (simulates the pre-fix bug where clearing the interval did not
    // clear next_refresh_at).
    await store2.upsertKey({ key: "k" });
    const k = await store2.getKey("k");
    if (k) {
      // Poke the broken state directly onto the in-memory record.
      k.nextRefreshAt = new Date(Date.now() - 1_000); // stale
      k.refreshIntervalHours = null; // interval cleared
    }

    const now = new Date();
    const due = await store2.findDueKeys(now, 10);
    // With the fix, findDueKeys must NOT return a key with null interval.
    expect(due.map((d) => d.key)).not.toContain("k");
  });
});
