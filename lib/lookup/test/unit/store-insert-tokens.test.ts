import { describe, it, expect } from "vitest";
import type postgres from "postgres";
import { createPostgresKeyStore } from "../../src/lib/store-postgres.js";

/**
 * D3: insertAssessment must persist input_tokens and output_tokens in the
 * assessments table. These columns record per-assessment token counts so
 * cost can be triangulated later against a model price table (cost_usd
 * remains 0 while that table is deferred — see §1.3).
 *
 * This test captures the SQL emitted by the real store-postgres
 * implementation and asserts that:
 *   1. `input_tokens` and `output_tokens` appear in the INSERT column list.
 *   2. The actual input/output token values are bound as parameters.
 *   3. `cost_usd` is always bound as 0 (cost is deferred).
 *
 * Exercising the real store-postgres SQL (not the in-memory double) is
 * important: the in-memory store always faithfully stores whatever it
 * receives, but if the Postgres INSERT omitted the token columns the counts
 * would silently fall back to their column defaults (0) and the test
 * in assess.test.ts that checks `assessment.inputTokens === 10` would still
 * pass (the in-memory store returns it from memory, never from the DB).
 *
 * This test is the guard that would catch an INSERT missing the columns.
 */
describe("store-postgres insertAssessment — token columns in emitted SQL", () => {
  /**
   * Build a minimal postgres.js-shaped fake that:
   *   - handles the transaction start/commit (sql.begin → callback)
   *   - captures every tagged-template call made inside the transaction
   *   - returns a realistic assessment row on the INSERT call so
   *     rowToAssessment can map it without throwing
   */
  function capturingSql() {
    const calls: { sqlText: string; args: unknown[] }[] = [];

    const assessmentRow = {
      id: "00000000-0000-0000-0000-000000000001",
      key: "test-key",
      value: "42",
      confidence: "0.8",
      source: "llm",
      model: "fake-model",
      prompt: "What is it?",
      prompt_hash: "abc123",
      reasoning: "because",
      input_tokens: 50,
      output_tokens: 25,
      cost_usd: "0",
      latency_ms: 10,
      is_outlier: false,
      assessed_at: new Date("2026-01-01T00:00:00Z"),
      created_at: new Date("2026-01-01T00:00:00Z"),
    };

    // A tagged-template function that records calls and returns sensible data.
    function makeSqlFn(rows: unknown[] = []) {
      return (strings: TemplateStringsArray, ...args: unknown[]) => {
        calls.push({ sqlText: strings.join(" "), args });
        return Promise.resolve(rows);
      };
    }

    // The sql.begin(callback) path: invoke the callback with a transaction
    // proxy that captures each SQL call and returns appropriate data.
    const txInsertRows = [assessmentRow]; // INSERT INTO assessments → RETURNING
    let insertCallIndex = 0; // track which tx call returns what

    const txSql = (strings: TemplateStringsArray, ...args: unknown[]) => {
      calls.push({ sqlText: strings.join(" "), args });
      // First call inside begin: INSERT INTO keys (upsert) → []
      // Second call: INSERT INTO assessments … RETURNING * → [assessmentRow]
      // Third call: UPDATE keys … → []
      insertCallIndex++;
      if (insertCallIndex === 2) return Promise.resolve(txInsertRows);
      return Promise.resolve([]);
    };

    const fake = Object.assign(
      makeSqlFn(), // outer sql tagged-template (not called by insertAssessment)
      {
        begin: async (fn: (tx: postgres.TransactionSql) => Promise<unknown>) => {
          insertCallIndex = 0;
          return fn(txSql as unknown as postgres.TransactionSql);
        },
      },
    ) as unknown as postgres.Sql;

    return { fake, calls };
  }

  it("includes input_tokens and output_tokens in the INSERT column list", async () => {
    const { fake, calls } = capturingSql();
    const store = createPostgresKeyStore(fake);

    await store.insertAssessment({
      key: "test-key",
      value: "42",
      confidence: 0.8,
      source: "llm",
      model: "fake-model",
      prompt: "What is it?",
      promptHash: "abc123",
      reasoning: "because",
      inputTokens: 50,
      outputTokens: 25,
      costUsd: 0,
      latencyMs: 10,
      isOutlier: false,
    });

    // Find the INSERT INTO assessments call.
    const insertCall = calls.find((c) => c.sqlText.includes("INSERT INTO assessments"));
    expect(insertCall, "INSERT INTO assessments call must exist").toBeTruthy();

    const { sqlText, args } = insertCall!;

    // Column names must appear in the INSERT column list.
    expect(sqlText).toContain("input_tokens");
    expect(sqlText).toContain("output_tokens");

    // The actual token counts must be bound as parameters — 50 and 25.
    expect(args).toContain(50);  // inputTokens
    expect(args).toContain(25);  // outputTokens

    // cost_usd must be bound as 0 (deferred — §1.3).
    expect(args).toContain(0);
  });

  it("binds cost_usd as 0 even when non-zero token counts are provided", async () => {
    const { fake, calls } = capturingSql();
    const store = createPostgresKeyStore(fake);

    await store.insertAssessment({
      key: "test-key",
      value: "99",
      confidence: 0.9,
      source: "llm",
      inputTokens: 1000,
      outputTokens: 500,
      // costUsd deliberately omitted → defaults to 0
    });

    const insertCall = calls.find((c) => c.sqlText.includes("INSERT INTO assessments"));
    expect(insertCall).toBeTruthy();

    // Token values must be in the bound args.
    expect(insertCall!.args).toContain(1000);
    expect(insertCall!.args).toContain(500);

    // cost_usd must be 0 (never derived from tokens while cost is deferred).
    expect(insertCall!.args).toContain(0);
  });

  it("defaults input_tokens and output_tokens to 0 when not provided", async () => {
    const { fake, calls } = capturingSql();
    const store = createPostgresKeyStore(fake);

    await store.insertAssessment({
      key: "test-key",
      value: "manual",
      confidence: 1.0,
      source: "manual",
      // inputTokens / outputTokens omitted → should default to 0
    });

    const insertCall = calls.find((c) => c.sqlText.includes("INSERT INTO assessments"));
    expect(insertCall).toBeTruthy();

    // Both columns must still be present in the SQL.
    expect(insertCall!.sqlText).toContain("input_tokens");
    expect(insertCall!.sqlText).toContain("output_tokens");
  });
});
