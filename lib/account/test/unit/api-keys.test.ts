/**
 * Unit tests for `lib/account/src/lib/api-keys.ts`.
 *
 * Focus: the `lookupApiKey` SQL surface. We fake the `sql` tagged-template
 * with `vi.fn()` returning canned arrays. The integration tests already
 * exercise the happy path through HTTP; here we cover the rejection
 * branches that the HTTP layer collapses into a single 401: missing key,
 * revoked, expired, disabled specialist, disabled owner-of-agent.
 */

import { describe, it, expect, vi } from "vitest";
import type postgres from "postgres";
import { lookupApiKey } from "../../src/lib/api-keys.js";

/**
 * Build a fake `sql` that returns each `mockResolvedValueOnce` row in
 * order. Both the SELECT and the fire-and-forget UPDATE call go through
 * the same tagged-template, so we have to be prepared to satisfy the
 * UPDATE on the success path.
 *
 * The UPDATE is fire-and-forget with `.catch(...)`, so the value just has
 * to be a thenable. Returning an empty array satisfies `.then().catch()`.
 */
type FakeSql = postgres.Sql & ReturnType<typeof vi.fn>;

function fakeSql(): FakeSql {
  return vi.fn() as unknown as FakeSql;
}

describe("api-keys: lookupApiKey", () => {
  it("returns null when the token is missing the eqk- prefix", async () => {
    const sql = fakeSql();
    const result = await lookupApiKey(sql, "sk-not-an-eq-key");
    expect(result).toBeNull();
    // Must not even hit the DB.
    expect(sql).not.toHaveBeenCalled();
  });

  it("returns null when no row matches the hash", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([]);
    const result = await lookupApiKey(sql, "eqk-valid-abc");
    expect(result).toBeNull();
  });

  it("returns null when the row is revoked", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([
      {
        key_id: "key-1",
        specialist_id: "spec-1",
        revoked_at: new Date("2024-01-01T00:00:00Z"),
        expires_at: null,
        email: "u@example.com",
        specialist_disabled_at: null,
        owner_id: null,
        owner_disabled_at: null,
      },
    ]);
    const result = await lookupApiKey(sql, "eqk-revoked-abc");
    expect(result).toBeNull();
  });

  it("returns null when the row is expired (expires_at in the past)", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([
      {
        key_id: "key-2",
        specialist_id: "spec-1",
        revoked_at: null,
        expires_at: new Date(Date.now() - 1000),
        email: "u@example.com",
        specialist_disabled_at: null,
        owner_id: null,
        owner_disabled_at: null,
      },
    ]);
    const result = await lookupApiKey(sql, "eqk-expired-abc");
    expect(result).toBeNull();
  });

  it("returns null when the specialist is disabled", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([
      {
        key_id: "key-3",
        specialist_id: "spec-1",
        revoked_at: null,
        expires_at: null,
        email: "u@example.com",
        specialist_disabled_at: new Date("2024-01-01T00:00:00Z"),
        owner_id: null,
        owner_disabled_at: null,
      },
    ]);
    const result = await lookupApiKey(sql, "eqk-disabled-abc");
    expect(result).toBeNull();
  });

  it("returns null when an agent key's owner is disabled", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([
      {
        key_id: "key-4",
        specialist_id: "agent-1",
        revoked_at: null,
        expires_at: null,
        email: "agent@example.com",
        specialist_disabled_at: null,
        owner_id: "owner-1",
        owner_disabled_at: new Date("2024-01-01T00:00:00Z"),
      },
    ]);
    const result = await lookupApiKey(sql, "eqk-agent-of-disabled-owner");
    expect(result).toBeNull();
  });

  it("returns the specialistId + email on a valid key", async () => {
    const sql = fakeSql();
    // SELECT row.
    sql.mockResolvedValueOnce([
      {
        key_id: "key-5",
        specialist_id: "spec-1",
        revoked_at: null,
        expires_at: null,
        email: "u@example.com",
        specialist_disabled_at: null,
        owner_id: null,
        owner_disabled_at: null,
      },
    ]);
    // Fire-and-forget UPDATE — return any thenable.
    sql.mockResolvedValueOnce([]);

    const result = await lookupApiKey(sql, "eqk-valid-abc");
    expect(result).toEqual({ specialistId: "spec-1", email: "u@example.com" });
  });

  it("returns the row even when the specialist row is null (service key)", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([
      {
        key_id: "key-6",
        specialist_id: null,
        revoked_at: null,
        expires_at: null,
        email: null,
        specialist_disabled_at: null,
        owner_id: null,
        owner_disabled_at: null,
      },
    ]);
    sql.mockResolvedValueOnce([]);

    const result = await lookupApiKey(sql, "eqk-service-key-abc");
    expect(result).toEqual({ specialistId: null, email: null });
  });

  it("accepts a key whose expires_at is in the future", async () => {
    const sql = fakeSql();
    sql.mockResolvedValueOnce([
      {
        key_id: "key-7",
        specialist_id: "spec-1",
        revoked_at: null,
        expires_at: new Date(Date.now() + 60_000),
        email: "u@example.com",
        specialist_disabled_at: null,
        owner_id: null,
        owner_disabled_at: null,
      },
    ]);
    sql.mockResolvedValueOnce([]);

    const result = await lookupApiKey(sql, "eqk-future-abc");
    expect(result).toEqual({ specialistId: "spec-1", email: "u@example.com" });
  });
});
