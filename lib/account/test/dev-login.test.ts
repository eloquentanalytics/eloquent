/**
 * dev-login.test.ts — Task 31 safety boundary.
 *
 * The dev/test-login routes are gated on the `e2eTestMode` flag threaded in
 * from `E2E_TEST_MODE=true`. This file pins both halves of that boundary:
 *
 *   - With e2eTestMode=false (production default):
 *       GET  /dev-login           -> 403
 *       POST /api/auth/test-login -> 403
 *     and no session cookie is set in either case.
 *
 *   - With e2eTestMode=true:
 *       GET  /dev-login           -> 302 to /app/ + sealed session cookie
 *       POST /api/auth/test-login -> 200 JSON {ok, specialistId} + cookie
 *
 * The Playwright suite drives the positive path against a real Postgres; the
 * unit tests here are the only place where the negative (403) path can be
 * exercised without restarting the server.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async () => null),
}));

vi.mock("../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(async () => ({
    specialist: {
      id: "spec-dev-id",
      ownerId: null,
      auth0UserId: "auth0|dev",
      email: "dev@e.co",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      walletAddress: null,
      disabledAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    isNew: false,
  })),
}));

import { buildApp, fetchApp } from "./_setup.js";

describe("dev-login + test-login routes (e2eTestMode boundary)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("e2eTestMode = false (default — production posture)", () => {
    it("GET /dev-login returns 403 with no Set-Cookie", async () => {
      const app = buildApp({ e2eTestMode: false });
      const res = await fetchApp(app, "/dev-login?email=x@e.co&auth0_user_id=auth0%7Cx");
      expect(res.status).toBe(403);
      expect(res.headers.get("Set-Cookie")).toBeNull();
      const body = (await res.json()) as { error: string };
      expect(body.error).toMatch(/test mode/i);
    });

    it("POST /api/auth/test-login returns 403 with no Set-Cookie", async () => {
      const app = buildApp({ e2eTestMode: false });
      const res = await fetchApp(app, "/api/auth/test-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "x@e.co", auth0_user_id: "auth0|x" }),
      });
      expect(res.status).toBe(403);
      expect(res.headers.get("Set-Cookie")).toBeNull();
    });
  });

  describe("e2eTestMode = true (dev/CI only)", () => {
    it("GET /dev-login seals a session cookie and redirects to /app/", async () => {
      const app = buildApp({ e2eTestMode: true });
      const res = await fetchApp(
        app,
        "/dev-login?email=dev@e.co&auth0_user_id=auth0%7Cdev",
      );
      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("/app/");
      const setCookie = res.headers.get("Set-Cookie") ?? "";
      expect(setCookie).toContain("eq_account_session=");
      expect(setCookie).toContain("HttpOnly");
    });

    it("POST /api/auth/test-login returns the specialist id and sets a cookie", async () => {
      const app = buildApp({ e2eTestMode: true });
      const res = await fetchApp(app, "/api/auth/test-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "dev@e.co", auth0_user_id: "auth0|dev" }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; specialistId: string };
      expect(body.ok).toBe(true);
      expect(body.specialistId).toBe("spec-dev-id");
      expect(res.headers.get("Set-Cookie") ?? "").toContain("eq_account_session=");
    });

    it("POST /api/auth/test-login rejects a body missing email or auth0_user_id", async () => {
      const app = buildApp({ e2eTestMode: true });
      const res = await fetchApp(app, "/api/auth/test-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "only-email@e.co" }),
      });
      expect(res.status).toBe(400);
    });
  });
});
