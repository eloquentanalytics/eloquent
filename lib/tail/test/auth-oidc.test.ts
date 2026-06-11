/**
 * auth-oidc.test.ts — SPEC §5.2 / §8.2a through the REAL app factory.
 *
 * Tail delegates the OIDC half of its auth to eloquentsurfaces/auth's
 * createOidcAuth (auth.md §4). These tests pin tail's wiring of that
 * factory: the bare-identity passthrough (specialistId:null), the native
 * owner-whitelist upsert in onSessionCreated, and the SessionBase /me
 * shape. Auth0 is faked through the oidcFetchImpl seam (RS256 id_token +
 * JWKS); postgres is faked at the tagged-template boundary.
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { createTailApp } from "../src/app.js";
import {
  buildTailAuthDeps,
  fetchApp,
  cookiePair,
  cookieValue,
  TEST_AUTH0_DOMAIN,
  TEST_AUTH0_CLIENT_ID,
  TEST_APP_BASE,
  TEST_AUTH0_SUB,
  OWNER_EMAIL,
  type TailAuthHarness,
} from "./_auth-setup.js";

const SESSION_COOKIE = "eq_tail_session";

/** Run /api/auth/login and return the state value it set. */
async function startLogin(app: Hono): Promise<string> {
  const res = await fetchApp(app, "/api/auth/login");
  const state = cookieValue(res, "oauth_state");
  if (!state) throw new Error("login did not set oauth_state");
  return state;
}

async function completeCallback(
  app: Hono,
  state: string,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  return fetchApp(
    app,
    `/api/auth/callback?code=test-code&state=${encodeURIComponent(state)}`,
    { headers: { Cookie: `oauth_state=${state}`, ...extraHeaders } },
  );
}

