/**
 * Helpers for the eloquentsurfaces/auth adoption tests (SPEC §4).
 *
 * These drive the REAL app factory (createApp) with fakes at the process
 * boundary only. Since SPEC §4.5 (this revision) moved key validation onto
 * an HTTP call to account's POST /api/keys/lookup, the boundary the unit
 * tests stub is **fetch** to that endpoint — not a Postgres client:
 *
 *   - a fake `fetch` that answers POST /api/keys/lookup with a 200 hit
 *     body or a 404 {valid:false} miss, value-aware on the plaintext key
 *     in the request body, and records every call (URL, method, headers,
 *     parsed body) so tests can assert the wire shape (Bearer + HMAC +
 *     {key}) and count round-trips for the cache;
 *   - a recording fake of the shared `AccountClient`
 *     (eloquentsurfaces/auth §6) — createServiceKey / listServiceKeys /
 *     deleteKey (touchLastUsed is retired per §4.6 but kept on the fake as
 *     a no-op recorder so any stray call is observable).
 *
 * No real Postgres, no real network. The OpenAI envelope (§4.5) is the
 * 401 body the middleware must emit; 503 is the fail-closed body.
 */

import { hashKey } from "eloquentsurfaces/auth";
import { createApp, type AppOptions } from "../../../src/server.js";
import type { HandlerDeps } from "../../../src/handler.js";

// ---------------------------------------------------------------------------
// Test constants
// ---------------------------------------------------------------------------

export const MASTER_KEY = "eqk-master-key";
export const MASTER_CALLER_ID = "00000000-0000-0000-0000-00000000ma57";
export const OWNER_BEARER = "eqk-valid-owner-abc";
export const AGENT_BEARER = "eqk-valid-agent-xyz";
export const SERVICE_BEARER = "eqk-service-key-123";

export const TEST_OWNER_ID = "11111111-1111-1111-1111-111111111111";
export const TEST_AGENT_SPECIALIST_ID = "22222222-2222-2222-2222-222222222222";
export const OWNER_EMAIL = "owner@eloquentanalytics.com";

export const ACCOUNT_BASE_URL = "http://account.test:3000";
export const ACCOUNT_API_KEY = "eqk-complete-service-bearer";
export const ACCOUNT_INTERNAL_SECRET = "internal-secret-for-lookup-hmac";

// ---------------------------------------------------------------------------
// account POST /api/keys/lookup hit body (account SPEC §6.3)
// ---------------------------------------------------------------------------

export interface LookupHit {
  valid: true;
  specialistId: string | null;
  email: string | null;
  isOwner: boolean;
  keyId: string;
  keyPrefix: string;
}

export function lookupHit(overrides: Partial<LookupHit> = {}): LookupHit {
  return {
    valid: true,
    specialistId: TEST_OWNER_ID,
    email: OWNER_EMAIL,
    isOwner: true,
    keyId: "key-1",
    keyPrefix: "eqk-vali",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fake fetch standing in for account POST /api/keys/lookup
// ---------------------------------------------------------------------------

export interface LookupCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: { key?: string } & Record<string, unknown>;
}

export interface FakeLookupFetch {
  (input: unknown, init?: RequestInit): Promise<Response>;
  calls: LookupCall[];
  /** Map plaintext key -> hit body (404 for anything not present). */
  setHits(byToken: Record<string, LookupHit>): void;
  /** Force a transport-level failure (account unreachable). */
  failWith(err: Error): void;
  /** Force a specific non-200/404 status (e.g. complete's own bearer rejected). */
  respondStatus(status: number, body?: unknown): void;
  reset(): void;
}

export function createFakeLookupFetch(): FakeLookupFetch {
  const calls: LookupCall[] = [];
  let hits = new Map<string, LookupHit>();
  let transportError: Error | null = null;
  let forcedStatus: { status: number; body?: unknown } | null = null;

  const fn = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers as Record<string, string> | undefined;
    if (rawHeaders) for (const [k, v] of Object.entries(rawHeaders)) headers[k] = v;
    let body: { key?: string } & Record<string, unknown> = {};
    if (typeof init?.body === "string" && init.body.length > 0) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = {};
      }
    }
    calls.push({ url, method, headers, body });

    if (transportError) return Promise.reject(transportError);
    if (forcedStatus) {
      return jsonResponse(forcedStatus.status, forcedStatus.body ?? {});
    }

    const key = body.key;
    const hit = key != null ? hits.get(key) : undefined;
    if (hit) return jsonResponse(200, hit);
    return jsonResponse(404, { valid: false });
  }) as FakeLookupFetch;

  fn.calls = calls;
  fn.setHits = (byToken: Record<string, LookupHit>) => {
    hits = new Map(Object.entries(byToken));
  };
  fn.failWith = (err: Error) => {
    transportError = err;
  };
  fn.respondStatus = (status: number, b?: unknown) => {
    forcedStatus = { status, body: b };
  };
  fn.reset = () => {
    calls.length = 0;
    hits = new Map();
    transportError = null;
    forcedStatus = null;
  };
  return fn;
}

