/**
 * Helpers for the eloquentsurfaces/auth adoption tests (SPEC §4).
 *
 * Unlike the route-shape simulations in _setup.ts, these helpers drive
 * the REAL app factory (createAgentsApp) with fakes at the process
 * boundary only:
 *
 *   - a postgres.js-style tagged-template fake (callable, like the real
 *     `postgres.Sql`), with pattern- and value-aware canned rows;
 *   - a recording fake of the shared `AccountClient`
 *     (eloquentsurfaces/auth §6) — touchLastUsed / createAgentSpecialist /
 *     disableSpecialist / createHold / settleHold / releaseHold;
 *   - a fake Auth0: signs real RS256 id_tokens and serves the matching
 *     JWKS, injected through the OIDC fetch seam.
 *
 * No real Postgres, no real network.
 */

import * as jose from "jose";
import { hashKey } from "eloquentsurfaces/auth";
import { MutexSet } from "../src/lib/scheduler.js";

// ---------------------------------------------------------------------------
// Test constants
// ---------------------------------------------------------------------------

export const MASTER_KEY = "eqk-master-key";
export const OWNER_BEARER = "eqk-valid-owner-abc";
export const AGENT_BEARER = "eqk-valid-agent-xyz";
export const SERVICE_BEARER = "eqk-service-key-123";
/** A valid owner key belonging to a *different* account (cross-tenant). */
export const OTHER_OWNER_BEARER = "eqk-valid-owner-other-def";

export const TEST_OWNER_ID = "spec-owner-1";
export const TEST_AGENT_SPECIALIST_ID = "spec-agent-1";
export const TEST_NEW_AGENT_SPECIALIST_ID = "spec-new-agent-1";
/** Specialist id of the cross-tenant owner — owns no agents under test. */
export const OTHER_OWNER_ID = "spec-owner-2";
export const OWNER_EMAIL = "owner@eloquentanalytics.com";
export const OTHER_OWNER_EMAIL = "other-owner@eloquentanalytics.com";

/** A valid agent definition id (owned by TEST_OWNER_ID's account). */
export const TEST_DEFINITION_ID = "def-uuid-1";
/** A valid run id under TEST_DEFINITION_ID. */
export const TEST_RUN_ID = "run-uuid-1";

export const TEST_AUTH0_DOMAIN = "agents-test.auth0.com";
export const TEST_AUTH0_CLIENT_ID = "agents-test-client";
export const TEST_AUTH0_CLIENT_SECRET = "agents-test-client-secret";
/** iron-webcrypto requires >= 32 chars. */
export const TEST_AUTH0_SECRET =
  "agents-test-seal-secret-0123456789abcdef0123456789abcdef";
export const TEST_APP_BASE = "http://localhost:3000";
export const TEST_ACCOUNT_BASE = "http://account.test:4000";
export const TEST_AUTH0_SUB = "auth0|owner-user-1";

// ---------------------------------------------------------------------------
// Callable fake postgres client (tagged-template)
// ---------------------------------------------------------------------------

export interface SqlCall {
  text: string;
  values: unknown[];
}

export type RowsOrFn = unknown[] | ((values: unknown[]) => unknown[]);

export interface FakeSql {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]>;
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

/**
 * Register the api_keys lookup handler: a map from plaintext token to the
 * row the LEFT JOIN should return. Unknown hashes return no rows.
 */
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

/** The standard three keys: owner, agent (owned), service (specialist NULL). */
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

/**
 * The standard keys plus a second owner key from a *different* account.
 * OTHER_OWNER_BEARER authenticates as an owner (owner_id NULL) whose
 * specialist id is OTHER_OWNER_ID — it owns none of the agents under test.
 */
export function seedCrossTenantKeys(sql: FakeSql): void {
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
    [OTHER_OWNER_BEARER]: keyRow({
      key_id: "key-4",
      specialist_id: OTHER_OWNER_ID,
      email: OTHER_OWNER_EMAIL,
      owner_id: null,
    }),
  });
}

/**
 * The set of specialist ids the fake recognizes as *owner* principals when
 * deciding whether a bound value is an owner predicate. Real per-agent
 * lookups that bind one of these alongside the definition id are treated
 * as owner-scoped (the §4.2 tenancy join); lookups that bind none are the
 * master path.
 */
const KNOWN_OWNER_IDS = new Set<string>([TEST_OWNER_ID, OTHER_OWNER_ID]);

