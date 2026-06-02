import { describe, it, expect } from "vitest";
import { db } from "../../src/db.js";
import { sql } from "drizzle-orm";

describe("Database schema", () => {
  it("has all required tables", async () => {
    const result = await db.execute(sql`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public'
      ORDER BY table_name
    `);
    const tableNames = result.map((r: Record<string, unknown>) => r.table_name);
    expect(tableNames).toContain("users");
    expect(tableNames).toContain("ep_inputs");
    expect(tableNames).toContain("ep_results");
  });

  it("ep_results has early termination columns", async () => {
    const result = await db.execute(sql`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'ep_results' AND table_schema = 'public'
      ORDER BY column_name
    `);
    const columns = result.map((r: Record<string, unknown>) => r.column_name);
    expect(columns).toContain("early_terminated");
    expect(columns).toContain("termination_reason");
    expect(columns).toContain("confidence_threshold");
    expect(columns).toContain("max_cost_usd");
    expect(columns).toContain("models_skipped");
  });

  it("ep_inputs has confidence/cost columns", async () => {
    const result = await db.execute(sql`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'ep_inputs' AND table_schema = 'public'
      ORDER BY column_name
    `);
    const columns = result.map((r: Record<string, unknown>) => r.column_name);
    expect(columns).toContain("confidence_threshold");
    expect(columns).toContain("max_cost_usd");
  });

  it("enforces unique result_id constraint", async () => {
    // Insert a user first
    const [user] = await db.execute(sql`
      INSERT INTO users (auth0_user_id, email) VALUES ('test-schema-user', 'test@example.com')
      RETURNING id
    `);
    const userId = (user as Record<string, unknown>).id;

    // Insert an input
    const [input] = await db.execute(sql`
      INSERT INTO ep_inputs (user_id, prompt, options, poll_type) VALUES (${userId}, 'Test prompt', '["Yes","No"]'::jsonb, 'fptp')
      RETURNING id
    `);
    const inputId = (input as Record<string, unknown>).id;

    // Insert first result
    await db.execute(sql`
      INSERT INTO ep_results (result_id, user_id, input_id, gate_id, status, poll_type, is_tie, tally, votes, models_requested, models_succeeded)
      VALUES ('EP-2026-01-01-abc123', ${userId}, ${inputId}, 'test-gate', 'success', 'fptp', false, '{"Yes":2,"No":1}'::jsonb, '[]'::jsonb, 3, 3)
    `);

    // Duplicate result_id should fail
    await expect(
      db.execute(sql`
        INSERT INTO ep_results (result_id, user_id, input_id, gate_id, status, poll_type, is_tie, tally, votes, models_requested, models_succeeded)
        VALUES ('EP-2026-01-01-abc123', ${userId}, ${inputId}, 'test-gate', 'success', 'fptp', false, '{"Yes":2,"No":1}'::jsonb, '[]'::jsonb, 3, 3)
      `)
    ).rejects.toThrow();

    // Cleanup
    await db.execute(sql`DELETE FROM ep_results WHERE user_id = ${userId}`);
    await db.execute(sql`DELETE FROM ep_inputs WHERE user_id = ${userId}`);
    await db.execute(sql`DELETE FROM users WHERE id = ${userId}`);
  });

  it("new columns have correct defaults (existing INSERTs still work)", async () => {
    // Clean up any leftover from previous runs
    await db.execute(sql`DELETE FROM ep_results WHERE user_id IN (SELECT id FROM users WHERE auth0_user_id = 'test-schema-defaults')`);
    await db.execute(sql`DELETE FROM ep_inputs WHERE user_id IN (SELECT id FROM users WHERE auth0_user_id = 'test-schema-defaults')`);
    await db.execute(sql`DELETE FROM users WHERE auth0_user_id = 'test-schema-defaults'`);

    const [user] = await db.execute(sql`
      INSERT INTO users (auth0_user_id, email) VALUES ('test-schema-defaults', 'defaults@example.com')
      RETURNING id
    `);
    const userId = (user as Record<string, unknown>).id;

    const [input] = await db.execute(sql`
      INSERT INTO ep_inputs (user_id, prompt, options, poll_type) VALUES (${userId}, 'Test defaults', '["A","B"]'::jsonb, 'fptp')
      RETURNING id
    `);
    const inputId = (input as Record<string, unknown>).id;

    // Insert without specifying new columns — should use defaults
    const [result] = await db.execute(sql`
      INSERT INTO ep_results (result_id, user_id, input_id, gate_id, status, poll_type, is_tie, tally, votes, models_requested, models_succeeded)
      VALUES ('EP-2026-01-01-def456', ${userId}, ${inputId}, 'test-gate', 'success', 'fptp', false, '{"A":1,"B":0}'::jsonb, '[]'::jsonb, 2, 2)
      RETURNING early_terminated, models_skipped, confidence_threshold, max_cost_usd
    `);

    const row = result as Record<string, unknown>;
    expect(row.early_terminated).toBe(false);
    expect(row.models_skipped).toBe(0);
    expect(String(row.confidence_threshold)).toBe("0.950");
    expect(String(row.max_cost_usd)).toBe("1.00");

    // Cleanup
    await db.execute(sql`DELETE FROM ep_results WHERE user_id = ${userId}`);
    await db.execute(sql`DELETE FROM ep_inputs WHERE user_id = ${userId}`);
    await db.execute(sql`DELETE FROM users WHERE id = ${userId}`);
  });
});
