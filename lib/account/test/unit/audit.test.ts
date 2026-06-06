/**
 * Unit tests for `lib/account/src/lib/audit.ts`.
 *
 * Coverage targets:
 *   - runInTx dispatch: top-level Sql (has `.end`) opens a tx via .begin;
 *     a TransactionSql (no `.end`) is reused without nesting.
 *   - emitAuditEvent: wraps the values through sql.json when metadata is
 *     present, and emits null metadata when omitted.
 *   - listAuditEvents: limit clamp (min 1, max 200, default 50),
 *     pagination cursor logic (nextBefore = null when no extra row,
 *     otherwise = ISO timestamp of the last returned row).
 */

import { describe, it, expect, vi } from "vitest";
import type postgres from "postgres";
import {
  runInTx,
  emitAuditEvent,
  listAuditEvents,
} from "../../src/lib/audit.js";

type FakeSql = postgres.Sql & ReturnType<typeof vi.fn> & {
  json: (v: unknown) => unknown;
};

function fakeTxSql(): FakeSql {
  const tag = vi.fn() as unknown as FakeSql;
  tag.json = (v) => v;
  return tag;
}

describe("audit", () => {
  describe("runInTx", () => {
    it("calls sql.begin when the handle is top-level (has .end)", async () => {
      const tx = fakeTxSql();
      const begin = vi.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx));
      const sql = Object.assign(fakeTxSql(), {
        end: () => {},
        begin,
      }) as unknown as postgres.Sql;

      const out = await runInTx(sql, async (handle) => {
        expect(handle).toBe(tx);
        return "ok";
      });
      expect(out).toBe("ok");
      expect(begin).toHaveBeenCalledTimes(1);
    });

    it("reuses the handle directly when it is already a transaction (no .end)", async () => {
      const tx = fakeTxSql();
      const out = await runInTx(tx, async (handle) => {
        expect(handle).toBe(tx);
        return 42;
      });
      expect(out).toBe(42);
    });
  });

  describe("emitAuditEvent", () => {
    it("inserts with non-null sql.json(metadata) when metadata is present", async () => {
      const sql = fakeTxSql();
      // Sniff the json call.
      const jsonSpy = vi.fn((v: unknown) => ({ __wrapped: v }));
      (sql as unknown as { json: typeof jsonSpy }).json = jsonSpy;
      sql.mockResolvedValueOnce([]);

      await emitAuditEvent(sql, {
        eventType: "key.issued",
        actorSpecialistId: "a",
        targetSpecialistId: "t",
        metadata: { foo: "bar" },
        sourceIp: "1.2.3.4",
      });

      expect(jsonSpy).toHaveBeenCalledWith({ foo: "bar" });
      // The wrapped json appears among the substituted values.
      const values = sql.mock.calls[0].slice(1);
      expect(values).toContainEqual({ __wrapped: { foo: "bar" } });
      expect(values).toContain("key.issued");
      expect(values).toContain("a");
      expect(values).toContain("t");
      expect(values).toContain("1.2.3.4");
    });

    it("inserts null metadata when omitted", async () => {
      const sql = fakeTxSql();
      const jsonSpy = vi.fn();
      (sql as unknown as { json: typeof jsonSpy }).json = jsonSpy;
      sql.mockResolvedValueOnce([]);

      await emitAuditEvent(sql, { eventType: "specialist.disabled" });

      expect(jsonSpy).not.toHaveBeenCalled();
      const values = sql.mock.calls[0].slice(1);
      // 5 positional bindings — event_type, actor, target, metadata, source_ip.
      // metadata and source_ip should both be null.
      const nullCount = values.filter((v) => v === null).length;
      // actor, target, metadata, source_ip are all null when omitted.
      expect(nullCount).toBeGreaterThanOrEqual(4);
    });
  });

  describe("listAuditEvents", () => {
    // listAuditEvents interpolates two nested `sql` fragments (for the
    // optional before / eventTypes filters) inside the main SELECT. JS
    // evaluates inner tagged templates before the outer one, so the call
    // order is: fragment-1, fragment-2, main-SELECT. Our fake tag returns
    // [] by default for the two fragments and the queued value for the
    // main SELECT.
    function queueRows(sql: FakeSql, rows: unknown[]): void {
      sql.mockResolvedValueOnce([]); // before-fragment
      sql.mockResolvedValueOnce([]); // eventTypes-fragment
      sql.mockResolvedValueOnce(rows); // the actual SELECT
    }

    it("clamps limit to the [1, 200] range and uses 50 by default", async () => {
      const sql = fakeTxSql();
      queueRows(sql, []);
      await listAuditEvents(sql, { specialistId: "s" });
      // The 3rd call is the main SELECT.
      const values = sql.mock.calls[2].slice(1);
      // The substituted limit value is LIMIT + 1 → 51 by default.
      expect(values).toContain(51);
    });

    it("clamps an over-large limit down to 200", async () => {
      const sql = fakeTxSql();
      queueRows(sql, []);
      await listAuditEvents(sql, { specialistId: "s", limit: 9999 });
      const values = sql.mock.calls[2].slice(1);
      expect(values).toContain(201);
    });

    it("clamps a too-small limit up to 1", async () => {
      const sql = fakeTxSql();
      queueRows(sql, []);
      await listAuditEvents(sql, { specialistId: "s", limit: 0 });
      const values = sql.mock.calls[2].slice(1);
      expect(values).toContain(2); // limit+1 = 2
    });

    it("returns nextBefore=null when the result fits exactly", async () => {
      const sql = fakeTxSql();
      queueRows(sql, [
        {
          id: "e1",
          event_type: "key.issued",
          actor_specialist_id: "a",
          target_specialist_id: "t",
          metadata: null,
          created_at: new Date("2024-06-01T00:00:00Z"),
        },
      ]);
      const out = await listAuditEvents(sql, {
        specialistId: "s",
        limit: 50,
      });
      expect(out.events).toHaveLength(1);
      expect(out.nextBefore).toBeNull();
    });

    it("returns nextBefore=<lastIso> when there is an extra row to page through", async () => {
      const sql = fakeTxSql();
      // limit=2 -> LIMIT 3 internally -> if we return 3 rows the last is trimmed.
      const rows = [
        {
          id: "e1",
          event_type: "key.issued",
          actor_specialist_id: "a",
          target_specialist_id: "t",
          metadata: null,
          created_at: new Date("2024-06-03T00:00:00Z"),
        },
        {
          id: "e2",
          event_type: "key.revoked",
          actor_specialist_id: "a",
          target_specialist_id: "t",
          metadata: null,
          created_at: new Date("2024-06-02T00:00:00Z"),
        },
        {
          id: "e3",
          event_type: "specialist.disabled",
          actor_specialist_id: "a",
          target_specialist_id: "t",
          metadata: null,
          created_at: new Date("2024-06-01T00:00:00Z"),
        },
      ];
      queueRows(sql, rows);

      const out = await listAuditEvents(sql, {
        specialistId: "s",
        limit: 2,
      });
      expect(out.events).toHaveLength(2);
      expect(out.events.map((e) => e.id)).toEqual(["e1", "e2"]);
      // Cursor is the last returned row's createdAt as ISO.
      expect(out.nextBefore).toBe(new Date("2024-06-02T00:00:00Z").toISOString());
    });
  });
});
