/**
 * Helpers for the eloquentsurfaces/auth adoption tests (SPEC §4).
 *
 * These drive the REAL app factory (createApp) with fakes at the process
 * boundary only:
 *
 *   - a postgres.js-style tagged-template fake (callable, like the real
 *     `postgres.Sql`), with value-aware canned rows — this stands in for
 *     the adapter's output, i.e. what createKeyValidator queries;
 *   - a recording fake of the shared `AccountClient`
 *     (eloquentsurfaces/auth §6) — touchLastUsed / createServiceKey /
 *     listServiceKeys / deleteKey.
 *
 * No real Postgres, no real network. The OpenAI envelope (§4.5) is the
 * 401 body the middleware must emit.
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

// ---------------------------------------------------------------------------
// Callable fake postgres client (tagged-template) — the adapter's contract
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

/** Map plaintext token → the LEFT JOIN row the validator should see. */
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

// ---------------------------------------------------------------------------
// Fake shared AccountClient (eloquentsurfaces/auth §6 call surface)
// ---------------------------------------------------------------------------

export interface FakeSharedAccountClient {
  touchCalls: string[];
  createCalls: Array<Record<string, unknown> | undefined>;
  listCalls: number;
  deleteCalls: string[];
  /** Throw this from createServiceKey when set. */
  createError: Error | null;
  /** Result returned from createServiceKey. */
  createResult: Record<string, unknown>;
  /** Rows returned from listServiceKeys. */
  listResult: unknown[];
  /** Result returned from deleteKey (null = 404). */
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
  sql: FakeSql;
  accountClient: FakeSharedAccountClient;
  app: ReturnType<typeof createApp>;
}

export interface BuildAppOverrides {
  eloquentApiKey?: string | undefined;
  masterCallerSpecialistId?: string | null;
  keyCacheTtlMs?: number;
}

export function buildAuthApp(overrides: BuildAppOverrides = {}): AuthTestHarness {
  const sql = createFakeSql();
  const accountClient = makeFakeSharedAccountClient();

  const deps: HandlerDeps = {
    pool: makeNoopPool() as unknown as HandlerDeps["pool"],
    waitBudgetMs: 1000,
    pollIntervalMs: 50,
    jobDeadlineMs: 600_000,
    eloquentApiKey:
      "eloquentApiKey" in overrides ? overrides.eloquentApiKey : MASTER_KEY,
  };

  const opts: AppOptions = {
    db: sql as unknown as AppOptions["db"],
    accountClient: accountClient as unknown as AppOptions["accountClient"],
    masterCallerSpecialistId:
      overrides.masterCallerSpecialistId ?? MASTER_CALLER_ID,
    keyCacheTtlMs: overrides.keyCacheTtlMs ?? 0,
  };

  const app = createApp(deps, opts);
  return { sql, accountClient, app };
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

/** The OpenAI 401 envelope complete returns (§4.5 errorBody). */
export const UNAUTHORIZED_ENVELOPE = {
  error: {
    message: "Unauthorized",
    type: "authentication_error",
    param: null,
    code: null,
  },
};