/**
 * Seed the agent-definition lookup so the tenancy join (§4.2) is modeled.
 *
 * The real per-agent routes resolve the agent's owner by joining
 * `account.specialists s ON s.id = d.specialist_id` and reading
 * `s.owner_id`. The fake returns the definition row with an injected
 * `_owner_id` so routes can branch in code, AND — for routes that fold the
 * owner predicate into SQL (`AND s.owner_id = $callerId`) — honors that
 * predicate by returning zero rows when the bound owner id is not the
 * owning account.
 *
 * Recognition rule: if the lookup binds a known owner specialist id
 * (TEST_OWNER_ID / OTHER_OWNER_ID) other than the definition id, it is
 * owner-scoped — match it against `ownerId`. If it binds none (master
 * path, or a self-path lookup keyed only on the definition / specialist
 * id), return the row unconditionally.
 *
 * `def` is the row to return on a match; `ownerId` is the specialist that
 * owns it (its `account.specialists.owner_id`).
 */
export function seedDefinitionLookup(
  sql: FakeSql,
  opts: { def: Record<string, unknown>; ownerId: string },
): void {
  const { def, ownerId } = opts;
  // Mirror the columns the read routes select via the account.specialists
  // join: `s.owner_id AS owner_specialist_id`.
  const row = { ...def, owner_specialist_id: ownerId };
  sql.onQuery("agent_definitions", (values) => {
    const defId = def["id"];
    if (!values.includes(defId)) return [];
    const boundOwner = values.find(
      (v) => typeof v === "string" && v !== defId && KNOWN_OWNER_IDS.has(v),
    ) as string | undefined;
    if (boundOwner === undefined) return [row]; // master / self path
    return boundOwner === ownerId ? [row] : [];
  });
}

// ---------------------------------------------------------------------------
// Fake shared AccountClient (eloquentsurfaces/auth §6 call surface)
// ---------------------------------------------------------------------------

export interface FakeSharedAccountClient {
  touchCalls: string[];
  createAgentCalls: Array<{ ownerId: string; label?: string }>;
  disableCalls: Array<{ id: string; reason?: string }>;
  createHoldCalls: Array<{ specialistId: string; costMills: number; identifier: string; ttlSeconds?: number }>;
  settleHoldCalls: Array<{ holdId: string; input: { identifier: string; finalCostMills?: number } }>;
  releaseHoldCalls: Array<{ holdId: string }>;
  /** Throw this from createAgentSpecialist when set. */
  createAgentError: Error | null;
  /** Throw this from disableSpecialist when set. */
  disableError: Error | null;
  /** Throw this from createHold when set. */
  createHoldError: Error | null;
  createAgentResult: Record<string, unknown>;
  disableResult: Record<string, unknown>;
  createHoldResult: Record<string, unknown>;

  touchLastUsed(keyHash: string): void;
  createAgentSpecialist(input: {
    ownerId: string;
    label?: string;
  }): Promise<Record<string, unknown>>;
  disableSpecialist(
    id: string,
    opts?: { reason?: string },
  ): Promise<Record<string, unknown>>;
  createHold(input: {
    specialistId: string;
    costMills: number;
    identifier: string;
    ttlSeconds?: number;
  }): Promise<Record<string, unknown>>;
  settleHold(
    holdId: string,
    input: { identifier: string; finalCostMills?: number },
  ): Promise<Record<string, unknown>>;
  releaseHold(holdId: string): Promise<Record<string, unknown>>;
}

