/**
 * auth-module-e2e-session.test.ts — SPEC §1.6 (auth.md §9 change 7).
 *
 * The e2e routes (mounted only under E2E_TEST_MODE) seal REAL ep_session
 * sessions. polls' plain-JSON `test-session-user-id` cookie is retired.
 *
 *   - test-login + dev-login absent unless e2eTestMode
 *   - test-login seals an ep_session (NOT test-session-user-id) and the
 *     session round-trips through the API middleware
 *   - dev-login seals an anonymous ep_session
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { getAuth, unsealSession } from "eloquentsurfaces/auth";
import { createPollsAuth, type PollsAuthDeps } from "../../src/lib/auth-module.js";
import {
  buildAuthDeps,
  fetchApp,
  cookieValue,
  setCookies,
  TEST_AUTH0_SECRET,
  type AuthTestHarness,
} from "./_auth-module-setup.js";

function appWith(h: AuthTestHarness): { app: Hono } {
  const auth = createPollsAuth(h.deps as unknown as PollsAuthDeps);
  const app = new Hono();
  app.route("/", auth.oidc.routes);
  app.get("/api/whoami", auth.requireAuth, (c) => {
    const a = getAuth(c);
    return c.json({ specialistId: a?.specialistId ?? null, method: a?.method ?? null });
  });
  return { app };
}

describe("e2e sessions are iron-sealed; test-session-user-id retired (SPEC §1.6)", () => {
  it("test-login and dev-login are absent when e2eTestMode is off", async () => {
    const h = await buildAuthDeps({ e2eTestMode: false });
    const { app } = appWith(h);
    const tl = await fetchApp(app, "/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: "u1", email: "u1@test" }),
    });
    expect(tl.status).toBe(404);
    const dl = await fetchApp(app, "/dev-login");
    expect(dl.status).toBe(404);
  });

  it("test-login seals an ep_session cookie — no test-session-user-id cookie", async () => {
    const h = await buildAuthDeps({ e2eTestMode: true });
    const { app } = appWith(h);
    const res = await fetchApp(app, "/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        specialistId: "spec-e2e-1",
        user_id: "auth0|e2e-1",
        email: "e2e@test",
      }),
    });
    expect(res.status).toBe(200);

    // The retired cookie must not appear.
    const cookies = setCookies(res);
    expect(cookies.some((cstr) => cstr.startsWith("test-session-user-id="))).toBe(false);

    // The sealed ep_session round-trips.
    const sealed = cookieValue(res, "ep_session");
    expect(sealed).toBeTruthy();
    const session = await unsealSession(sealed!, TEST_AUTH0_SECRET);
    expect(session).toMatchObject({ specialistId: "spec-e2e-1", email: "e2e@test" });
  });

  it("a sealed test-login cookie authenticates the API middleware", async () => {
    const h = await buildAuthDeps({ e2eTestMode: true });
    const { app } = appWith(h);
    const login = await fetchApp(app, "/api/auth/test-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        specialistId: "spec-e2e-2",
        user_id: "auth0|e2e-2",
        email: "e2e2@test",
      }),
    });
    const pair = cookieValue(login, "ep_session")!;
    const res = await fetchApp(app, "/api/whoami", {
      headers: { Cookie: `ep_session=${pair}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ specialistId: "spec-e2e-2", method: "session" });
  });

  it("dev-login seals an anonymous ep_session and redirects", async () => {
    const h = await buildAuthDeps({ e2eTestMode: true });
    const { app } = appWith(h);
    const res = await fetchApp(app, "/dev-login");
    expect(res.status).toBe(302);
    const sealed = cookieValue(res, "ep_session");
    expect(sealed).toBeTruthy();
    const session = await unsealSession(sealed!, TEST_AUTH0_SECRET);
    expect(session?.specialistId).toBeNull();
  });
});
