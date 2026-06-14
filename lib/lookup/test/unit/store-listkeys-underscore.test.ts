import { describe, it, expect } from "vitest";
import type postgres from "postgres";
import { createPostgresKeyStore } from "../../src/lib/store-postgres.js";

/**
 * D10: listKeys must treat the `prefix` as a LITERAL prefix — `_` and `%` in the
 * prefix are common (e.g. `ads:google_ads:cpc`) and must not act as LIKE
 * wildcards. The fix escapes the prefix (escapeLike) AND sets a backslash LIKE
 * escape character via `ESCAPE '\'`.
 *
 * The bug this guards against is subtle: in the postgres.js tagged template the
 * SQL is built from the COOKED template strings, so a source literal of
 * `ESCAPE '\'` collapses to `ESCAPE ''` (escape DISABLED) — which both breaks the
 * `\_` escaping and injects literal backslashes, so EVERY prefix containing `_`
 * matches nothing. The source must therefore write `ESCAPE '\\'` so the cooked
 * SQL is `ESCAPE '\'`. We assert the emitted SQL + bound parameter directly so
 * this can be verified offline (the lookup suite has no live Postgres).
 */
describe("listKeys prefix — escapes LIKE metacharacters in the emitted SQL", () => {
  function capturingSql() {
    const calls: { sqlText: string; args: unknown[] }[] = [];
    const fake = ((strings: TemplateStringsArray, ...args: unknown[]) => {
      // Join the cooked segments exactly as postgres.js consumes them.
      calls.push({ sqlText: strings.join(" "), args });
      return Promise.resolve([]);
    }) as unknown as postgres.Sql;
    return { fake, calls };
  }

  it("binds an escaped LIKE pattern and enables a backslash ESCAPE clause", async () => {
    const { fake, calls } = capturingSql();
    const store = createPostgresKeyStore(fake);

    await store.listKeys({ prefix: "ads:google_ads", limit: 100, offset: 0 });

    expect(calls).toHaveLength(1);
    const { sqlText, args } = calls[0]!;

    // The underscore in the prefix must be backslash-escaped, with a trailing %.
    expect(args).toContain("ads:google\\_ads%");

    // The query must enable backslash as the LIKE escape char — NOT collapse to
    // `ESCAPE ''`, which would disable escaping and break the fix.
    expect(sqlText).toContain("ESCAPE '\\'");
    expect(sqlText).not.toContain("ESCAPE ''");
  });

  it("escapes percent signs in the prefix too", async () => {
    const { fake, calls } = capturingSql();
    const store = createPostgresKeyStore(fake);

    await store.listKeys({ prefix: "ads:100%", limit: 100, offset: 0 });

    expect(calls[0]!.args).toContain("ads:100\\%%");
  });

  it("binds a null pattern (no filter) when prefix is absent", async () => {
    const { fake, calls } = capturingSql();
    const store = createPostgresKeyStore(fake);

    await store.listKeys({ limit: 100, offset: 0 });

    expect(calls[0]!.args).toContain(null);
  });
});