export function makeFakeSharedAccountClient(): FakeSharedAccountClient {
  const client: FakeSharedAccountClient = {
    touchCalls: [],
    createAgentCalls: [],
    disableCalls: [],
    createHoldCalls: [],
    settleHoldCalls: [],
    releaseHoldCalls: [],
    createAgentError: null,
    disableError: null,
    createHoldError: null,
    createAgentResult: {
      specialist: { id: TEST_NEW_AGENT_SPECIALIST_ID },
      api_key: "eqk-new-agent-key",
    },
    disableResult: { specialist: { id: TEST_AGENT_SPECIALIST_ID } },
    createHoldResult: { placed: true, hold_id: "hold-test-1", expires_at: new Date(Date.now() + 300_000).toISOString() },

    touchLastUsed(keyHash: string): void {
      client.touchCalls.push(keyHash);
    },
    createAgentSpecialist(input): Promise<Record<string, unknown>> {
      client.createAgentCalls.push(input);
      if (client.createAgentError) throw client.createAgentError;
      return Promise.resolve(client.createAgentResult);
    },
    disableSpecialist(id, opts): Promise<Record<string, unknown>> {
      client.disableCalls.push({ id, reason: opts?.reason });
      if (client.disableError) throw client.disableError;
      return Promise.resolve(client.disableResult);
    },
    createHold(input): Promise<Record<string, unknown>> {
      client.createHoldCalls.push(input);
      if (client.createHoldError) throw client.createHoldError;
      return Promise.resolve(client.createHoldResult);
    },
    settleHold(holdId, input): Promise<Record<string, unknown>> {
      client.settleHoldCalls.push({ holdId, input });
      return Promise.resolve({ settled: true });
    },
    releaseHold(holdId): Promise<Record<string, unknown>> {
      client.releaseHoldCalls.push({ holdId });
      return Promise.resolve({ released: true });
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
    kid: "agents-test-key-1",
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
      .setProtectedHeader({ alg: "RS256", kid: "agents-test-key-1" })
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
// Fake sandbox executor (lib/sandbox.SandboxExecutor surface)
// ---------------------------------------------------------------------------

export interface FakeSandbox {
  executeCalls: Array<Record<string, unknown>>;
  result: {
    result: unknown;
    error: { message: string; stack?: string } | null;
    consoleLog: Array<{ ts: string; level: string; args: unknown[] }>;
    durationMs: number;
  };
  execute(params: Record<string, unknown>): Promise<FakeSandbox["result"]>;
}

export function makeFakeSandbox(): FakeSandbox {
  const sandbox: FakeSandbox = {
    executeCalls: [],
    result: { result: { ok: true }, error: null, consoleLog: [], durationMs: 42 },
    execute(params): Promise<FakeSandbox["result"]> {
      sandbox.executeCalls.push(params);
      return Promise.resolve(sandbox.result);
    },
  };
  return sandbox;
}

/**
 * A fake sandbox whose `execute` blocks until the test calls `release()`.
 * Lets a test prove the trigger returns 202 *before* the script settles
 * (fire-and-forget enqueue, §6.4 / §7.7) and then drive the background task
 * to completion deterministically.
 */
export interface GatedSandbox extends FakeSandbox {
  /** Resolves once `execute` has been entered (the run is in flight). */
  started: Promise<void>;
  /** Unblock the in-flight `execute`, letting the background task settle. */
  release(): void;
}

export function makeGatedSandbox(): GatedSandbox {
  let releaseFn: () => void = () => {};
  let markStarted: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseFn = resolve;
  });
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const sandbox = {
    executeCalls: [] as Array<Record<string, unknown>>,
    result: { result: { ok: true }, error: null, consoleLog: [], durationMs: 42 },
    async execute(params: Record<string, unknown>): Promise<FakeSandbox["result"]> {
      sandbox.executeCalls.push(params);
      markStarted();
      await gate;
      return sandbox.result;
    },
    started,
    release: () => releaseFn(),
  } as GatedSandbox;
  return sandbox;
}

/**
 * A one-shot barrier the trigger route's background task resolves via the
 * `onRunSettled` deps seam. `wait()` resolves once the fire-and-forget run
 * has finished its terminal transition + settle + mutex release, so a test
 * can assert post-settle state deterministically.
 */
export interface SettleBarrier {
  onRunSettled: () => void;
  wait(): Promise<void>;
}

export function makeSettleBarrier(): SettleBarrier {
  let resolve: () => void = () => {};
  const done = new Promise<void>((r) => {
    resolve = r;
  });
  return { onRunSettled: () => resolve(), wait: () => done };
}

// ---------------------------------------------------------------------------
// Deps builder for the real createAgentsApp
// ---------------------------------------------------------------------------

export interface AuthTestHarness {
  sql: FakeSql;
  accountClient: FakeSharedAccountClient;
  sandbox: FakeSandbox;
  auth0: FakeAuth0;
  /** The shared at-most-once mutex passed to the app (§6.3 / §6.4). */
  mutex: MutexSet;
  /** Deps object for createAgentsApp (cast at the call site). */
  deps: Record<string, unknown>;
}

export async function buildAuthDeps(
  overrides: Record<string, unknown> = {},
): Promise<AuthTestHarness> {
  const sql = createFakeSql();
  const accountClient = makeFakeSharedAccountClient();
  const sandbox = (overrides.sandbox as FakeSandbox) ?? makeFakeSandbox();
  const auth0 = await createFakeAuth0();
  const mutex = (overrides.mutex as MutexSet) ?? new MutexSet();

  const deps: Record<string, unknown> = {
    db: sql,
    accountClient,
    sandbox,
    mutex,
    ...(overrides.onRunSettled ? { onRunSettled: overrides.onRunSettled } : {}),
    accountBaseUrl: TEST_ACCOUNT_BASE,
    appBaseUrl: TEST_APP_BASE,
    nodeEnv: "test",
    eloquentApiKey: MASTER_KEY,
    auth0Domain: TEST_AUTH0_DOMAIN,
    auth0ClientId: TEST_AUTH0_CLIENT_ID,
    auth0ClientSecret: TEST_AUTH0_CLIENT_SECRET,
    auth0Secret: TEST_AUTH0_SECRET,
    secureCookies: false,
    /** OIDC fetch seam — token exchange + JWKS go through the fake Auth0. */
    oidcFetchImpl: auth0.fetchImpl,
    ...overrides,
  };

  return { sql, accountClient, sandbox, auth0, mutex, deps };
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

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}
