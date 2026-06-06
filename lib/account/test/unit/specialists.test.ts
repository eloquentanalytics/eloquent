/**
 * Unit tests for `lib/account/src/lib/specialists.ts`.
 *
 * The runInTx helper treats any sql lacking a `.end` method as a
 * TransactionSql and just invokes the callback directly with the same
 * handle. That means a single `vi.fn()` plays both roles: the outer sql
 * and the inner `tx`. We also need a `.json` method on the mock so
 * `emitAuditEvent` can stringify metadata.
 *
 * Focus: pure-function `rowToSpecialist`, plus `upsertSpecialist` /
 * `getSpecialistByAuth0Id` / `getSpecialistByWallet` SQL surfaces with
 * particular attention to the source-tag derivation logic
 * (wallet| / provisioned| / auth0).
 */

import { describe, it, expect, vi } from "vitest";
import type postgres from "postgres";
import {
  rowToSpecialist,
  upsertSpecialist,
  getSpecialistById,
  getSpecialistByAuth0Id,
  getSpecialistByWallet,
} from "../../src/lib/specialists.js";

type FakeSql = postgres.Sql & ReturnType<typeof vi.fn> & {
  json: (v: unknown) => unknown;
};

function fakeSql(): FakeSql {
  const tag = vi.fn() as unknown as FakeSql;
  // Attach .json so emitAuditEvent can call sql.json(metadata).
  tag.json = (v) => v;
  return tag;
}

function fakeSpecialistRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "spec-1",
    owner_id: null,
    auth0_user_id: "auth0|u",
    email: "u@example.com",
    stripe_customer_id: null,
    stripe_subscription_id: null,
    wallet_address: null,
    disabled_at: null,
    created_at: new Date("2024-01-01T00:00:00Z"),
    updated_at: new Date("2024-01-02T00:00:00Z"),
    ...over,
  };
}

