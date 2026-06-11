/**
 * Helpers for the eloquentsurfaces/auth adoption tests (SPEC §5).
 *
 * These helpers drive the REAL app factory (createTailApp) with fakes at
 * the process boundary only:
 *
 *   - a postgres.js-style tagged-template fake (callable, like the real
 *     `postgres.Sql`), recording every query + value and supporting the
 *     `.catch()` the auth callback's stale-sweep chain uses;
 *   - a fake Auth0: signs real RS256 id_tokens and serves the matching
 *     JWKS, injected through the OIDC `oidcFetchImpl` seam.
 *
 * No real Postgres, no real network.
 */

import * as jose from "jose";
import type { AppDeps } from "../src/app.js";
import { LogRingBuffer } from "../src/journal.js";

// ---------------------------------------------------------------------------
// Test constants
// ---------------------------------------------------------------------------

export const MASTER_KEY = "eqk-tail-test-master-12345";

export const TEST_AUTH0_DOMAIN = "tail-test.auth0.com";
export const TEST_AUTH0_CLIENT_ID = "tail-test-client";
export const TEST_AUTH0_CLIENT_SECRET = "tail-test-client-secret";
/** iron-webcrypto requires >= 32 chars. */
export const TEST_AUTH0_SECRET =
  "tail-test-seal-secret-0123456789abcdef0123456789abcdef";
export const TEST_APP_BASE = "http://localhost:3000";
export const TEST_AUTH0_SUB = "auth0|owner-user-1";
export const OWNER_EMAIL = "philip@eloquentanalytics.com";

// ---------------------------------------------------------------------------
// Callable fake postgres client (tagged-template)
// ---------------------------------------------------------------------------

export interface SqlCall {
  text: string;
  values: unknown[];
}

export type RowsOrFn = unknown[] | ((values: unknown[]) => unknown[]);

export interface FakeSql {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> & {
    catch: (fn: (e: unknown) => unknown) => Promise<unknown>;
  };
  /** Canned rows (or value-aware fn) for any query whose text contains `pattern`. */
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
  ) {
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
    kid: "tail-test-key-1",
  };

  let claims: Record<string, unknown> = {};

  async function signToken(extra: Record<string, unknown>): Promise<string> {
    const payload: jose.JWTPayload = {
      iss: issuer,
      aud: TEST_AUTH0_CLIENT_ID,
      sub: TEST_AUTH0_SUB,
      email: OWNER_EMAIL,
      name: "Phil",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...extra,
    };
    return new jose.SignJWT(payload)
      .setProtectedHeader({ alg: "RS256", kid: "tail-test-key-1" })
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

/** All Set-Cookie header values on a response. */
export function setCookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

/** The `name=value` pair of the named Set-Cookie, or null. */
export function cookiePair(res: Response, name: string): string | null {
  for (const raw of setCookies(res)) {
    if (raw.startsWith(`${name}=`)) return raw.split(";")[0];
  }
  return null;
}

/** The raw value of the named Set-Cookie, or null. */
export function cookieValue(res: Response, name: string): string | null {
  const pair = cookiePair(res, name);
  if (!pair) return null;
  return pair.slice(name.length + 1);
}

// ---------------------------------------------------------------------------
// Deps builder for the real createTailApp
// ---------------------------------------------------------------------------

export interface TailAuthHarness {
  sql: FakeSql;
  auth0: FakeAuth0;
  deps: AppDeps;
}

export async function buildTailAuthDeps(
  overrides: Partial<AppDeps> = {},
): Promise<TailAuthHarness> {
  const sql = createFakeSql();
  const auth0 = await createFakeAuth0();

  const deps: AppDeps = {
    db: sql as unknown as AppDeps["db"],
    eloquentApiKey: MASTER_KEY,
    appBaseUrl: TEST_APP_BASE,
    nodeEnv: "test",
    journalReader: null,
    ringBuffer: new LogRingBuffer(10),
    keepaliveMs: 15_000,
    maxConnections: 5,
    auth0Domain: TEST_AUTH0_DOMAIN,
    auth0ClientId: TEST_AUTH0_CLIENT_ID,
    auth0ClientSecret: TEST_AUTH0_CLIENT_SECRET,
    auth0Secret: TEST_AUTH0_SECRET,
    secureCookies: false,
    ownerEmail: OWNER_EMAIL,
    /** OIDC fetch seam — token exchange + JWKS go through the fake Auth0. */
    oidcFetchImpl: auth0.fetchImpl,
    ...overrides,
  };

  return { sql, auth0, deps };
}

/** Drive a request through the app's in-process fetch. */
export async function fetchApp(
  app: { fetch: (req: Request) => Response | Promise<Response> },
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const url = path.startsWith("http") ? path : `${TEST_APP_BASE}${path}`;
  return app.fetch(new Request(url, init));
}
