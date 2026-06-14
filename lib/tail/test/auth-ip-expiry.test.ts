/**
 * auth-ip-expiry.test.ts — SPEC §5.1 path 3: IP whitelist expiry semantics.
 *
 * This file exercises the REAL `createTailAuthMiddleware` SQL against a real
 * Postgres database (postgresql://tail:smsbot@localhost:5432/dial, schema
 * `tail`). It does NOT use FakeSql — the point is to prove the WHERE clause
 * in auth.ts evaluates NULL and timestamp comparisons correctly at the
 * database level.
 *
 * Three cases pinned (owner decision 2026-06-14):
 *   - NULL expires_at → permanent entry → authorizes (was RED before the fix)
 *   - future expires_at → not yet expired → authorizes
 *   - past expires_at → expired → does NOT authorize (403)
 *
 * Each test seeds its own ip_address row (TEST-NET-2 range 198.51.100.x),
 * drives the middleware via an in-process Hono app, and deletes the row in an
 * afterEach so tests are isolated and the table is left clean.
 *
 * How the real SQL is exercised: `createTailAuthMiddleware` is passed a real
 * `postgres.Sql` instance connected to the local `tail` schema. When a
 * request arrives with `x-forwarded-for: <test-ip>`, the middleware issues:
 *
 *   SELECT id, label, scopes, is_active, expires_at
 *   FROM tail.whitelist
 *   WHERE auth_type = 'ip'
 *     AND ip_address = $1
 *     AND is_active = true
 *     AND expires_at > now()
 *   LIMIT 1
 *
 * (current source; the fix adds `AND (expires_at IS NULL OR expires_at > now())`)
 * The test verifies that the NULL-expiry row is returned by the fixed query and
 * is absent from the broken query.
 */

import { afterEach, beforeAll, afterAll, describe, it, expect } from "vitest";
import postgres from "postgres";
import { Hono } from "hono";
import { createTailAuthMiddleware } from "../src/middleware/auth.js";

const DB_URL = "postgresql://tail:smsbot@localhost:5432/dial";
const MASTER_KEY = "eqk-tail-test-master-not-used";

// TEST-NET-2 addresses — safe for tests, will never appear in production data.
const IP_NULL_EXPIRY = "198.51.100.51";
const IP_FUTURE_EXPIRY = "198.51.100.52";
const IP_PAST_EXPIRY = "198.51.100.53";

let sql: postgres.Sql;
const seededIds: string[] = [];

/** Build a minimal Hono app with the real auth middleware. */
function buildApp(db: postgres.Sql): Hono {
  const app = new Hono();
  app.use("/api/*", createTailAuthMiddleware(db, MASTER_KEY));
  app.get("/api/tail", (c) => {
    const auth = c.get("tailAuth");
    return c.json({ ok: true, method: auth.method });
  });
  return app;
}

/** Seed one ip whitelist row; records id for cleanup. */
async function seedIpRow(
  ipAddress: string,
  expiresAt: Date | null,
): Promise<void> {
  const rows = await sql`
    INSERT INTO tail.whitelist (label, auth_type, ip_address, expires_at, is_active)
    VALUES (
      ${"test-ip-expiry:" + ipAddress},
      'ip',
      ${ipAddress},
      ${expiresAt},
      true
    )
    RETURNING id
  `;
  seededIds.push((rows[0] as { id: string }).id);
}

beforeAll(async () => {
  sql = postgres(DB_URL);
});

afterEach(async () => {
  // Delete any rows seeded during the test.
  for (const id of seededIds.splice(0)) {
    await sql`DELETE FROM tail.whitelist WHERE id = ${id}`;
  }
});

afterAll(async () => {
  await sql.end();
});

describe("IP whitelist expiry — real Postgres query (SPEC §5.1 path 3)", () => {
  it("a NULL expires_at IP row (permanent) authorizes via the real SQL", async () => {
    await seedIpRow(IP_NULL_EXPIRY, null);

    const app = buildApp(sql);
    const res = await app.request("/api/tail", {
      headers: { "x-forwarded-for": IP_NULL_EXPIRY },
    });

    // This is RED against the current source (AND expires_at > now() rejects NULL).
    // It turns GREEN once the fix adds (expires_at IS NULL OR expires_at > now()).
    expect(res.status).toBe(200);
    const body = (await res.json()) as { method: string };
    expect(body.method).toBe("ip");
  });

  it("a future expires_at IP row authorizes via the real SQL", async () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000); // +24 h
    await seedIpRow(IP_FUTURE_EXPIRY, future);

    const app = buildApp(sql);
    const res = await app.request("/api/tail", {
      headers: { "x-forwarded-for": IP_FUTURE_EXPIRY },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { method: string };
    expect(body.method).toBe("ip");
  });

  it("a past expires_at IP row does NOT authorize via the real SQL", async () => {
    const past = new Date(Date.now() - 60 * 1000); // -1 min
    await seedIpRow(IP_PAST_EXPIRY, past);

    const app = buildApp(sql);
    const res = await app.request("/api/tail", {
      headers: { "x-forwarded-for": IP_PAST_EXPIRY },
    });

    expect(res.status).toBe(403);
  });
});