describe("specialists", () => {
  describe("rowToSpecialist (pure)", () => {
    it("maps snake_case columns to camelCase fields", () => {
      const out = rowToSpecialist(fakeSpecialistRow());
      expect(out).toEqual({
        id: "spec-1",
        ownerId: null,
        auth0UserId: "auth0|u",
        email: "u@example.com",
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        walletAddress: null,
        disabledAt: null,
        createdAt: new Date("2024-01-01T00:00:00Z"),
        updatedAt: new Date("2024-01-02T00:00:00Z"),
      });
    });

    it("collapses undefined values to null for nullable columns", () => {
      const out = rowToSpecialist({
        id: "x",
        created_at: new Date(0),
        updated_at: new Date(0),
      });
      expect(out.ownerId).toBeNull();
      expect(out.auth0UserId).toBeNull();
      expect(out.email).toBeNull();
      expect(out.stripeCustomerId).toBeNull();
      expect(out.stripeSubscriptionId).toBeNull();
      expect(out.walletAddress).toBeNull();
      expect(out.disabledAt).toBeNull();
    });
  });

  describe("getSpecialistById", () => {
    it("returns null when no row is found", async () => {
      const sql = fakeSql();
      sql.mockResolvedValueOnce([]);
      expect(await getSpecialistById(sql, "missing")).toBeNull();
    });

    it("returns a mapped specialist when found", async () => {
      const sql = fakeSql();
      sql.mockResolvedValueOnce([fakeSpecialistRow()]);
      const out = await getSpecialistById(sql, "spec-1");
      expect(out?.id).toBe("spec-1");
      expect(out?.email).toBe("u@example.com");
    });
  });

  describe("getSpecialistByAuth0Id", () => {
    it("returns null when no row is found", async () => {
      const sql = fakeSql();
      sql.mockResolvedValueOnce([]);
      expect(await getSpecialistByAuth0Id(sql, "auth0|nope")).toBeNull();
    });

    it("returns a mapped specialist when found", async () => {
      const sql = fakeSql();
      sql.mockResolvedValueOnce([
        fakeSpecialistRow({ auth0_user_id: "auth0|abc" }),
      ]);
      const out = await getSpecialistByAuth0Id(sql, "auth0|abc");
      expect(out?.auth0UserId).toBe("auth0|abc");
    });
  });

  describe("getSpecialistByWallet", () => {
    it("returns null when no row is found", async () => {
      const sql = fakeSql();
      sql.mockResolvedValueOnce([]);
      expect(await getSpecialistByWallet(sql, "0xABC")).toBeNull();
    });

    it("normalizes the address to lowercase before querying", async () => {
      const sql = fakeSql();
      sql.mockResolvedValueOnce([
        fakeSpecialistRow({ wallet_address: "0xabc" }),
      ]);
      const out = await getSpecialistByWallet(sql, "0xABC");
      expect(out?.walletAddress).toBe("0xabc");

      // Inspect the SQL call: the substituted value is the 2nd positional
      // arg (the strings array is the first).
      const callArgs = sql.mock.calls[0];
      // values come after the strings array
      const values = callArgs.slice(1);
      expect(values).toContain("0xabc");
      expect(values).not.toContain("0xABC");
    });
  });

  describe("upsertSpecialist source-tag derivation", () => {
    it("UPDATE branch returns isNew=false and does not emit an audit event", async () => {
      const sql = fakeSql();
      // 1) SELECT existing -> returns the row.
      sql.mockResolvedValueOnce([fakeSpecialistRow({ id: "spec-1" })]);
      // 2) UPDATE ... RETURNING * -> returns the updated row.
      sql.mockResolvedValueOnce([
        fakeSpecialistRow({ id: "spec-1", email: "new@e.com" }),
      ]);

      const out = await upsertSpecialist(sql, {
        auth0UserId: "auth0|u",
        email: "new@e.com",
      });

      expect(out.isNew).toBe(false);
      expect(out.specialist.email).toBe("new@e.com");
      // Two SQL calls — no audit emission on update.
      expect(sql.mock.calls).toHaveLength(2);
    });

    it("INSERT branch tags source='auth0' for normal subs", async () => {
      const sql = fakeSql();
      // 1) SELECT existing -> none.
      sql.mockResolvedValueOnce([]);
      // 2) INSERT ... RETURNING * -> the new row.
      sql.mockResolvedValueOnce([
        fakeSpecialistRow({ id: "spec-new", auth0_user_id: "auth0|u" }),
      ]);
      // 3) emitAuditEvent INSERT.
      sql.mockResolvedValueOnce([]);

      const out = await upsertSpecialist(sql, {
        auth0UserId: "auth0|u",
        email: "u@e.com",
      });
      expect(out.isNew).toBe(true);
      expect(out.specialist.id).toBe("spec-new");

      // The 3rd call is the audit INSERT. Its substituted values include the
      // metadata JSON which our fakeSql.json passes through unchanged.
      const auditValues = sql.mock.calls[2].slice(1);
      const metadata = auditValues.find(
        (v) =>
          typeof v === "object" &&
          v !== null &&
          "source" in (v as Record<string, unknown>),
      ) as Record<string, unknown> | undefined;
      expect(metadata).toEqual({ kind: "owner", source: "auth0" });
    });

    it("INSERT branch tags source='wallet' for wallet| subs", async () => {
      const sql = fakeSql();
      sql.mockResolvedValueOnce([]);
      sql.mockResolvedValueOnce([
        fakeSpecialistRow({
          id: "spec-w",
          auth0_user_id: "wallet|0xabc",
        }),
      ]);
      sql.mockResolvedValueOnce([]);

      const out = await upsertSpecialist(sql, {
        auth0UserId: "wallet|0xabc",
        email: "0xabc@wallet.eloquentpoll.com",
      });
      expect(out.isNew).toBe(true);

      const auditValues = sql.mock.calls[2].slice(1);
      const metadata = auditValues.find(
        (v) =>
          typeof v === "object" &&
          v !== null &&
          "source" in (v as Record<string, unknown>),
      ) as Record<string, unknown> | undefined;
      expect(metadata).toEqual({ kind: "owner", source: "wallet" });
    });

    it("INSERT branch tags source='provision' for provisioned| subs", async () => {
      const sql = fakeSql();
      sql.mockResolvedValueOnce([]);
      sql.mockResolvedValueOnce([
        fakeSpecialistRow({
          id: "spec-p",
          auth0_user_id: "provisioned|tester",
        }),
      ]);
      sql.mockResolvedValueOnce([]);

      const out = await upsertSpecialist(sql, {
        auth0UserId: "provisioned|tester",
        email: "tester@example.com",
      });
      expect(out.isNew).toBe(true);

      const auditValues = sql.mock.calls[2].slice(1);
      const metadata = auditValues.find(
        (v) =>
          typeof v === "object" &&
          v !== null &&
          "source" in (v as Record<string, unknown>),
      ) as Record<string, unknown> | undefined;
      expect(metadata).toEqual({ kind: "owner", source: "provision" });
    });
  });
});
