/**
 * Shared test helpers for the agents service tests.
 *
 * Provides deterministic test constants, fake dependency factories (db,
 * account client, sandbox executor), and a buildApp / fetchApp pair that
 * mirror the lib/account/test/_setup.ts pattern.
 *
 * No real Postgres, no real network calls, no real QuickJS. Every
 * dependency is mocked at the lib boundary.
 */

import type { Hono } from "hono";

// ---------------------------------------------------------------------------
// Test constants
// ---------------------------------------------------------------------------

/** Bearer recognized as a valid owner key by the mocked auth middleware. */
export const VALID_BEARER = "eqk-valid-owner-abc";

/** Bearer recognized as a valid agent key (agent acting as its own specialist). */
export const AGENT_BEARER = "eqk-valid-agent-xyz";

/** Bearer that the auth mock rejects. */
export const BAD_BEARER = "eqk-bad-xxx";

/** Specialist ID for the owner principal. */
export const TEST_OWNER_ID = "spec-owner-1";

/** Specialist ID for the agent principal (owned by TEST_OWNER_ID). */
export const TEST_AGENT_SPECIALIST_ID = "spec-agent-1";

/** A specialist ID belonging to a different owner (cross-account). */
export const OTHER_OWNER_ID = "spec-other-1";

/** A valid agent definition ID. */
export const TEST_DEFINITION_ID = "def-uuid-1";

/** A second definition ID for pagination / list tests. */
export const TEST_DEFINITION_ID_2 = "def-uuid-2";

/** A valid run ID. */
export const TEST_RUN_ID = "run-uuid-1";

/** A second run ID for list tests. */
export const TEST_RUN_ID_2 = "run-uuid-2";

/** A hold ID returned by the account client mock. */
export const TEST_HOLD_ID = "hold-uuid-1";

/** Base URL for the test app. */
export const TEST_APP_BASE = "http://localhost:3000";

/** Base URL for the mocked account service. */
export const TEST_ACCOUNT_BASE = "http://localhost:4000";

// ---------------------------------------------------------------------------
// Types — minimal interfaces for the deps the app constructor needs.
// These are independent of the (not-yet-written) src so tests can be
// written red first.
// ---------------------------------------------------------------------------

/** A single agent definition row from the database. */
export interface AgentDefinition {
  id: string;
  specialist_id: string;
  name: string;
  description: string | null;
  script: string;
  cron_expression: string;
  timezone: string;
  timeout_ms: number;
  hold_cost_mills: number;
  env: Record<string, string>;
  enabled_at: Date | null;
  last_run_at: Date | null;
  next_run_at: Date | null;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** A single agent run row from the database. */
export interface AgentRun {
  id: string;
  definition_id: string;
  trigger: "cron" | "manual";
  status: "running" | "completed" | "failed" | "skipped";
  hold_id: string | null;
  console_log: Array<{ ts: string; level: string; args: unknown[] }>;
  result_json: unknown | null;
  error_message: string | null;
  error_stack: string | null;
  started_at: Date;
  finished_at: Date | null;
  duration_ms: number | null;
}

/** Shape of the account HTTP client dependency. */
export interface AccountClient {
  placeHold(params: {
    specialistId: string;
    costMills: number;
    identifier: string;
    ttlSeconds: number;
    bearer: string;
  }): Promise<
    | { placed: true; holdId: string; expiresAt: string }
    | { placed: false; reason: string }
  >;

  settleHold(params: {
    holdId: string;
    identifier: string;
    finalCostMills?: number;
    bearer: string;
  }): Promise<
    | { settled: true; eventId: string; refundedMills: number }
    | { settled: false; reason: string }
  >;

  releaseHold(params: {
    holdId: string;
    bearer: string;
  }): Promise<
    | { released: true; alreadyClosed: boolean }
    | { released: false; reason: string }
  >;

  createAgent(params: {
    ownerId: string;
    label: string;
    bearer: string;
  }): Promise<
    | { specialist: { id: string; apiKey: string } }
    | { error: string }
  >;