describe("Tail OIDC adoption (SPEC §5.2, §8.2a)", () => {
  let h: TailAuthHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildTailAuthDeps();
    app = createTailApp(h.deps).app;
  });

  it("GET /api/auth/login 302s to Auth0 /authorize with a state cookie", async () => {
    const res = await fetchApp(app, "/api/auth/login");
    expect(res.status).toBe(302);

    const location = res.headers.get("Location") ?? "";
    expect(location.startsWith(`https://${TEST_AUTH0_DOMAIN}/authorize?`)).toBe(
      true,
    );
    const url = new URL(location);
    expect(url.searchParams.get("client_id")).toBe(TEST_AUTH0_CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${TEST_APP_BASE}/api/auth/callback`,
    );
    expect(url.searchParams.get("response_type")).toBe("code");

    const state = cookieValue(res, "oauth_state");
    expect(state).toBeTruthy();
    expect(url.searchParams.get("state")).toBe(state);
  });

  it("callback with owner email seals eq_tail_session, upserts whitelist IP row, lands on /app/", async () => {
    const state = await startLogin(app);
    const res = await completeCallback(app, state, {
      "x-forwarded-for": "203.0.113.42",
    });

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/app/");

    const session = cookiePair(res, SESSION_COOKIE);
    expect(session).toBeTruthy();
    expect((cookieValue(res, SESSION_COOKIE) ?? "").length).toBeGreaterThan(10);

    // onSessionCreated is fire-and-forget; let its microtask drain.
    await new Promise((r) => setTimeout(r, 0));

    const upsert = h.sql.calls.find((c) =>
      c.text.includes("INSERT INTO tail.whitelist"),
    );
    expect(upsert).toBeTruthy();
    expect(upsert?.values).toContain("203.0.113.42");
    // Label `owner-auto:<ip>` is bound on the INSERT (and again on the
    // ON CONFLICT DO UPDATE branch).
    const labelHits = (upsert?.values ?? []).filter(
      (v) => v === "owner-auto:203.0.113.42",
    );
    expect(labelHits.length).toBeGreaterThanOrEqual(1);
  });

  it("callback prefers x-real-ip when x-forwarded-for is absent", async () => {
    const state = await startLogin(app);
    await completeCallback(app, state, { "x-real-ip": "192.0.2.55" });
    await new Promise((r) => setTimeout(r, 0));

    const upsert = h.sql.calls.find((c) =>
      c.text.includes("INSERT INTO tail.whitelist"),
    );
    expect(upsert?.values).toContain("192.0.2.55");
  });

  it("callback with non-owner email seals a session but writes no whitelist row", async () => {
    const fresh = await buildTailAuthDeps();
    fresh.auth0.setClaims({
      sub: "auth0|stranger",
      email: "stranger@example.com",
      name: "Stranger",
    });
    const freshApp = createTailApp(fresh.deps).app;

    const state = await startLogin(freshApp);
    const res = await completeCallback(freshApp, state, {
      "x-forwarded-for": "198.51.100.7",
    });
    expect(res.status).toBe(302);
    expect(cookiePair(res, SESSION_COOKIE)).toBeTruthy();

    await new Promise((r) => setTimeout(r, 0));
    expect(
      fresh.sql.calls.find((c) => c.text.includes("INSERT INTO tail.whitelist")),
    ).toBeUndefined();
  });

  it("owner login with no client IP seals the session but skips the whitelist upsert", async () => {
    const state = await startLogin(app);
    const res = await completeCallback(app, state); // no IP headers
    expect(res.status).toBe(302);
    expect(cookiePair(res, SESSION_COOKIE)).toBeTruthy();

    await new Promise((r) => setTimeout(r, 0));
    expect(
      h.sql.calls.find((c) => c.text.includes("INSERT INTO tail.whitelist")),
    ).toBeUndefined();
  });

  it("callback state mismatch → 403, no session, no DB write", async () => {
    const state = await startLogin(app);
    const res = await fetchApp(
      app,
      `/api/auth/callback?code=test-code&state=wrong-state`,
      { headers: { Cookie: `oauth_state=${state}` } },
    );
    expect(res.status).toBe(403);
    expect(cookiePair(res, SESSION_COOKIE)).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(
      h.sql.calls.find((c) => c.text.includes("INSERT INTO tail.whitelist")),
    ).toBeUndefined();
  });

  it("callback returns 401 and sets no session when ID-token verification fails", async () => {
    // Sign the id_token for the WRONG audience → jwtVerify rejects.
    const fresh = await buildTailAuthDeps();
    fresh.auth0.setClaims({ aud: "some-other-client" });
    const freshApp = createTailApp(fresh.deps).app;

    const state = await startLogin(freshApp);
    const res = await completeCallback(freshApp, state, {
      "x-forwarded-for": "203.0.113.42",
    });
    expect(res.status).toBe(401);
    expect(cookiePair(res, SESSION_COOKIE)).toBeNull();
  });

  it("/api/auth/me returns the SessionBase shape (specialistId:null) when cookie present", async () => {
    const state = await startLogin(app);
    const cb = await completeCallback(app, state);
    const session = cookiePair(cb, SESSION_COOKIE);
    expect(session).toBeTruthy();

    const me = await fetchApp(app, "/api/auth/me", {
      headers: { Cookie: session! },
    });
    expect(me.status).toBe(200);
    const body = (await me.json()) as {
      specialistId: string | null;
      auth0UserId: string;
      email: string;
      name?: string;
    };
    // Deliberate change (SPEC §8.2a): specialistId is always present and null.
    expect(body).toHaveProperty("specialistId");
    expect(body.specialistId).toBeNull();
    expect(body.auth0UserId).toBe(TEST_AUTH0_SUB);
    expect(body.email).toBe(OWNER_EMAIL);
    expect(body.name).toBe("Phil");
  });

  it("/api/auth/me without a session → 401", async () => {
    const res = await fetchApp(app, "/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("a verified token with no email claim still seals a session (email empty) — deliberate change vs the old 401", async () => {
    // SPEC §5.2: the passthrough records `claims.email ?? ""`. The prior
    // hand-rolled route 401'd on a missing email; the module seals.
    const fresh = await buildTailAuthDeps();
    fresh.auth0.setClaims({ email: undefined });
    const freshApp = createTailApp(fresh.deps).app;

    const state = await startLogin(freshApp);
    const cb = await completeCallback(freshApp, state);
    expect(cb.status).toBe(302);
    const session = cookiePair(cb, SESSION_COOKIE);
    expect(session).toBeTruthy();

    const me = await fetchApp(freshApp, "/api/auth/me", {
      headers: { Cookie: session! },
    });
    expect(me.status).toBe(200);
    const body = (await me.json()) as { specialistId: string | null; email: string };
    expect(body.specialistId).toBeNull();
    expect(body.email).toBe("");
  });

  it("GET /api/auth/logout clears eq_tail_session and 302s to Auth0 /v2/logout", async () => {
    const res = await fetchApp(app, "/api/auth/logout");
    expect(res.status).toBe(302);
    const location = res.headers.get("Location") ?? "";
    expect(location.startsWith(`https://${TEST_AUTH0_DOMAIN}/v2/logout?`)).toBe(
      true,
    );
    expect(location).toContain(`client_id=${TEST_AUTH0_CLIENT_ID}`);
    const cleared = cookiePair(res, SESSION_COOKIE);
    expect(cleared).toBe(`${SESSION_COOKIE}=`);
  });
});
