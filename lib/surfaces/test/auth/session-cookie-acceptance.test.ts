/**
 * Session-cookie ACCEPTANCE paths — auth.md S3.3, S5, S10.
 *
 * Every seal/unseal call goes through the REAL iron-webcrypto round-trip;
 * nothing is mocked.
 *
 * S3.3  createAuthMiddleware resolves a principal from a valid ep_session cookie
 *        when no Bearer token is present.
 * S5    createWebGate lets a browser request carrying a valid sealed session
 *        cookie through to the gated content.
 * S10   sealSession → unsealSession is a faithful round-trip, and a seal whose
 *        iron TTL has expired makes unsealSession return null.
 */

import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import * as iron from "iron-webcrypto";
import {
  createAuthMiddleware,
  createKeyValidator,
  createWebGate,
  getAuth,
  sealSession,
  unsealSession,
  type AuthResult,
  type SessionBase,
} from "../../src/auth/index.js";
import { createFakeSql } from "./_fake-sql.js";

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const SESSION_SECRET = "a-test-seal-secret-that-is-32-chars-long!!";
const COOKIE_NAME = "ep_session";

const SAMPLE_SESSION: SessionBase = {
  specialistId: "spec-42",
  auth0UserId: "auth0|abc123",
  email: "alice@example.com",
  name: "Alice",
};

