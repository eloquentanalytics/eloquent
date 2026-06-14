/**
 * spa-shell-fallback.test.ts
 *
 * Verifies the gated SPA-shell fallback for /app/* client routes (SPEC §13.2
 * + §13.5). Before this feature, extensionless deep paths like /app/keys 404'd
 * because serveStatic had no index.html fallback for missing files. These tests
 * MUST FAIL on origin/main and PASS after the src leg lands.
 *
 * Four properties exercised:
 *   (a) GET /app/keys (extensionless, no static file) → 200 + index.html when
 *       authenticated via Bearer.
 *   (b) Same deep route is gated when unauthenticated (302 to login, not open
 *       200) — the fallback must NOT become an unauthenticated shell hole.
 *   (c) A real static asset (/app/styles.css, /app/app.js) still serves
 *       normally — the fallback runs AFTER serveStatic so real files win.
 *   (d) When humanWebDir is not configured (no /app/* mount), neither the
 *       static handler nor the fallback is registered, so /app/keys → 404
 *       rather than a phantom shell.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token === "string" && token.startsWith("eqk-valid-")) {
      return { specialistId: "spec-id-1", email: "u@e.co" };
    }
    return null;
  }),
}));

vi.mock("../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(async () => ({
    specialist: { id: "spec-id-1", email: "u@e.co" },
    isNew: false,
  })),
}));

import { buildApp, fetchApp, VALID_BEARER } from "./_setup.js";
import { createAccountApp, type AppDeps } from "../src/app.js";
import {
  TEST_SECRET,
  TEST_APP_BASE,
  AGENT_DIST_DIR,
} from "./_setup.js";

/** Build an app without a humanWebDir (headless / agent-only mode). */
function buildNoHumanApp(): import("hono").Hono {
  const noop = () => {};
  const stub: Record<string, unknown> = {};
  stub.info = noop; stub.warn = noop; stub.error = noop; stub.fatal = noop;
  stub.debug = noop; stub.trace = noop; stub.silent = noop; stub.level = "silent";
  stub.child = () => stub;
  const noopLogger = stub as unknown as import("eloquentsurfaces").Logger;

  const base: AppDeps = {
    db: (() => []) as unknown as import("postgres").Sql,
    stripe: {} as unknown as import("stripe").default,
    stripeWebhookSecret: "whsec_test",
    serviceFeeRate: 0,
    internalIpAllowlist: "",
    internalSecret: "",
    internalClockSkewSeconds: 60,
    internalTrustProxy: false,
    x402FacilitatorUrl: "",
    x402ReceiveAddress: "",
    x402Network: "base",
    x402Asset: "USDC",
    auth0Domain: "test.auth0.com",
    auth0ClientId: "test-client-id",
    auth0ClientSecret: "test-client-secret",
    auth0Secret: TEST_SECRET,
    appBaseUrl: TEST_APP_BASE,
    secureCookies: false,
    web: {
      baseUrl: TEST_APP_BASE,
      distributionDirs: { agent: AGENT_DIST_DIR },
      // humanWebDir intentionally omitted → /app/* mount is skipped.
      telemetry: () => {},
    },
    logger: noopLogger,
  };

  return createAccountApp(base);
}

describe("SPA-shell fallback for /app/* client routes (spec §13.2/§13.5)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // (a) Authenticated access: extensionless client route falls back to index.html.
  it("GET /app/keys with valid Bearer → 200 with index.html content", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/keys", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    // index.html contains the human dashboard h1.
    expect(html).toContain("Account overview");
  });

  it("GET /app/billing with valid Bearer → 200 with index.html content", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/billing", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Account overview");
  });

  // (b) Gate: extensionless /app/* client routes are gated — unauthenticated
  //     requests must be redirected to login, not served an open shell.
  it("GET /app/keys with no auth → 302 to /api/auth/login (gated)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/keys");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc).toContain("/api/auth/login");
    expect(loc).toContain("returnTo=%2Fapp%2Fkeys");
  });

  it("GET /app/billing with no auth → 302 to /api/auth/login (gated)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/billing");
    expect(res.status).toBe(302);
    const loc = res.headers.get("Location") ?? "";
    expect(loc).toContain("/api/auth/login");
    expect(loc).toContain("returnTo=%2Fapp%2Fbilling");
  });

  // (c) Real static assets still win — serveStatic runs before the fallback.
  it("GET /app/styles.css still serves correctly (static assets win over fallback)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/styles.css");
    expect(res.status).toBe(200);
    const ct = res.headers.get("content-type") ?? "";
    expect(ct).toMatch(/text\/css/);
  });

  it("GET /app/app.js still serves correctly (static assets win over fallback)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/app/app.js");
    expect(res.status).toBe(200);
    const ct = res.headers.get("content-type") ?? "";
    expect(ct).toMatch(/(text|application)\/javascript/);
  });

  // (d) When humanWebDir is unset, the fallback is also skipped — no phantom
  //     shell served from an unconfigured path.
  it("GET /app/keys → 404 when humanWebDir is not configured (no /app/* mount)", async () => {
    const app = buildNoHumanApp();
    const res = await fetchApp(app, "/app/keys", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(404);
  });
});
