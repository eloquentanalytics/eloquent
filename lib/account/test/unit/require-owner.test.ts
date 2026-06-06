/**
 * Unit tests for `createRequireOwner` (SPEC §5.3).
 *
 * The middleware passes iff any of:
 *   1. The route `:id` equals the caller's resolved specialistId
 *      (self-row); no DB lookup is needed.
 *   2. The route `:id` resolves to a specialist whose `owner_id`
 *      equals the caller's specialistId (owner-of-agent path).
 *
 * Every other case — wrong owner, missing target row, missing caller
 * context, missing `:id` route param — collapses to a single
 * `403 {"error":"Access denied"}`.
 *
 * The tests build a tiny Hono app per case and stub the bearer
 * middleware with a synthetic `c.set("specialistId", …)` so we can
 * exercise the middleware in isolation. The DB is a `vi.fn()` cast
 * to `postgres.Sql`; it is called as a tagged-template by the
 * middleware and we only need it to resolve to an array of rows.
 */

import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import type postgres from "postgres";
import { createRequireOwner } from "../../src/middleware/auth.js";

/**
 * Mount `createRequireOwner(db)` behind a synthetic "auth" middleware
 * that pretends the bearer step already attached `callerId` to the
 * context. `callerId === null` simulates the misconfiguration where
 * the gate (or bearer middleware) never ran but the route was reached
 * anyway — the middleware must still 403.
 */
function mountApp(db: postgres.Sql, callerId: string | null): Hono {
  const app = new Hono();
  app.use(
    "/api/specialists/:id",
    (c, next) => {
      c.set("specialistId", callerId);
      return next();
    },
    createRequireOwner(db),
  );
  app.get("/api/specialists/:id", (c) => c.json({ ok: true }));
  return app;
}

/** Wrap a request against `app` with no headers / body. */
async function get(app: Hono, path: string): Promise<Response> {
  return app.fetch(new Request(`http://localhost${path}`));
}

describe("createRequireOwner (SPEC §5.3)", () => {
  it("passes when the route :id equals the caller's specialistId (self-row, no DB hit)", async () => {
    // Self-row short-circuit: the middleware must NOT touch the DB
    // when target === caller — that's the whole point of the early
    // return at line 71 of auth.ts.
    const db = vi.fn() as unknown as postgres.Sql;
    const app = mountApp(db, "o1");
    const res = await get(app, "/api/specialists/o1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(db).not.toHaveBeenCalled();
  });

  it("passes when the caller owns the target agent (owner_id === caller)", async () => {
    // Caller o1 acting on agent a1; DB says a1.owner_id === o1.
    const db = vi
      .fn()
      .mockResolvedValueOnce([{ owner_id: "o1" }]) as unknown as postgres.Sql;
    const app = mountApp(db, "o1");
    const res = await get(app, "/api/specialists/a1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(db).toHaveBeenCalledTimes(1);
  });

  it("rejects with 403 when the target belongs to a different account (owner_id !== caller)", async () => {
    // Cross-account: caller o1 trying to touch a2 whose owner is o2.
    const db = vi
      .fn()
      .mockResolvedValueOnce([{ owner_id: "o2" }]) as unknown as postgres.Sql;
    const app = mountApp(db, "o1");
    const res = await get(app, "/api/specialists/a2");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Access denied" });
    expect(db).toHaveBeenCalledTimes(1);
  });

  it("rejects with 403 when the target row does not exist", async () => {
    // No row found — neither the self-match nor the owner-match branch
    // can fire, so we collapse to Access denied. Distinguishing "no
    // such specialist" from "exists but you don't own it" would leak
    // existence and is intentionally avoided.
    const db = vi
      .fn()
      .mockResolvedValueOnce([]) as unknown as postgres.Sql;
    const app = mountApp(db, "o1");
    const res = await get(app, "/api/specialists/ghost");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Access denied" });
    expect(db).toHaveBeenCalledTimes(1);
  });

  it("rejects with 403 when no callerId is in context (bearer middleware skipped)", async () => {
    // Defense-in-depth: if requireOwner is mounted without bearer
    // auth in front of it (a misconfiguration), it MUST refuse rather
    // than fall through. Also: no DB lookup — we should bail before
    // the SQL call.
    const db = vi.fn() as unknown as postgres.Sql;
    const app = mountApp(db, null);
    const res = await get(app, "/api/specialists/anything");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Access denied" });
    expect(db).not.toHaveBeenCalled();
  });

  it("rejects with 403 when the route has no :id param (mis-mounted route)", async () => {
    // Construct an app with `requireOwner` behind a route that has no
    // `:id` param at all. `c.req.param("id")` returns undefined, and
    // the middleware must 403 rather than running `WHERE id = NULL`.
    const db = vi.fn() as unknown as postgres.Sql;
    const app = new Hono();
    app.use(
      "/api/specialists",
      (c, next) => {
        c.set("specialistId", "o1");
        return next();
      },
      createRequireOwner(db),
    );
    app.get("/api/specialists", (c) => c.json({ ok: true }));

    const res = await app.fetch(
      new Request("http://localhost/api/specialists"),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Access denied" });
    expect(db).not.toHaveBeenCalled();
  });
});
