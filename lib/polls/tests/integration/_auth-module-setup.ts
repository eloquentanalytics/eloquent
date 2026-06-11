/**
 * Helpers for the eloquentsurfaces/auth adoption tests (SPEC §1–§4).
 *
 * These drive polls' REAL auth wiring (the createPollsAuth factory in
 * src/lib/auth-module.ts) with fakes at the process boundary only:
 *
 *   - a postgres.js-style tagged-template fake (callable, like the real
 *     `postgres.Sql`), with value-aware canned rows — this is the
 *     UNDERLYING client the validator queries, not Drizzle;
 *   - a recording fake of the shared `AccountClient`
 *     (eloquentsurfaces/auth §6) covering the methods polls uses;
 *   - a fake Auth0: signs real RS256 id_tokens and serves the matching
 *     JWKS, injected through the OIDC fetch seam.
 *
 * No real Postgres, no real network. Mirrors lib/models/test/_auth-setup.ts.
 */

import * as jose from "jose";
import { hashKey } from "eloquentsurfaces/auth";

// ---------------------------------------------------------------------------
// Test constants
// ---------------------------------------------------------------------------

export const OWNER_BEARER = "eqk-valid-owner-abc";
export const AGENT_BEARER = "eqk-valid-agent-xyz";
export const SERVICE_BEARER = "eqk-service-key-123";

export const TEST_OWNER_ID = "spec-owner-1";
export const TEST_AGENT_SPECIALIST_ID = "spec-agent-1";
export const OWNER_EMAIL = "owner@eloquentanalytics.com";

export const TEST_AUTH0_DOMAIN = "polls-test.auth0.com";
export const TEST_AUTH0_CLIENT_ID = "polls-test-client";
export const TEST_AUTH0_CLIENT_SECRET = "polls-test-client-secret";
/** iron-webcrypto requires >= 32 chars. */
export const TEST_AUTH0_SECRET =
  "polls-test-seal-secret-0123456789abcdef0123456789abcdef";
export const TEST_APP_BASE = "http://localhost:3000";
export const TEST_ACCOUNT_BASE = "http://account.test:4000";
export const TEST_AUTH0_SUB = "auth0|owner-user-1";

// ---------------------------------------------------------------------------
// Callable fake postgres client (tagged-template) — the validator's `db`
// ---------------------------------------------------------------------------

export interface SqlCall {
  text: string;
  values: unknown[];
}

export type RowsOrFn = unknown[] | ((values: unknown[]) => unknown[]);

export interface FakeSql {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]>;
  onQuery(pattern: string, rows: RowsOrFn): FakeSql;
  setDefault(rows: unknown[]): FakeSql;
  calls: SqlCall[];
  reset(): void;
}

