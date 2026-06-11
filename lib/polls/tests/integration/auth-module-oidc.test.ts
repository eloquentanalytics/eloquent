/**
 * auth-module-oidc.test.ts — SPEC §1.4 + §1.6 through the REAL wiring.
 *
 * OIDC login/callback and the polls identity rule (HTTP createSpecialist
 * upsert + gated welcome credit on is_new). Drives createPollsAuth's
 * oidc.routes via a fake Auth0 (RS256 id_token + JWKS) on the fetch seam.
 *
 *   - login 302s to Auth0 with a state cookie
 *   - callback with a bad state 403s
 *   - callback upserts via accountClient.createSpecialist and seals ep_session
 *   - is_new grants the gated welcome credit (specialist_id, 100 cents)
 *   - existing user (is_new false) does NOT grant a welcome credit
 *   - missing ACCOUNT_INTERNAL_SECRET skips the credit, never fails login
 *   - the welcome credit sends specialist_id, not stripe_customer_id (§4 change 6)
 */

import { describe, it, expect, beforeEach } from "vitest";
import { unsealSession } from "eloquentsurfaces/auth";
import { createPollsAuth, type PollsAuthDeps } from "../../src/lib/auth-module.js";
import {
  buildAuthDeps,
  fetchApp,
  cookieValue,
  cookiePair,
  TEST_AUTH0_DOMAIN,
  TEST_AUTH0_SUB,
  TEST_AUTH0_SECRET,
  OWNER_EMAIL,
  TEST_OWNER_ID,
  type AuthTestHarness,
} from "./_auth-module-setup.js";

function oidcApp(h: AuthTestHarness) {
  const auth = createPollsAuth(h.deps as unknown as PollsAuthDeps);
  return auth.oidc.routes;
}

/** Run login → grab state cookie → callback with that state + a code. */
async function completeCallback(h: AuthTestHarness): Promise<Response> {
  const routes = oidcApp(h);
  const loginRes = await fetchApp(routes, "/api/auth/login");
  const state = cookieValue(loginRes, "oauth_state")!;
  return fetchApp(routes, `/api/auth/callback?code=abc&state=${state}`, {
    headers: { Cookie: `oauth_state=${state}` },
  });
}

describe("OIDC login + identity rule (SPEC §1.4)", () => {
  let h: AuthTestHarness;

  beforeEach(async () => {
    h = await buildAuthDeps({ internalSecretPresent: true });
  });

  it("login 302s to Auth0 with response_type=code and a state cookie", async () => {
    const routes = oidcApp(h);
    const res = await fetchApp(routes, "/api/auth/login");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location")!;
    expect(loc).toContain(`https://${TEST_AUTH0_DOMAIN}/authorize`);
    expect(loc).toContain("response_type=code");
    expect(cookiePair(res, "oauth_state")).toBeTruthy();
  });

  it("callback with a mismatched state 403s", async () => {
    const routes = oidcApp(h);
    const res = await fetchApp(routes, "/api/auth/callback?code=abc&state=WRONG", {
      headers: { Cookie: "oauth_state=RIGHT" },
    });
    expect(res.status).toBe(403);
  });

  it("callback upserts via createSpecialist and seals an ep_session cookie", async () => {
    h.accountClient.createSpecialistResult = {
      specialist: { id: TEST_OWNER_ID },
      is_new: false,
    };
    const res = await completeCallback(h);
    expect(res.status).toBe(302);

    // Upsert happened with the verified claims.
    expect(h.accountClient.createSpecialistCalls).toHaveLength(1);
    expect(h.accountClient.createSpecialistCalls[0]).toEqual({
      auth0UserId: TEST_AUTH0_SUB,
      email: OWNER_EMAIL,
    });

    // ep_session is sealed and unseals to the specialist.
    const sealed = cookieValue(res, "ep_session");
    expect(sealed).toBeTruthy();
    const session = await unsealSession(sealed!, TEST_AUTH0_SECRET);
    expect(session).toMatchObject({
      specialistId: TEST_OWNER_ID,
      auth0UserId: TEST_AUTH0_SUB,
      email: OWNER_EMAIL,
    });
  });

  it("is_new grants the gated welcome credit: 100 cents, specialist_id, promotional", async () => {
    h.accountClient.createSpecialistResult = {
      specialist: { id: TEST_OWNER_ID },
      is_new: true,
    };
    const res = await completeCallback(h);
    expect(res.status).toBe(302);

    expect(h.accountClient.ensureCustomerCalls).toEqual([
      { specialistId: TEST_OWNER_ID, email: OWNER_EMAIL },
    ]);
    expect(h.accountClient.creditCalls).toHaveLength(1);
    const credit = h.accountClient.creditCalls[0];
    expect(credit).toMatchObject({
      specialistId: TEST_OWNER_ID,
      amountCents: 100,
      idempotencyKey: `welcome-${TEST_OWNER_ID}`,
      category: "promotional",
    });
    // The wire-level fix: NOT stripe_customer_id anywhere in the call.
    expect(credit).not.toHaveProperty("stripeCustomerId");
    expect(credit).not.toHaveProperty("stripe_customer_id");
  });

  it("existing user (is_new false) does not grant a welcome credit", async () => {
    h.accountClient.createSpecialistResult = {
      specialist: { id: TEST_OWNER_ID },
      is_new: false,
    };
    await completeCallback(h);
    expect(h.accountClient.ensureCustomerCalls).toHaveLength(0);
    expect(h.accountClient.creditCalls).toHaveLength(0);
  });

  it("missing ACCOUNT_INTERNAL_SECRET skips the welcome credit and still logs in", async () => {
    // No internal secret → the gated ensureCustomer/credit throw synchronously.
    const noSecret = await buildAuthDeps({ internalSecretPresent: false });
    noSecret.accountClient.createSpecialistResult = {
      specialist: { id: TEST_OWNER_ID },
      is_new: true,
    };
    noSecret.accountClient.ensureCustomerError = new Error("internal secret not configured");
    const res = await completeCallback(noSecret);

    // Login still succeeds: session sealed, redirect issued.
    expect(res.status).toBe(302);
    expect(cookieValue(res, "ep_session")).toBeTruthy();
    // Credit was skipped (never reached creditBilling).
    expect(noSecret.accountClient.creditCalls).toHaveLength(0);
  });
});
