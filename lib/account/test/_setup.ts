/**
 * Shared test helpers for the account web routing + auth gate + OAuth tests.
 *
 * Constructs an instance of `createAccountApp(deps)` with deterministic test
 * values for Auth0 / appBaseUrl / cookies, points the web mount at the real
 * `web/agent/` and `web/human/` source dirs, and stubs the database + Stripe
 * + internal-gate fields as no-ops. The lib boundary (`lookupApiKey`,
 * `upsertSpecialist`, `jose.jwtVerify`, `global.fetch`) is mocked by each
 * test file with `vi.mock(...)` so no real Postgres / Stripe / Auth0 is
 * required.
 */

import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createHash, createHmac } from "node:crypto";
import type { Hono } from "hono";
import type postgres from "postgres";
import type Stripe from "stripe";
import type { Logger } from "eloquentsurfaces";
import { createAccountApp, type AppDeps } from "../src/app.js";
import { sealSession, type SessionData } from "../src/lib/session.js";

/**
 * Silent logger for tests. `createAccountApp` would otherwise instantiate a
 * fresh pino logger per `buildApp()` call and flood test output with
 * pino-pretty lines (one per request, plus startup banners). Tests that
 * need to assert on log events pass their own `logger:` override.
 */
const noopLogger = (() => {
  const noop = () => {};
  const stub = {
    info: noop, warn: noop, error: noop, fatal: noop, debug: noop, trace: noop,
    silent: noop, level: "silent", child: () => stub,
  };
  return stub as unknown as Logger;
})();

/**
 * Iron-webcrypto requires the password to be at least 32 bytes — this
 * string is exactly 40 ASCII bytes which comfortably satisfies that.
 */
export const TEST_SECRET = "test-secret-32-bytes-min-length-padding!";

export const TEST_APP_BASE = "http://localhost:3000";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Absolute path to the real `lib/account/src/web/agent` directory. */
export const AGENT_DIST_DIR = resolve(HERE, "..", "src", "web", "agent");
/** Absolute path to the real `lib/account/src/web/human` directory. */
export const HUMAN_WEB_DIR = resolve(HERE, "..", "src", "web", "human");

/** Default no-op tagged-template that satisfies the postgres.Sql type. */
function makeFakeDb(): postgres.Sql {
  const fn = (() => []) as unknown as postgres.Sql;
  return fn;
}

/** Plain object satisfying the Stripe type — never touched by these tests. */
function makeFakeStripe(): Stripe {
  return {} as unknown as Stripe;
}

/**
 * Build an account Hono app. Tests that need to override one of the deps
 * (e.g. supply a real fake `db` for a single test) pass in `overrides`.
 */
export function buildApp(overrides: Partial<AppDeps> = {}): Hono {
  const base: AppDeps = {
    db: makeFakeDb(),
    stripe: makeFakeStripe(),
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
      humanWebDir: HUMAN_WEB_DIR,
      telemetry: () => {},
    },
    logger: noopLogger,
  };

  return createAccountApp({ ...base, ...overrides });
}

// ---------------------------------------------------------------------------
// Internal-gate test helpers (shared across routes-keys, routes-specialists,
// and security-hardening test files).
// ---------------------------------------------------------------------------

/** Secret + allowlist used by buildGatedApp() — must match internalAuthHeader(). */
export const INTERNAL_SECRET = "test-internal-gate-secret-32bytes!";
export const INTERNAL_ALLOWLIST = "127.0.0.1/32";

/**
 * Compute an X-Account-Internal-Auth header value for a request.
 * Mirrors the signing in test/unit/internal-gate.test.ts and
 * security-hardening.test.ts.
 */
export function internalAuthHeader(
  method: string,
  path: string,
  body: string,
  tMs: number,
): string {
  const bodyHash = createHash("sha256").update(body).digest("hex");
  const canonical = `${method.toUpperCase()}\n${path}\n${bodyHash}\n${tMs}`;
  const sig = createHmac("sha256", INTERNAL_SECRET).update(canonical).digest("hex");
  return `t=${tMs},sig=${sig}`;
}

/**
 * Build an account app with the internal gate fully configured so
 * internal-gated routes can be exercised through a satisfied gate.
 * Tests must send:
 *   X-Forwarded-For: 127.0.0.1
 *   X-Account-Internal-Auth: <internalAuthHeader(...)>
 */
export function buildGatedApp(overrides: Partial<AppDeps> = {}): Hono {
  return buildApp({
    internalIpAllowlist: INTERNAL_ALLOWLIST,
    internalSecret: INTERNAL_SECRET,
    internalTrustProxy: true,
    ...overrides,
  });
}

/** Wrap `sealSession` so callers can produce a Cookie header value directly. */
export async function bake(
  session: SessionData,
  secret: string = TEST_SECRET,
): Promise<string> {
  return sealSession(session, secret);
}

/** Convenience for assembling Cookie header values across multiple cookies. */
export function cookieHeader(
  pairs: Record<string, string | undefined>,
): string {
  return Object.entries(pairs)
    .filter(([, v]) => typeof v === "string")
    .map(([k, v]) => `${k}=${v as string}`)
    .join("; ");
}

/**
 * A canonical session object for the test specialist. The id mirrors the
 * stubbed `lookupApiKey` / `upsertSpecialist` return values so the gate can
 * use this without coordinating extra state.
 */
export const TEST_SESSION: SessionData = {
  specialistId: "spec-id-1",
  auth0UserId: "auth0|u",
  email: "u@e.co",
  name: "U",
};

/** Bearer that the api-keys mock recognizes as valid. */
export const VALID_BEARER = "eqk-valid-abc";
/** Bearer that the api-keys mock rejects. */
export const BAD_BEARER = "eqk-bad-abc";

export const CURL_UA = "curl/8.4.0";
export const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";

/**
 * Run a request against an app via the canonical Hono fetch entry. Forces an
 * origin-qualified URL — Hono will accept relative paths but it's cleaner to
 * always carry a full URL so `c.req.url` resolves predictably.
 */
export async function fetchApp(
  app: Hono,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const url = path.startsWith("http") ? path : `${TEST_APP_BASE}${path}`;
  return app.fetch(new Request(url, init));
}
