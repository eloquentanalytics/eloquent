/**
 * Helpers for the eloquentsurfaces/auth adoption tests (SPEC §8).
 *
 * Drives the REAL app factory (createListApp) with fakes at the process
 * boundary only:
 *
 *   - a postgres.js-style tagged-template fake (callable, like the real
 *     `postgres.Sql`), with pattern- and value-aware canned rows;
 *   - a recording fake of the shared AccountClient
 *     (eloquentsurfaces/auth §6) — touchLastUsed only (list is bearer-only:
 *     no OIDC, no web gate, no sessions today).
 *
 * No real Postgres, no real network.
 */

import { hashKey } from "eloquentsurfaces/auth";
import { createMemoryListStore } from "./_memory-store.js";

// ---------------------------------------------------------------------------
// Test constants
// ---------------------------------------------------------------------------

export const MASTER_KEY = "eqk-master-key";
export const OWNER_BEARER = "eqk-valid-owner-abc";
export const AGENT_BEARER = "eqk-valid-agent-xyz";
export const SERVICE_BEARER = "eqk-service-key-123";

export const TEST_OWNER_ID = "spec-owner-1";
export const TEST_AGENT_SPECIALIST_ID = "spec-agent-1";
export const OWNER_EMAIL = "owner@eloquentanalytics.com";

export const TEST_APP_BASE = "http://localhost:3000";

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

// ---------------------------------------------------------------------------
// Fake AccountClient (eloquentsurfaces/auth §6 touch surface only)
// ---------------------------------------------------------------------------

export interface FakeAccountClient {
  touchCalls: string[];
  touchLastUsed(keyHash: string): void;
}

export function makeFakeAccountClient(): FakeAccountClient {
  const client: FakeAccountClient = {
    touchCalls: [],
    touchLastUsed(keyHash: string): void {
      client.touchCalls.push(keyHash);
    },
  };
  return client;
}

// ---------------------------------------------------------------------------
// Deps builder for the real createListApp
// ---------------------------------------------------------------------------

export interface AuthTestHarness {
  sql: FakeSql;
  accountClient: FakeAccountClient;
  /** Deps object for createListApp (cast at the call site). */
  deps: Record<string, unknown>;
}

export function buildAuthDeps(
  overrides: Record<string, unknown> = {},
): AuthTestHarness {
  const sql = createFakeSql();
  const accountClient = makeFakeAccountClient();

  const deps: Record<string, unknown> = {
    db: sql,
    accountClient,
    eloquentApiKey: MASTER_KEY,
    store: createMemoryListStore(),
    ...overrides,
  };

  return { sql, accountClient, deps };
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