// ---------------------------------------------------------------------------
// S10 — sealSession / unsealSession round-trip + TTL expiry
// ---------------------------------------------------------------------------
describe("S10 — seal/unseal round-trip + TTL expiry", () => {
  it("round-trips a SessionBase through sealSession → unsealSession", async () => {
    const sealed = await sealSession(SAMPLE_SESSION, SESSION_SECRET);
    expect(typeof sealed).toBe("string");
    expect(sealed.length).toBeGreaterThan(0);

    const unsealed = await unsealSession<SessionBase>(sealed, SESSION_SECRET);
    expect(unsealed).not.toBeNull();
    expect(unsealed!.specialistId).toBe(SAMPLE_SESSION.specialistId);
    expect(unsealed!.auth0UserId).toBe(SAMPLE_SESSION.auth0UserId);
    expect(unsealed!.email).toBe(SAMPLE_SESSION.email);
    expect(unsealed!.name).toBe(SAMPLE_SESSION.name);
  });

  it("round-trips a null-specialistId session (tail pattern)", async () => {
    const payload: SessionBase = { specialistId: null, auth0UserId: "auth0|x", email: "tail@example.com" };
    const sealed = await sealSession(payload, SESSION_SECRET);
    const unsealed = await unsealSession<SessionBase>(sealed, SESSION_SECRET);
    expect(unsealed).not.toBeNull();
    expect(unsealed!.specialistId).toBeNull();
    expect(unsealed!.email).toBe("tail@example.com");
  });

  it("returns null when unsealing with a different secret", async () => {
    const sealed = await sealSession(SAMPLE_SESSION, SESSION_SECRET);
    const unsealed = await unsealSession(sealed, "completely-different-secret-xxxxxxx");
    expect(unsealed).toBeNull();
  });

  it("returns null for a corrupted/random cookie string", async () => {
    const unsealed = await unsealSession("not-a-valid-iron-token", SESSION_SECRET);
    expect(unsealed).toBeNull();
  });

  it("returns null for a seal whose TTL has expired (deterministic, no sleep)", async () => {
    // Strategy: seal with localtimeOffsetMsec set far enough in the past so
    // the embedded expiration (fake_now + tiny_ttl) falls before real_now.
    //
    // iron expiry check (unseal side): expiration <= now - timestampSkewSec*1000
    //   timestampSkewSec default = 60
    // We need: (fake_now + TINY_TTL) <= real_now - 60_000
    //   localtimeOffsetMsec = fake_now - real_now = -120_000 gives us comfort.
    const TINY_TTL_MS = 1; // expire in 1 ms from the fake past timestamp
    const expiredSealOpts = {
      ...iron.defaults,
      ttl: TINY_TTL_MS,
      localtimeOffsetMsec: -120_000, // pretend seal happened 2 minutes ago
    };
    const sealed = await iron.seal(SAMPLE_SESSION, SESSION_SECRET, expiredSealOpts);

    // unsealSession uses the real clock — the seal's expiration is in the past
    const unsealed = await unsealSession(sealed, SESSION_SECRET);
    expect(unsealed).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// S3.3 — createAuthMiddleware: sealed-session fallback when no Bearer
// ---------------------------------------------------------------------------

function buildMiddlewareApp(opts: {
  sessionSecret?: string;
  cookieName?: string;
  validRow?: Record<string, unknown> | null;
}) {
  const sql = createFakeSql();
  // validRow: null = no default rows at all (DB will return [])
  // validRow: undefined = use the default empty array
  if (opts.validRow !== null) {
    sql.setDefault(opts.validRow !== undefined ? [opts.validRow] : []);
  }
  const validator = createKeyValidator({ db: sql });
  const middleware = createAuthMiddleware(validator, {
    required: true,
    sessionSecret: opts.sessionSecret ?? SESSION_SECRET,
    cookieName: opts.cookieName ?? COOKIE_NAME,
  });

  const app = new Hono();
  app.use("*", middleware);
  app.get("/protected", (c) => {
    const auth = getAuth(c);
    return c.json(auth);
  });

  return { app };
}

describe("S3.3 — createAuthMiddleware: sealed-session-cookie fallback", () => {
  it("resolves principal from a valid sealed cookie when no Bearer header is present", async () => {
    const sealed = await sealSession(SAMPLE_SESSION, SESSION_SECRET);
    const { app } = buildMiddlewareApp({});

    const res = await app.request("/protected", {
      headers: { Cookie: `${COOKIE_NAME}=${sealed}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json() as AuthResult;
    expect(body.method).toBe("session");
    expect(body.specialistId).toBe(SAMPLE_SESSION.specialistId);
    expect(body.email).toBe(SAMPLE_SESSION.email);
    expect(body.isMaster).toBe(false);
    expect(body.isOwner).toBe(false);
  });

  it("getAuth(c) returns the full AuthResult shape on cookie auth", async () => {
    const sealed = await sealSession(SAMPLE_SESSION, SESSION_SECRET);
    const { app } = buildMiddlewareApp({});

    const res = await app.request("/protected", {
      headers: { Cookie: `${COOKIE_NAME}=${sealed}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json() as AuthResult;
    expect(Object.keys(body)).toEqual(
      expect.arrayContaining(["specialistId", "email", "isMaster", "isOwner", "method"]),
    );
  });

  it("returns 401 'Authentication required' when no cookie and no Bearer", async () => {
    const { app } = buildMiddlewareApp({ validRow: null });

    const res = await app.request("/protected");
    expect(res.status).toBe(401);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("Authentication required");
  });

  it("returns 401 when cookie value is a corrupted/non-iron string", async () => {
    const { app } = buildMiddlewareApp({ validRow: null });

    const res = await app.request("/protected", {
      headers: { Cookie: `${COOKIE_NAME}=garbage-not-iron-format` },
    });
    expect(res.status).toBe(401);
    const body = await res.json() as { error: string };
    expect(body.error).toBe("Authentication required");
  });

  it("returns 401 when cookie was sealed with the wrong secret", async () => {
    const sealed = await sealSession(SAMPLE_SESSION, "totally-different-secret-xxxxxxxx");
    const { app } = buildMiddlewareApp({ validRow: null });

    const res = await app.request("/protected", {
      headers: { Cookie: `${COOKIE_NAME}=${sealed}` },
    });
    expect(res.status).toBe(401);
  });

  it("resolves a null specialistId (tail-style) session via cookie", async () => {
    const tailSession: SessionBase = {
      specialistId: null,
      auth0UserId: "auth0|tail",
      email: "tail@example.com",
    };
    const sealed = await sealSession(tailSession, SESSION_SECRET);
    const { app } = buildMiddlewareApp({});

    const res = await app.request("/protected", {
      headers: { Cookie: `${COOKIE_NAME}=${sealed}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json() as AuthResult;
    expect(body.method).toBe("session");
    expect(body.specialistId).toBeNull();
    expect(body.email).toBe("tail@example.com");
  });
});

// ---------------------------------------------------------------------------
// S5 — createWebGate: sealed-session-cookie path (browser primary flow)
// ---------------------------------------------------------------------------

function buildGateApp(opts: {
  gatedPaths?: string[];
  loginPath?: string;
  validRow?: Record<string, unknown> | null;
}) {
  const sql = createFakeSql();
  if (opts.validRow !== null) {
    sql.setDefault(opts.validRow !== undefined ? [opts.validRow] : []);
  }
  const validator = createKeyValidator({ db: sql });
  const gate = createWebGate({
    validator,
    sessionSecret: SESSION_SECRET,
    cookieName: COOKIE_NAME,
    gatedPaths: opts.gatedPaths ?? ["/", "/app", "/app/"],
    loginPath: opts.loginPath ?? "/api/auth/login",
  });

  const app = new Hono();
  app.use("*", gate);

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
  app.get("/api/data", (c) => c.json({ data: "public" }));

  return { app };
}

describe("S5 — createWebGate: sealed-session-cookie acceptance (browser flow)", () => {
  it("passes a valid sealed session cookie through to gated '/' and sets eqAuth", async () => {
    const sealed = await sealSession(SAMPLE_SESSION, SESSION_SECRET);
    const { app } = buildGateApp({ validRow: null });

    const res = await app.request("/", {
      headers: { Cookie: `${COOKIE_NAME}=${sealed}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; auth: AuthResult };
    expect(body.ok).toBe(true);
    expect(body.auth.method).toBe("session");
    expect(body.auth.specialistId).toBe(SAMPLE_SESSION.specialistId);
    expect(body.auth.email).toBe(SAMPLE_SESSION.email);
    expect(body.auth.isMaster).toBe(false);
    expect(body.auth.isOwner).toBe(false);
  });

  it("passes a valid sealed session cookie through on gated '/app/'", async () => {
    const sealed = await sealSession(SAMPLE_SESSION, SESSION_SECRET);
    const { app } = buildGateApp({ validRow: null });

    const res = await app.request("/app/", {
      headers: { Cookie: `${COOKIE_NAME}=${sealed}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; auth: AuthResult };
    expect(body.ok).toBe(true);
    expect(body.auth.method).toBe("session");
  });

  it("passes a valid sealed session cookie through on gated '/app'", async () => {
    const sealed = await sealSession(SAMPLE_SESSION, SESSION_SECRET);
    const { app } = buildGateApp({ validRow: null });

    const res = await app.request("/app", {
      headers: { Cookie: `${COOKIE_NAME}=${sealed}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; auth: AuthResult };
    expect(body.ok).toBe(true);
    expect(body.auth.method).toBe("session");
  });

  it("redirects to login when the cookie is absent on a gated path", async () => {
    const { app } = buildGateApp({ validRow: null });

    const res = await app.request("/");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc).toContain("/api/auth/login");
    expect(loc).toContain("returnTo=");
    expect(loc).toContain(encodeURIComponent("/"));
  });

  it("redirects to login when the cookie seal is corrupted", async () => {
    const { app } = buildGateApp({ validRow: null });

    const res = await app.request("/", {
      headers: { Cookie: `${COOKIE_NAME}=not-a-valid-seal` },
    });
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc).toContain("/api/auth/login");
  });

  it("redirects to login when cookie was sealed with a different secret", async () => {
    const sealed = await sealSession(SAMPLE_SESSION, "wrong-secret-xxxxxxxxxxxxxxxxxxxxxxxx");
    const { app } = buildGateApp({ validRow: null });

    const res = await app.request("/", {
      headers: { Cookie: `${COOKIE_NAME}=${sealed}` },
    });
    expect(res.status).toBe(302);
  });

  it("non-gated paths pass through without any cookie", async () => {
    const { app } = buildGateApp({ validRow: null });

    const res = await app.request("/api/data");
    expect(res.status).toBe(200);
    const body = await res.json() as { data: string };
    expect(body.data).toBe("public");
  });

  it("eqAuth shape from session cookie matches the AuthResult interface", async () => {
    const sealed = await sealSession(SAMPLE_SESSION, SESSION_SECRET);
    const { app } = buildGateApp({ validRow: null });

    const res = await app.request("/", {
      headers: { Cookie: `${COOKIE_NAME}=${sealed}` },
    });

    const body = await res.json() as { auth: AuthResult };
    expect(Object.keys(body.auth)).toEqual(
      expect.arrayContaining(["specialistId", "email", "isMaster", "isOwner", "method"]),
    );
  });
});
