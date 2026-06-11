/**
 * auth-oidc.test.ts — SPEC §4.4 through the REAL app factory.
 *
 * The OIDC dance with the module defaults models inherits, plus the
 * models-specific identity rule:
 *   - /api/auth/login 302s to Auth0 /authorize with a state cookie
 *   - callback (known owner) seals eq_models_session and lands on /app/
 *   - callback (unknown user) 302s to ACCOUNT_BASE_URL/api/auth/login
 *     WITHOUT setting a session — the SELECT-or-redirect rule
 *   - the identity query excludes agent-level and disabled rows
 *   - state mismatch → 403
 *   - /api/auth/me round-trips the sealed session
 */

import { describe, it, expect, beforeEach } from "vitest";
import type { Hono } from "hono";
import { createModelsApp, type AppDeps } from "../src/app.js";
import {
  buildAuthDeps,
  fetchApp,
  cookiePair,
  cookieValue,
  TEST_AUTH0_DOMAIN,
  TEST_AUTH0_CLIENT_ID,
  TEST_ACCOUNT_BASE,
  TEST_APP_BASE,
  TEST_AUTH0_SUB,
  TEST_OWNER_ID,
  OWNER_EMAIL,
  type AuthTestHarness,
} from "./_auth-setup.js";

const SESSION_COOKIE = "eq_models_session";

/** Run /api/auth/login and return the state value + cookie pair. */
async function startLogin(app: Hono): Promise<{ state: string; res: Response }> {
  const res = await fetchApp(app, "/api/auth/login");
  const state = cookieValue(res, "oauth_state");
  if (!state) throw new Error("login did not set oauth_state");
  return { state, res };
}

async function completeCallback(
  app: Hono,
  state: string,
  code = "test-code",
): Promise<Response> {
  return fetchApp(
    app,
    `/api/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    { headers: { Cookie: `oauth_state=${state}` } },
  );
}

describe("OIDC login + sealed sessions (SPEC §4.4)", () => {
  let h: AuthTestHarness;
  let app: Hono;

  beforeEach(async () => {
    h = await buildAuthDeps();
    // Known owner row for the SELECT-or-redirect rule.
    h.sql.onQuery("auth0_user_id", (values) =>
      values.includes(TEST_AUTH0_SUB)
        ? [{ id: TEST_OWNER_ID, email: OWNER_EMAIL }]
        : [],
    );
    app = createModelsApp(h.deps as unknown as AppDeps);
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

  it("callback for a known owner seals eq_models_session and redirects to /app/", async () => {
    const { state } = await startLogin(app);
    const res = await completeCallback(app, state);

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/app/");
    const session = cookiePair(res, SESSION_COOKIE);
    expect(session).toBeTruthy();
  });

  it("/api/auth/me round-trips the sealed session", async () => {
    const { state } = await startLogin(app);
    const cb = await completeCallback(app, state);
    const session = cookiePair(cb, SESSION_COOKIE);

    const me = await fetchApp(app, "/api/auth/me", {
      headers: { Cookie: session! },
    });
    expect(me.status).toBe(200);
    const body = await me.json();
    expect(body.specialistId).toBe(TEST_OWNER_ID);
    expect(body.email).toBe(OWNER_EMAIL);
    expect(body.auth0UserId).toBe(TEST_AUTH0_SUB);
  });

  it("/api/auth/me without a session → 401", async () => {
    const res = await fetchApp(app, "/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("callback for an unknown user redirects to the account login without a session", async () => {
    const fresh = await buildAuthDeps();
    fresh.sql.onQuery("auth0_user_id", []); // no specialist row
    const freshApp = createModelsApp(fresh.deps as unknown as AppDeps);

    const { state } = await startLogin(freshApp);
    const res = await completeCallback(freshApp, state);

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      `${TEST_ACCOUNT_BASE}/api/auth/login`,
    );
    expect(cookiePair(res, SESSION_COOKIE)).toBeNull();
  });

  it("the identity query is owner-rows-only and excludes disabled specialists", async () => {
    const { state } = await startLogin(app);
    await completeCallback(app, state);

    const identityCalls = h.sql.calls.filter((c) =>
      c.text.includes("auth0_user_id"),
    );
    expect(identityCalls.length).toBeGreaterThan(0);
    const text = identityCalls[0].text;
    expect(text).toContain("owner_id IS NULL");
    expect(text).toContain("disabled_at IS NULL");
    expect(identityCalls[0].values).toContain(TEST_AUTH0_SUB);
  });

  it("state mismatch → 403, no session", async () => {
    const { state } = await startLogin(app);
    const res = await fetchApp(
      app,
      `/api/auth/callback?code=test-code&state=wrong-state`,
      { headers: { Cookie: `oauth_state=${state}` } },
    );
    expect(res.status).toBe(403);
    expect(cookiePair(res, SESSION_COOKIE)).toBeNull();
  });

  it("GET /api/auth/logout clears the session cookie and hits Auth0 /v2/logout", async () => {
    const res = await fetchApp(app, "/api/auth/logout");
    expect(res.status).toBe(302);
    const location = res.headers.get("Location") ?? "";
    expect(location.startsWith(`https://${TEST_AUTH0_DOMAIN}/v2/logout?`)).toBe(
      true,
    );
    const cleared = cookiePair(res, SESSION_COOKIE);
    expect(cleared).toBe(`${SESSION_COOKIE}=`);
  });
});