  disableSpecialist(params: {
    specialistId: string;
    bearer: string;
  }): Promise<
    | { specialist: { id: string }; already: boolean }
    | { error: string }
  >;
}

/** Shape of the sandbox executor dependency. */
export interface SandboxExecutor {
  execute(params: {
    script: string;
    env: Record<string, string>;
    timeoutMs: number;
    definitionId: string;
    fetchBridge: (url: string, init?: RequestInit) => Promise<unknown>;
  }): Promise<{
    result: unknown | null;
    error: { message: string; stack?: string } | null;
    consoleLog: Array<{ ts: string; level: string; args: unknown[] }>;
    durationMs: number;
  }>;
}

/** Minimal deps the app constructor receives. */
export interface AppDeps {
  db: FakeDb;
  accountClient: AccountClient;
  sandbox: SandboxExecutor;
  accountApiKey: string;
  appBaseUrl: string;
  nodeEnv: string;
}

// ---------------------------------------------------------------------------
// Fake database
// ---------------------------------------------------------------------------

/**
 * Query tracking entry — records what the fake db was called with.
 */
export interface DbQuery {
  tag: string;
  args: unknown[];
}

/**
 * A fake DB that returns pre-configured rows for each query pattern.
 * Tests configure it with `fakeDb.onQuery('pattern', rows)` and can
 * inspect `fakeDb.queries` to verify what the app queried.
 */
export class FakeDb {
  queries: DbQuery[] = [];
  private handlers = new Map<string, unknown[]>();
  private defaultRows: unknown[] = [];

  /** Register rows to return when a query template contains `pattern`. */
  onQuery(pattern: string, rows: unknown[]): this {
    this.handlers.set(pattern, rows);
    return this;
  }

  /** Set a default return for unmatched queries. */
  setDefault(rows: unknown[]): this {
    this.defaultRows = rows;
    return this;
  }

  /**
   * The tagged-template callable — resolves the first matching pattern
   * registered with `onQuery`, or returns defaultRows.
   */
  query(strings: TemplateStringsArray, ...values: unknown[]): unknown[] {
    const tag = strings.join("?");
    this.queries.push({ tag, args: values });
    for (const [pattern, rows] of this.handlers) {
      if (tag.includes(pattern)) return rows;
    }
    return this.defaultRows;
  }

