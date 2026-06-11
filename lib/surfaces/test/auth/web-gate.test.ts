/**
 * Tests for §5 createWebGate contract.
 *
 * RED until lib/surfaces/src/auth/index.js lands.
 */

import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  createKeyValidator,
  createWebGate,
  getAuth,
  type AuthResult,
} from "../../src/auth/index.js";
import { createFakeSql } from "./_fake-sql.js";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const VALID_TOKEN = "eqk-" + "a".repeat(43);
const MASTER_KEY = "eqk-" + "m".repeat(43);
const SESSION_SECRET = "a-test-seal-secret-that-is-32-chars-long!!";
const COOKIE_NAME = "eq_test_session";

function makeValidRow(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: "key-1",
    specialist_id: "spec-1",
    revoked_at: null,
    expires_at: null,
    email: "user@example.com",
    specialist_disabled_at: null,
    owner_disabled_at: null,
    ...overrides,
  };
}

function makeServiceKeyRow(): Record<string, unknown> {
  return {
    id: "svc-1",
    specialist_id: null,
    revoked_at: null,
    expires_at: null,
    email: null,
    specialist_disabled_at: null,
    owner_disabled_at: null,
  };
}

function buildApp(opts: {
  gatedPaths?: string[];
  loginPath?: string;
  validRow?: Record<string, unknown> | null;
  masterKey?: string;
  hasSession?: boolean; // if true, mount a route that responds with session-sealed cookie
}) {
  const sql = createFakeSql();
  if (opts.validRow !== null) {
    sql.setDefault(opts.validRow !== undefined ? [opts.validRow] : [makeValidRow()]);
  }
  const validator = createKeyValidator({
    db: sql,
    masterKey: opts.masterKey,
  });
  const gate = createWebGate({
    validator,
    sessionSecret: SESSION_SECRET,
    cookieName: COOKIE_NAME,
    gatedPaths: opts.gatedPaths ?? ["/", "/app", "/app/"],
    loginPath: opts.loginPath ?? "/api/auth/login",
  });

  const app = new Hono();
  app.use("*", gate);

  // Gated route
  app.get("/", (c) => {
    const auth = getAuth(c);
    return c.json({ ok: true, auth });
  });
  app.get("/app/", (c) => {
    const auth = getAuth(c);
    return c.json({ ok: true, auth });
  });
  app.get("/app", (c) => {
    const auth = getAuth(c);
    return c.json({ ok: true, auth });
  });
  // Non-gated route
  app.get("/api/data", (c) => c.json({ data: "public" }));
  app.get("/static/foo.js", (c) => c.text("console.log()"));

  return { app, sql, validator };
}

// ---------------------------------------------------------------------------
// §5 — path gating table
// ---------------------------------------------------------------------------
describe("createWebGate — path gating", () => {
  it("passes through non-gated paths without auth", async () => {
    const { app } = buildApp({ gatedPaths: ["/", "/app", "/app/"] });
    const res = await app.request("/api/data");
    expect(res.status).toBe(200);
    const body = await res.json() as { data: string };
    expect(body.data).toBe("public");
  });

  it("blocks gated path '/' without auth and redirects to login", async () => {
    const { app } = buildApp({ validRow: null });
    const res = await app.request("/");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc).toContain("/api/auth/login");
  });

  it("blocks /app/ without auth and redirects to login", async () => {
    const { app } = buildApp({ validRow: null });
    const res = await app.request("/app/");
    expect(res.status).toBe(302);
  });

  it("redirect includes returnTo with the requested path", async () => {
    const { app } = buildApp({ validRow: null });
    const res = await app.request("/app/");
    const loc = res.headers.get("Location") ?? "";
    expect(loc).toContain("returnTo=");
    // returnTo should encode the path
    expect(loc).toContain(encodeURIComponent("/app/"));
  });
});

// ---------------------------------------------------------------------------
// §5 — Bearer token path
// ---------------------------------------------------------------------------
describe("createWebGate — Bearer token acceptance", () => {
  it("accepts a valid Bearer token on a gated path", async () => {
    const { app } = buildApp({});
    const res = await app.request("/", {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; auth: AuthResult };
    expect(body.ok).toBe(true);
    expect(body.auth.method).toBe("bearer");
  });

  it("rejects an invalid Bearer token and redirects to login", async () => {
    const { app } = buildApp({ validRow: null });
    const res = await app.request("/", {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    expect(res.status).toBe(302);
  });

  it("accepts the master key when validator is configured with one", async () => {
    const { app } = buildApp({ masterKey: MASTER_KEY });
    const res = await app.request("/", {
      headers: { Authorization: `Bearer ${MASTER_KEY}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { auth: AuthResult };
    expect(body.auth.isMaster).toBe(true);
  });

  it("accepts a service key (specialist_id null) via Bearer", async () => {
    const { app } = buildApp({ validRow: makeServiceKeyRow() });
    const res = await app.request("/", {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { auth: AuthResult };
    expect(body.auth.specialistId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// §5 — Bearer beats cookie
// ---------------------------------------------------------------------------
describe("createWebGate — Bearer beats session cookie", () => {
  it("when both Bearer and cookie are present, Bearer is used", async () => {
    const { app } = buildApp({});
    const res = await app.request("/", {
      headers: {
        Authorization: `Bearer ${VALID_TOKEN}`,
        Cookie: `${COOKIE_NAME}=fakesealeddata`,
      },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { auth: AuthResult };
    expect(body.auth.method).toBe("bearer");
  });
});

// ---------------------------------------------------------------------------
// §5 — custom loginPath
// ---------------------------------------------------------------------------
describe("createWebGate — custom loginPath", () => {
  it("uses custom loginPath for redirect", async () => {
    const { app } = buildApp({
      validRow: null,
      loginPath: "/auth/start",
    });
    const res = await app.request("/");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc).toContain("/auth/start");
  });
});

// ---------------------------------------------------------------------------
// §5 — eqAuth context on success
// ---------------------------------------------------------------------------
describe("createWebGate — eqAuth context", () => {
  it("sets eqAuth with same shape as auth middleware on successful bearer", async () => {
    const { app } = buildApp({});
    const res = await app.request("/", {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    const body = await res.json() as { auth: AuthResult };
    expect(Object.keys(body.auth)).toEqual(
      expect.arrayContaining(["specialistId", "email", "isMaster", "isOwner", "method"]),
    );
  });
});
