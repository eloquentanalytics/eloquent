/**
 * Tests for §3.3 createAuthMiddleware contract.
 *
 * RED until lib/surfaces/src/auth/index.js lands.
 */

import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  createAuthMiddleware,
  createKeyValidator,
  getAuth,
  type AuthResult,
} from "../../src/auth/index.js";
import { createFakeSql } from "./_fake-sql.js";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const VALID_TOKEN = "eqk-" + "a".repeat(43);
const MASTER_KEY = "eqk-" + "m".repeat(43);

function makeValidRow(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: "key-1",
    specialist_id: "spec-1",
    revoked_at: null,
    expires_at: null,
    email: "owner@example.com",
    specialist_disabled_at: null,
    owner_disabled_at: null,
    ...overrides,
  };
}

function buildApp(opts: {
  required?: boolean;
  errorBody?: (c: Parameters<Parameters<typeof createAuthMiddleware>[1]["errorBody"] & Function>[0]) => Response;
  sessionSecret?: string;
  cookieName?: string;
  validRow?: Record<string, unknown> | null;
  masterKey?: string;
}) {
  const sql = createFakeSql();
  if (opts.validRow !== null) {
    sql.setDefault(opts.validRow !== undefined ? [opts.validRow] : [makeValidRow()]);
  }
  const validator = createKeyValidator({
    db: sql,
    masterKey: opts.masterKey,
  });
  const middleware = createAuthMiddleware(validator, {
    required: opts.required ?? true,
    sessionSecret: opts.sessionSecret,
    cookieName: opts.cookieName ?? "eq_test_session",
    ...(opts.errorBody ? { errorBody: opts.errorBody } : {}),
  });

  const app = new Hono();
  app.use("*", middleware);
  app.get("/protected", (c) => {
    const auth = getAuth(c);
    return c.json(auth);
  });

  return { app, sql };
}

// ---------------------------------------------------------------------------
// required mode (default)
// ---------------------------------------------------------------------------
describe("createAuthMiddleware — required mode", () => {
  it("returns 401 with no auth header", async () => {
    const { app } = buildApp({});
    const res = await app.request("/protected");
    expect(res.status).toBe(401);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("Authentication required");
  });

  it("returns 401 with a bad/non-prefix token", async () => {
    const { app } = buildApp({ validRow: null });
    const res = await app.request("/protected", {
      headers: { Authorization: "Bearer sk-badtoken" },
    });
    expect(res.status).toBe(401);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("Invalid or revoked API key");
  });

  it("returns 401 when token has prefix but DB has no row", async () => {
    const { app } = buildApp({ validRow: null });
    const res = await app.request("/protected", {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    expect(res.status).toBe(401);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("Invalid or revoked API key");
  });

  it("sets eqAuth context and returns 200 for a valid token", async () => {
    const { app } = buildApp({});
    const res = await app.request("/protected", {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as AuthResult;
    expect(body.method).toBe("bearer");
    expect(body.specialistId).toBe("spec-1");
  });
});

// ---------------------------------------------------------------------------
// resolve-only mode (required: false)
// ---------------------------------------------------------------------------
describe("createAuthMiddleware — resolve-only mode (required: false)", () => {
  it("passes through to next handler with no auth header (no 401)", async () => {
    const { app } = buildApp({ required: false });
    const res = await app.request("/protected");
    expect(res.status).toBe(200);
    const body = await res.json() as AuthResult | null;
    expect(body).toBeNull();
  });

  it("resolves auth if a valid token is present", async () => {
    const { app } = buildApp({ required: false });
    const res = await app.request("/protected", {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as AuthResult;
    expect(body?.method).toBe("bearer");
  });
});

// ---------------------------------------------------------------------------
// custom errorBody
// ---------------------------------------------------------------------------
describe("createAuthMiddleware — custom errorBody", () => {
  it("uses the custom errorBody function for auth failures", async () => {
    const { app } = buildApp({
      validRow: null,
      errorBody: () =>
        new Response(
          JSON.stringify({ error: { message: "Unauthorized", type: "authentication_error" } }),
          { status: 401, headers: { "Content-Type": "application/json" } },
        ),
    });
    const res = await app.request("/protected", {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    expect(res.status).toBe(401);
    const body = await res.json() as { error: { type: string } };
    expect(body.error.type).toBe("authentication_error");
  });
});

// ---------------------------------------------------------------------------
// Bearer beats session
// ---------------------------------------------------------------------------
describe("createAuthMiddleware — Bearer beats session cookie", () => {
  it("uses Bearer token rather than session cookie when both present", async () => {
    // We can verify by checking the method field in the result:
    // Bearer → method "bearer"; session → method "session"
    const { app } = buildApp({});
    // Provide both Bearer token and a cookie — Bearer should win
    const res = await app.request("/protected", {
      headers: {
        Authorization: `Bearer ${VALID_TOKEN}`,
        Cookie: "eq_test_session=somesealeddata",
      },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as AuthResult;
    expect(body.method).toBe("bearer");
  });
});

// ---------------------------------------------------------------------------
// getAuth accessor
// ---------------------------------------------------------------------------
describe("getAuth — context accessor", () => {
  it("returns null before middleware sets auth (resolve-only, no token)", async () => {
    const { app } = buildApp({ required: false });
    const res = await app.request("/protected");
    const body = await res.json() as null;
    expect(body).toBeNull();
  });

  it("returns the AuthResult after successful validation", async () => {
    const { app } = buildApp({});
    const res = await app.request("/protected", {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    const body = await res.json() as AuthResult;
    expect(body).not.toBeNull();
    expect(Object.keys(body)).toEqual(
      expect.arrayContaining(["specialistId", "email", "isMaster", "isOwner", "method"]),
    );
  });
});