  /** Reset queries and handlers between tests. */
  reset(): void {
    this.queries = [];
    this.handlers.clear();
    this.defaultRows = [];
  }
}

/** Create a pre-configured FakeDb. */
export function makeFakeDb(): FakeDb {
  return new FakeDb();
}

// ---------------------------------------------------------------------------
// Fake account client
// ---------------------------------------------------------------------------

export interface FakeAccountClient extends AccountClient {
  _placeHoldCalls: Array<Parameters<AccountClient["placeHold"]>[0]>;
  _settleHoldCalls: Array<Parameters<AccountClient["settleHold"]>[0]>;
  _releaseHoldCalls: Array<Parameters<AccountClient["releaseHold"]>[0]>;
  _createAgentCalls: Array<Parameters<AccountClient["createAgent"]>[0]>;
  _disableSpecialistCalls: Array<Parameters<AccountClient["disableSpecialist"]>[0]>;
  _placeHoldResult:
    | { placed: true; holdId: string; expiresAt: string }
    | { placed: false; reason: string };
  _settleHoldResult:
    | { settled: true; eventId: string; refundedMills: number }
    | { settled: false; reason: string };
  _releaseHoldResult:
    | { released: true; alreadyClosed: boolean }
    | { released: false; reason: string };
  _createAgentResult:
    | { specialist: { id: string; apiKey: string } }
    | { error: string };
  _disableSpecialistResult:
    | { specialist: { id: string }; already: boolean }
    | { error: string };
}

export function makeFakeAccountClient(): FakeAccountClient {
  const client: FakeAccountClient = {
    _placeHoldCalls: [],
    _settleHoldCalls: [],
    _releaseHoldCalls: [],
    _createAgentCalls: [],
    _disableSpecialistCalls: [],
    _placeHoldResult: {
      placed: true,
      holdId: TEST_HOLD_ID,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    },
    _settleHoldResult: {
      settled: true,
      eventId: "evt-uuid-1",
      refundedMills: 0,
    },
    _releaseHoldResult: {
      released: true,
      alreadyClosed: false,
    },
    _createAgentResult: {
      specialist: { id: TEST_AGENT_SPECIALIST_ID, apiKey: "eqk-agent-key" },
    },
    _disableSpecialistResult: {
      specialist: { id: TEST_AGENT_SPECIALIST_ID },
      already: false,
    },

    async placeHold(params) {
      client._placeHoldCalls.push(params);
      return client._placeHoldResult;
    },
    async settleHold(params) {
      client._settleHoldCalls.push(params);
      return client._settleHoldResult;
    },
    async releaseHold(params) {
      client._releaseHoldCalls.push(params);
      return client._releaseHoldResult;
    },
    async createAgent(params) {
      client._createAgentCalls.push(params);
      return client._createAgentResult;
    },
    async disableSpecialist(params) {
      client._disableSpecialistCalls.push(params);
      return client._disableSpecialistResult;
    },
  };
  return client;
}

// ---------------------------------------------------------------------------
// Fake sandbox executor
// ---------------------------------------------------------------------------

export interface FakeSandbox extends SandboxExecutor {
  _executeCalls: Array<Parameters<SandboxExecutor["execute"]>[0]>;
  _executeResult: Awaited<ReturnType<SandboxExecutor["execute"]>>;
}

export function makeFakeSandbox(): FakeSandbox {
  const sandbox: FakeSandbox = {
    _executeCalls: [],
    _executeResult: {
      result: { ok: true },
      error: null,
      consoleLog: [],
      durationMs: 42,
    },
    async execute(params) {
      sandbox._executeCalls.push(params);
      return sandbox._executeResult;
    },
  };
  return sandbox;
}

// ---------------------------------------------------------------------------
// Canonical test definition + run factories
// ---------------------------------------------------------------------------

const NOW = new Date("2026-06-07T12:00:00Z");

export function makeDefinition(
  overrides: Partial<AgentDefinition> = {},
): AgentDefinition {
  return {
    id: TEST_DEFINITION_ID,
    specialist_id: TEST_AGENT_SPECIALIST_ID,
    name: "Test Agent",
    description: "A test agent for unit tests",
    script: "return { ok: true };",
    cron_expression: "0 9 * * *",
    timezone: "UTC",
    timeout_ms: 30000,
    hold_cost_mills: 100,
    env: {},
    enabled_at: NOW,
    last_run_at: null,
    next_run_at: new Date("2026-06-08T09:00:00Z"),
    deleted_at: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

export function makeRun(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    id: TEST_RUN_ID,
    definition_id: TEST_DEFINITION_ID,
    trigger: "cron",
    status: "completed",
    hold_id: TEST_HOLD_ID,
    console_log: [],
    result_json: { ok: true },
    error_message: null,
    error_stack: null,
    started_at: NOW,
    finished_at: new Date(NOW.getTime() + 42),
    duration_ms: 42,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// fetchApp — drive a request through Hono's in-process fetch
// ---------------------------------------------------------------------------

/**
 * Run a request against a Hono app. Forces an origin-qualified URL.
 */
export async function fetchApp(
  app: Hono,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const url = path.startsWith("http") ? path : `${TEST_APP_BASE}${path}`;
  return app.fetch(new Request(url, init));
}

// ---------------------------------------------------------------------------
// Auth header helpers
// ---------------------------------------------------------------------------

export function bearerHeaders(
  token: string = VALID_BEARER,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    ...extra,
  };
}