function jsonResponse(status: number, body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

/** The standard three keys: owner, agent (owned), service (specialist NULL). */
export function standardHits(): Record<string, LookupHit> {
  return {
    [OWNER_BEARER]: lookupHit(),
    [AGENT_BEARER]: lookupHit({
      keyId: "key-2",
      specialistId: TEST_AGENT_SPECIALIST_ID,
      email: "agent@eloquentanalytics.com",
      isOwner: false,
      keyPrefix: "eqk-vali",
    }),
    [SERVICE_BEARER]: lookupHit({
      keyId: "key-3",
      specialistId: null,
      email: null,
      isOwner: false,
      keyPrefix: "eqk-serv",
    }),
  };
}

// hashKey re-exported for tests that want to assert touch is NOT called.
export { hashKey };

// ---------------------------------------------------------------------------
// Fake shared AccountClient (eloquentsurfaces/auth §6 call surface)
// ---------------------------------------------------------------------------

export interface FakeSharedAccountClient {
  touchCalls: string[];
  createCalls: Array<Record<string, unknown> | undefined>;
  listCalls: number;
  deleteCalls: string[];
  createError: Error | null;
  createResult: Record<string, unknown>;
  listResult: unknown[];
  deleteResult: Record<string, unknown> | null;

  touchLastUsed(keyHash: string): void;
  createServiceKey(
    body?: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  listServiceKeys(): Promise<unknown[]>;
  deleteKey(id: string): Promise<Record<string, unknown> | null>;
}

export function makeFakeSharedAccountClient(): FakeSharedAccountClient {
  const client: FakeSharedAccountClient = {
    touchCalls: [],
    createCalls: [],
    listCalls: 0,
    deleteCalls: [],
    createError: null,
    createResult: {
      id: "00000000-0000-0000-0000-0000000000aa",
      key: "eqk-issued-secret-token",
      label: "",
      specialist_id: null,
      created_at: "2026-06-11T00:00:00.000Z",
      last_used_at: null,
      revoked_at: null,
      expires_at: null,
    },
    listResult: [],
    deleteResult: { id: "x", revoked_at: "2026-06-11T00:00:01.000Z" },

    touchLastUsed(keyHash: string): void {
      client.touchCalls.push(keyHash);
    },
    createServiceKey(body): Promise<Record<string, unknown>> {
      client.createCalls.push(body);
      if (client.createError) throw client.createError;
      return Promise.resolve(client.createResult);
    },
    listServiceKeys(): Promise<unknown[]> {
      client.listCalls++;
      return Promise.resolve(client.listResult);
    },
    deleteKey(id): Promise<Record<string, unknown> | null> {
      client.deleteCalls.push(id);
      return Promise.resolve(client.deleteResult);
    },
  };
  return client;
}

// ---------------------------------------------------------------------------
// Minimal pg.Pool fake for the handler deps (jobs path is not exercised here)
// ---------------------------------------------------------------------------

export interface FakePool {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount: number }>;
}

export function makeNoopPool(): FakePool {
  return {
    async query() {
      return { rows: [], rowCount: 0 };
    },
  };
}

// ---------------------------------------------------------------------------
// App builder for the real createApp
// ---------------------------------------------------------------------------

export interface AuthTestHarness {
  fetch: FakeLookupFetch;
  accountClient: FakeSharedAccountClient;
  app: ReturnType<typeof createApp>;
}

export interface BuildAppOverrides {
  eloquentApiKey?: string | undefined;
  masterCallerSpecialistId?: string | null;
  keyCacheTtlMs?: number;
  /** Omit the internal secret to model a master-key-only deployment. */
  internalSecret?: string | undefined;
  /** Seed the lookup hits (defaults to standardHits()). */
  hits?: Record<string, LookupHit>;
}

export function buildAuthApp(overrides: BuildAppOverrides = {}): AuthTestHarness {
  const fetchImpl = createFakeLookupFetch();
  fetchImpl.setHits(overrides.hits ?? standardHits());
  const accountClient = makeFakeSharedAccountClient();

  const deps: HandlerDeps = {
    pool: makeNoopPool() as unknown as HandlerDeps["pool"],
    waitBudgetMs: 1000,
    pollIntervalMs: 50,
    jobDeadlineMs: 600_000,
    eloquentApiKey:
      "eloquentApiKey" in overrides ? overrides.eloquentApiKey : MASTER_KEY,
  };

  const internalSecret =
    "internalSecret" in overrides ? overrides.internalSecret : ACCOUNT_INTERNAL_SECRET;

  const opts: AppOptions = {
    keyLookup: {
      baseUrl: ACCOUNT_BASE_URL,
      apiKey: ACCOUNT_API_KEY,
      ...(internalSecret ? { internalSecret } : {}),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    },
    accountClient: accountClient as unknown as AppOptions["accountClient"],
    masterCallerSpecialistId:
      overrides.masterCallerSpecialistId ?? MASTER_CALLER_ID,
    keyCacheTtlMs: overrides.keyCacheTtlMs ?? 0,
  };

  const app = createApp(deps, opts);
  return { fetch: fetchImpl, accountClient, app };
}

/** Drive a request through the app's in-process fetch. */
export async function fetchApp(
  app: { request: (path: string, init?: RequestInit) => Promise<Response> },
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return app.request(path, init);
}

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

/** Count lookup round-trips to account's /api/keys/lookup. */
export function lookupCalls(h: AuthTestHarness): LookupCall[] {
  return h.fetch.calls.filter((c) => c.url.includes("/api/keys/lookup"));
}

/** The OpenAI 401 envelope complete returns (§4.5 errorBody). */
export const UNAUTHORIZED_ENVELOPE = {
  error: {
    message: "Unauthorized",
    type: "authentication_error",
    param: null,
    code: null,
  },
};
