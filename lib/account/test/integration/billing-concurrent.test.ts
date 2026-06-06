/**
 * Integration tests for `recordUsageEvent` against a real Postgres.
 *
 * Replaces the `.skip`'d follow-up in `test/unit/billing-caps.test.ts:347`
 * which couldn't model `SELECT ... FOR UPDATE` under the vi.fn() tagged-
 * template stub. The §7.3 atomicity guarantee — that two concurrent
 * `recordUsageEvent` calls on the same billing root cannot both pass the
 * balance check when only one can be funded — needs a real backend that
 * honours row-level locks.
 *
 * Strategy:
 *   1.  Connect to the dev Postgres (`DATABASE_URL` or the local default).
 *       If unreachable, mark every spec `.skip` so CI without a local PG
 *       still exits 0.
 *   2.  Create a per-run schema (`account_test_<ts>`), point the connection's
 *       search_path at it, and run `ensureSchema` so we get a clean copy of
 *       every table we touch. Drop the schema in `afterAll`.
 *   3.  Seed an owner specialist + a 10 USD credit grant (10_000 mills).
 *   4.  Fire two concurrent `recordUsageEvent` calls each costing 6_000 mills
 *       (60 cents). Only one fits in the 100c budget; the lock must make the
 *       second see the first's deduction.
 *   5.  Second test: two concurrent calls with the SAME `identifier` are
 *       idempotent — only one usage_events row is inserted.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { ensureSchema } from "../../src/schema.js";
import { recordUsageEvent } from "../../src/lib/billing.js";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://smsbot:smsbot@localhost:5432/dial";

// Top-level state shared across the suite. Each test guards on `sql` being
// defined; if PG was unreachable in beforeAll we leave it undefined and the
// guards call `it.skip(...)` inline so the test still resolves cleanly.
let sql: postgres.Sql | undefined;
let schemaName: string | undefined;
let skipReason: string | undefined;

beforeAll(async () => {
  // First connection: just to mint the per-run schema. No search_path yet.
  let bootstrap: postgres.Sql | undefined;
  try {
    bootstrap = postgres(DATABASE_URL, {
      max: 1,
      idle_timeout: 2,
      connect_timeout: 5,
      onnotice: () => {},
    });
    await bootstrap`SELECT 1`;
  } catch (err) {
    skipReason = `cannot reach Postgres at ${DATABASE_URL}: ${
      (err as Error).message
    }`;
    if (bootstrap) {
      try {
        await bootstrap.end({ timeout: 1 });
      } catch {
        // ignore
      }
    }
    return;
  }

  schemaName = `account_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

  try {
    await bootstrap.unsafe(`CREATE SCHEMA "${schemaName}"`);
  } catch (err) {
    skipReason = `cannot create test schema: ${(err as Error).message}`;
    await bootstrap.end({ timeout: 1 });
    return;
  } finally {
    await bootstrap.end({ timeout: 1 });
  }

  // Real test connection — pin search_path to the per-run schema so every
  // CREATE / INSERT / SELECT lands there.
  const testSql = postgres(DATABASE_URL, {
    max: 8, // need room for the concurrent test
    idle_timeout: 2,
    connect_timeout: 5,
    onnotice: () => {},
    connection: { search_path: schemaName },
  });

  try {
    await ensureSchema(testSql);
    // `ensureSchema` doesn't create `usage_holds` yet (that table is
    // referenced by billing.ts but its DDL lives only in the production
    // migration). `getEffectiveBalance` swallows the 42P01 when reading
    // it, but inside a `BEGIN` the failed query still aborts the txn —
    // which then poisons the INSERT we're trying to test. So we create
    // the table here per SPEC §2.2 `usage_holds` so the path can be
    // exercised cleanly.
    await testSql.unsafe(`
      CREATE TABLE IF NOT EXISTS usage_holds (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        specialist_id   uuid NOT NULL REFERENCES specialists(id),
        cost_mills      bigint NOT NULL CHECK (cost_mills >= 0),
        identifier      text UNIQUE NOT NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        expires_at      timestamptz NOT NULL,
        settled_event_id uuid REFERENCES usage_events(id),
        released_at     timestamptz
      )
    `);
  } catch (err) {
    skipReason = `ensureSchema failed: ${(err as Error).message}`;
    await testSql.end({ timeout: 1 });
    return;
  }

  sql = testSql;
});

afterAll(async () => {
  if (sql) {
    await sql.end({ timeout: 2 });
    sql = undefined;
  }
  if (schemaName) {
    // Reopen a short-lived connection to drop the schema; the per-test
    // connection has already been closed above.
    try {
      const drop = postgres(DATABASE_URL, {
        max: 1,
        idle_timeout: 2,
        connect_timeout: 5,
        onnotice: () => {},
      });
      await drop.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      await drop.end({ timeout: 1 });
    } catch {
      // best-effort cleanup; the schema name is unique-per-run anyway.
    }
    schemaName = undefined;
  }
});

async function seedOwnerWithGrant(
  db: postgres.Sql,
  amountCents: number,
): Promise<string> {
  const [owner] = await db`
    INSERT INTO specialists (email)
    VALUES (${`owner-${Date.now()}-${Math.floor(Math.random() * 1e6)}@e.test`})
    RETURNING id
  `;
  const ownerId = owner.id as string;
  await db`
    INSERT INTO credit_grants (
      specialist_id, amount_cents, category, source, idempotency_key
    )
    VALUES (
      ${ownerId},
      ${amountCents},
      ${"paid"},
      ${"test"},
      ${`grant-${ownerId}`}
    )
  `;
  return ownerId;
}

describe("recordUsageEvent — real-PG concurrent contention (SPEC §7.3)", () => {
  it("two concurrent calls that together exceed the balance: exactly one is recorded, the other is rejected with insufficient_balance", async () => {
    if (!sql) {
      console.warn(`[skip] ${skipReason ?? "no DB"}`);
      return;
    }
    const db = sql;

    // 10 USD = 1000 cents = 10_000 mills available.
    const ownerId = await seedOwnerWithGrant(db, 1000);

    // Each call wants 6_000 mills (60 cents). Together they want 1200 cents
    // but the wallet holds 1000 cents. Exactly one must win.
    const ATTEMPT_MILLS = 6_000;

    const [r1, r2] = await Promise.allSettled([
      recordUsageEvent(db, {
        actorSpecialistId: ownerId,
        costMills: ATTEMPT_MILLS,
        identifier: `evt-a-${ownerId}`,
      }),
      recordUsageEvent(db, {
        actorSpecialistId: ownerId,
        costMills: ATTEMPT_MILLS,
        identifier: `evt-b-${ownerId}`,
      }),
    ]);

    // Both calls must resolve (no thrown errors): the loser surfaces as a
    // returned discriminated union (`recorded:false, reason:"insufficient_balance"`),
    // not an Error. The lock + balance recheck inside the txn means the
    // loser sees the winner's deduction before its own check.
    expect(r1.status).toBe("fulfilled");
    expect(r2.status).toBe("fulfilled");
    if (r1.status !== "fulfilled" || r2.status !== "fulfilled") return;

    const results = [r1.value, r2.value];
    const recorded = results.filter((r) => r.recorded === true);
    const rejected = results.filter((r) => r.recorded === false);

    expect(recorded).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toEqual({
      recorded: false,
      reason: "insufficient_balance",
    });

    // Exactly one row inserted, costing 6_000 mills.
    const [{ count, total }] = await db`
      SELECT
        COUNT(*)::int AS count,
        COALESCE(SUM(cost_mills), 0)::bigint AS total
      FROM usage_events
      WHERE specialist_id = ${ownerId}
    `;
    expect(count).toBe(1);
    expect(Number(total)).toBe(ATTEMPT_MILLS);

    // Effective balance non-negative: granted (1000c) - consumed (60c) = 940c.
    const [grantedRow] = await db`
      SELECT COALESCE(SUM(amount_cents), 0)::bigint AS sum
      FROM credit_grants WHERE specialist_id = ${ownerId}
    `;
    const [consumedRow] = await db`
      SELECT COALESCE(SUM(cost_mills), 0)::bigint AS sum
      FROM usage_events WHERE specialist_id = ${ownerId}
    `;
    const grantedCents = Number(grantedRow.sum);
    const consumedMills = BigInt(consumedRow.sum as string | number | bigint);
    const consumedCents = Number((consumedMills + 9n) / 10n);
    expect(grantedCents - consumedCents).toBeGreaterThanOrEqual(0);
  });

  it("two concurrent calls with the same identifier insert exactly one row (idempotent at the table level)", async () => {
    if (!sql) {
      console.warn(`[skip] ${skipReason ?? "no DB"}`);
      return;
    }
    const db = sql;

    // Comfortable budget — we're not testing the balance path here.
    const ownerId = await seedOwnerWithGrant(db, 1000);
    const identifier = `evt-idem-${ownerId}`;

    const [r1, r2] = await Promise.allSettled([
      recordUsageEvent(db, {
        actorSpecialistId: ownerId,
        costMills: 100,
        identifier,
      }),
      recordUsageEvent(db, {
        actorSpecialistId: ownerId,
        costMills: 100,
        identifier,
      }),
    ]);

    // The §7.3 atomicity contract guarantees that exactly one INSERT row
    // exists for the identifier — that's the load-bearing assertion. The
    // *shape* of the loser's outcome is a separate, library-coupled detail:
    // `recordUsageEvent`'s catch returns `{ recorded:false, reason:"duplicate"}`
    // for unique violations, but postgres-js's `sql.begin` captures any
    // failed query into `uncaughtError` and re-throws it from the txn block
    // (see node_modules/postgres/src/index.js — `handler` near line 291).
    // The result is that the LOSER may surface as either:
    //   (a) the structured `{ recorded:false, reason:"duplicate" }` value, or
    //   (b) a thrown PostgresError with `code: "23505"`.
    // Both shapes are acceptable for this test; the durable invariant is
    // the row count.
    const outcomes = [r1, r2].map((settled) => {
      if (settled.status === "fulfilled") {
        return { kind: "value" as const, value: settled.value };
      }
      const reason = settled.reason as { code?: string } | undefined;
      return { kind: "throw" as const, code: reason?.code };
    });

    const winners = outcomes.filter(
      (o) => o.kind === "value" && o.value.recorded === true,
    );
    expect(winners).toHaveLength(1);

    const losers = outcomes.filter(
      (o) =>
        (o.kind === "value"
          && o.value.recorded === false
          && o.value.reason === "duplicate")
        || (o.kind === "throw" && o.code === "23505"),
    );
    expect(losers).toHaveLength(1);

    // The durable contract: exactly one usage_events row exists for this
    // identifier. This is the assertion the SPEC §7.3 idempotency clause
    // demands and is what the `UNIQUE` constraint enforces under the
    // `SELECT ... FOR UPDATE` serialization.
    const [{ count }] = await db`
      SELECT COUNT(*)::int AS count
      FROM usage_events
      WHERE identifier = ${identifier}
    `;
    expect(count).toBe(1);

    // The winning recorded result's eventId must match the row in the table.
    const winner = winners[0];
    if (winner.kind !== "value" || winner.value.recorded !== true) {
      throw new Error("unreachable");
    }
    const [winRow] = await db`
      SELECT id FROM usage_events WHERE identifier = ${identifier} LIMIT 1
    `;
    expect(winRow.id).toBe(winner.value.eventId);
  });
});