export function createFakeSql(): FakeSql {
  const calls: SqlCall[] = [];
  const handlers: Array<{ pattern: string; rows: RowsOrFn }> = [];
  let defaultRows: unknown[] = [];

  const sql = function (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown[]> {
    const text = strings.join("?");
    calls.push({ text, values });
    for (const h of handlers) {
      if (text.includes(h.pattern)) {
        return Promise.resolve(
          typeof h.rows === "function" ? h.rows(values) : h.rows,
        );
      }
    }
    return Promise.resolve(defaultRows);
  } as FakeSql;

  sql.onQuery = (pattern: string, rows: RowsOrFn) => {
    handlers.push({ pattern, rows });
    return sql;
  };
  sql.setDefault = (rows: unknown[]) => {
    defaultRows = rows;
    return sql;
  };
  sql.calls = calls;
  sql.reset = () => {
    calls.length = 0;
    handlers.length = 0;
    defaultRows = [];
  };

  return sql;
}

// ---------------------------------------------------------------------------
// api_keys rows (the validator's LEFT JOIN row shape, auth.md §3.2)
// ---------------------------------------------------------------------------

export interface KeyRow {
  key_id: string;
  specialist_id: string | null;
  revoked_at: Date | null;
  expires_at: Date | null;
  email: string | null;
  specialist_disabled_at: Date | null;
  owner_id: string | null;
  owner_disabled_at: Date | null;
}

export function keyRow(overrides: Partial<KeyRow> = {}): KeyRow {
  return {
    key_id: "key-1",
    specialist_id: TEST_OWNER_ID,
    revoked_at: null,
    expires_at: null,
    email: OWNER_EMAIL,
    specialist_disabled_at: null,
    owner_id: null,
    owner_disabled_at: null,
    ...overrides,
  };
}

/** Register the api_keys lookup handler: plaintext token → LEFT JOIN row. */
export function seedKeys(sql: FakeSql, byToken: Record<string, KeyRow>): void {
  const byHash = new Map<string, KeyRow>();
  for (const [token, row] of Object.entries(byToken)) {
    byHash.set(hashKey(token), row);
  }
  sql.onQuery("api_keys", (values) => {
    const hash = values[0] as string;
    const row = byHash.get(hash);
    return row ? [row] : [];
  });
}

/** Owner, agent (owned), service (specialist NULL). */
export function seedStandardKeys(sql: FakeSql): void {
  seedKeys(sql, {
    [OWNER_BEARER]: keyRow(),
    [AGENT_BEARER]: keyRow({
      key_id: "key-2",
      specialist_id: TEST_AGENT_SPECIALIST_ID,
      email: "agent@eloquentanalytics.com",
      owner_id: TEST_OWNER_ID,
    }),
    [SERVICE_BEARER]: keyRow({
      key_id: "key-3",
      specialist_id: null,
      email: null,
      owner_id: null,
    }),
  });
}

// ---------------------------------------------------------------------------
// Fake shared AccountClient (eloquentsurfaces/auth §6 call surface polls uses)
// ---------------------------------------------------------------------------

export interface FakeSharedAccountClient {
  touchCalls: string[];
  createSpecialistCalls: Array<{ auth0UserId: string; email: string }>;
  ensureCustomerCalls: Array<{ specialistId: string; email: string }>;
  creditCalls: Array<Record<string, unknown>>;
  /** Set to throw from the gated methods (mirrors the missing-secret throw). */
  ensureCustomerError: Error | null;
  creditError: Error | null;
  /** What createSpecialist returns (id + is_new). */
  createSpecialistResult: { specialist: { id: string }; is_new: boolean };

  touchLastUsed(keyHash: string): void;
  createSpecialist(input: {
    auth0UserId: string;
    email: string;
  }): Promise<{ specialist: { id: string }; is_new: boolean }>;
  ensureCustomer(input: {
    specialistId: string;
    email: string;
  }): Promise<Record<string, unknown>>;
  creditBilling(input: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export function makeFakeSharedAccountClient(): FakeSharedAccountClient {
  const client: FakeSharedAccountClient = {
    touchCalls: [],
    createSpecialistCalls: [],
    ensureCustomerCalls: [],
    creditCalls: [],
    ensureCustomerError: null,
    creditError: null,
    createSpecialistResult: { specialist: { id: TEST_OWNER_ID }, is_new: false },

    touchLastUsed(keyHash: string): void {
      client.touchCalls.push(keyHash);
    },
    createSpecialist(input): Promise<{ specialist: { id: string }; is_new: boolean }> {
      client.createSpecialistCalls.push(input);
      return Promise.resolve(client.createSpecialistResult);
    },
    // Gated methods: the real ones throw SYNCHRONOUSLY when the internal
    // secret is missing (auth.md §6.1) — the fake mirrors that.
    ensureCustomer(input): Promise<Record<string, unknown>> {
      client.ensureCustomerCalls.push(input);
      if (client.ensureCustomerError) throw client.ensureCustomerError;
      return Promise.resolve({ stripe_customer_id: "cus_test" });
    },
    creditBilling(input): Promise<Record<string, unknown>> {
      client.creditCalls.push(input);
      if (client.creditError) throw client.creditError;
      return Promise.resolve({ ok: true });
    },
  };
  return client;
}

// ---------------------------------------------------------------------------
// Fake Auth0 (RS256 id_token + JWKS through the OIDC fetch seam)
// ---------------------------------------------------------------------------

export interface FakeAuth0 {
  fetchImpl: typeof fetch;
  signToken(claims: Record<string, unknown>): Promise<string>;
  setClaims(claims: Record<string, unknown>): void;
}

export async function createFakeAuth0(): Promise<FakeAuth0> {
  const issuer = `https://${TEST_AUTH0_DOMAIN}/`;
  const { privateKey, publicKey } = await jose.generateKeyPair("RS256");
  const publicJwk: jose.JWK = {
    ...(await jose.exportJWK(publicKey)),
    kty: "RSA",
    use: "sig",
    alg: "RS256",
    kid: "polls-test-key-1",
  };

  let claims: Record<string, unknown> = {};

  async function signToken(extra: Record<string, unknown>): Promise<string> {
    const payload: jose.JWTPayload = {
      iss: issuer,
      aud: TEST_AUTH0_CLIENT_ID,
      sub: TEST_AUTH0_SUB,
      email: OWNER_EMAIL,
      name: "Test Owner",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...extra,
    };
    return new jose.SignJWT(payload)
      .setProtectedHeader({ alg: "RS256", kid: "polls-test-key-1" })
      .sign(privateKey);
  }

  const fetchImpl: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request).url;
    const method = (
      init?.method ??
      (typeof input !== "string" && !(input instanceof URL)
        ? (input as Request).method
        : "GET")
    ).toUpperCase();

    if (method === "POST" && url.endsWith("/oauth/token")) {
      const idToken = await signToken(claims);
      return new Response(
        JSON.stringify({
          access_token: "fake-access-token",
          id_token: idToken,
          token_type: "Bearer",
          expires_in: 86400,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (method === "GET" && url.includes("/.well-known/jwks.json")) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    return new Response("Not found", { status: 404 });
  };

  return {
    fetchImpl,
    signToken,
    setClaims(next) {
      claims = next;
    },
  };
}

// ---------------------------------------------------------------------------
// Cookie helpers
// ---------------------------------------------------------------------------

export function setCookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

export function cookiePair(res: Response, name: string): string | null {
  for (const raw of setCookies(res)) {
    if (raw.startsWith(`${name}=`)) return raw.split(";")[0];
  }
  return null;
}

export function cookieValue(res: Response, name: string): string | null {
  const pair = cookiePair(res, name);
  if (!pair) return null;
  return pair.slice(name.length + 1);
}

// ---------------------------------------------------------------------------
// Deps builder for the real createPollsAuth factory
// ---------------------------------------------------------------------------

export interface AuthTestHarness {
  sql: FakeSql;
  accountClient: FakeSharedAccountClient;
  auth0: FakeAuth0;
  /** Deps object for createPollsAuth (cast at the call site). */
  deps: Record<string, unknown>;
}

export async function buildAuthDeps(
  overrides: Record<string, unknown> = {},
): Promise<AuthTestHarness> {
  const sql = createFakeSql();
  const accountClient = makeFakeSharedAccountClient();
  const auth0 = await createFakeAuth0();

  const deps: Record<string, unknown> = {
    db: sql,
    accountClient,
    accountBaseUrl: TEST_ACCOUNT_BASE,
    appBaseUrl: TEST_APP_BASE,
    nodeEnv: "test",
    auth0Domain: TEST_AUTH0_DOMAIN,
    auth0ClientId: TEST_AUTH0_CLIENT_ID,
    auth0ClientSecret: TEST_AUTH0_CLIENT_SECRET,
    auth0Secret: TEST_AUTH0_SECRET,
    secureCookies: false,
    e2eTestMode: false,
    resolveBaseUrl: () => TEST_APP_BASE,
    /** OIDC fetch seam — token exchange + JWKS go through the fake Auth0. */
    oidcFetchImpl: auth0.fetchImpl,
    ...overrides,
  };

  return { sql, accountClient, auth0, deps };
}

/** Drive a request through a Hono app's in-process fetch. */
export async function fetchApp(
  app: { fetch: (req: Request) => Response | Promise<Response> },
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const url = path.startsWith("http") ? path : `${TEST_APP_BASE}${path}`;
  return app.fetch(new Request(url, init));
}

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}
