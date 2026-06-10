/**
 * Shared test helpers for the models service tests.
 *
 * Provides deterministic test constants, fake dependency factories (db,
 * account client), and a buildApp / fetchApp pair that mirror the
 * lib/agents/test/_setup.ts pattern.
 *
 * No real Postgres, no real network calls. Every dependency is mocked
 * at the lib boundary.
 */

import type { Hono } from "hono";

// ---------------------------------------------------------------------------
// Test constants
// ---------------------------------------------------------------------------

/** Bearer recognized as a valid owner key by the mocked auth middleware. */
export const VALID_BEARER = "eqk-valid-owner-abc";

/** Bearer recognized as a valid agent key (non-owner specialist). */
export const AGENT_BEARER = "eqk-valid-agent-xyz";

/** Master key for admin routes. */
export const MASTER_KEY = "eqk-master-key";

/** Bearer that the auth mock rejects. */
export const BAD_BEARER = "eqk-bad-xxx";

/** Specialist ID for the owner principal. */
export const TEST_OWNER_ID = "spec-owner-1";

/** Specialist ID for the agent principal (owned by TEST_OWNER_ID). */
export const TEST_AGENT_SPECIALIST_ID = "spec-agent-1";

/** A specialist ID belonging to a different owner (cross-account). */
export const OTHER_OWNER_ID = "spec-other-1";

/** A valid worker ID. */
export const TEST_WORKER_ID = "worker-uuid-1";

/** A second worker ID for list tests. */
export const TEST_WORKER_ID_2 = "worker-uuid-2";

/** A valid worker specialist ID. */
export const TEST_WORKER_SPECIALIST_ID = "spec-worker-1";

/** Base URL for the test app. */
export const TEST_APP_BASE = "http://localhost:3000";

/** Base URL for the mocked account service. */
export const TEST_ACCOUNT_BASE = "http://localhost:4000";

// ---------------------------------------------------------------------------
// Types — minimal interfaces for the deps the app constructor needs.
// ---------------------------------------------------------------------------

/** A publisher row. */
export interface Publisher {
  id: string;
  display_name: string;
  website_url: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

/** An access technology row. */
export interface AccessTechnology {
  id: string;
  display_name: string;
  routing_prefix: string;
  is_marketplace: boolean;
  is_direct_host: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

/** A serving provider row. */
export interface ServingProvider {
  id: string;
  display_name: string;
  website_url: string | null;
  is_direct_model_host: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

/** A capability profile row. */
export interface CapabilityProfile {
  id: string;
  display_name: string;
  offers_tools_contract: boolean;
  offers_reasoning_contract: boolean;
  offers_search_contract: boolean;
}

/** A model family row. */
export interface ModelFamily {
  id: string;
  publisher_id: string;
  display_name: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

/** A snapshot row from the database. */
export interface Snapshot {
  id: string;
  model_family_id: string;
  publisher_id: string;
  display_name: string;
  canonical_snapshot_name: string;
  is_current: boolean;
  architecture_group_id: string | null;
  supports_tools: boolean;
  supports_reasoning: boolean;
  supports_web_search: boolean;
  context_window_tokens: number | null;
  max_output_tokens: number | null;
  input_cost_per_token: number | null;
  output_cost_per_token: number | null;
  reference_blended_price: number | null;
  median_latency_ms: number | null;
  median_ttfb_ms: number | null;
  reference_intelligence_score: number | null;
  reference_tokens_per_second: number | null;
  total_params_b: number | null;
  active_params_b: number | null;
  tokenizer_family_id: string | null;
  alignment_method_id: string | null;
  primary_usecase_id: string;
  quality_tier_id: string;
  primary_modality_id: string;
  license_id: string;
  tags: string | null;
  reference_score_status: string;
  released_at: string | null;
  deprecated_at: string | null;
  scheduled_retirement_at: string | null;
  onboarded_at: Date | null;
  tpm: number | null;
  rpm: number | null;
  metadata: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

/** A model alias row. */
export interface ModelAlias {
  id: string;
  model_family_id: string;
  publisher_id: string;
  display_name: string;
  is_moving_alias: boolean;
  current_snapshot_id: string;
  is_real_alias: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

/** A variant row. */
export interface Variant {
  id: string;
  model_id: string;
  access_technology_id: string;
  serving_provider_id: string;
  publisher_id: string;
  model_family_id: string;
  model_alias_id: string | null;
  snapshot_id: string;
  capability_profile_id: string;
  tools_mode_id: string;
  reasoning_mode_id: string;
  search_mode_id: string;
  deployment_id: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

/** A worker row. */
export interface Worker {
  id: string;
  specialist_id: string;
  name: string;
  provider: string;
  model_patterns: string[];
  capacity: number;
  status: "active" | "unhealthy" | "disabled";
  last_heartbeat_at: Date | null;
  config: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

/** Shape of the account HTTP client dependency. */
export interface AccountClient {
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

/** Minimal deps the app constructor receives. */
export interface AppDeps {
  db: FakeDb;
  accountClient: AccountClient;
  eloquentApiKey: string;
  appBaseUrl: string;
  nodeEnv: string;
}

// ---------------------------------------------------------------------------
// Fake database
// ---------------------------------------------------------------------------

export interface DbQuery {
  tag: string;
  args: unknown[];
}

export class FakeDb {
  queries: DbQuery[] = [];
  private handlers = new Map<string, unknown[]>();
  private defaultRows: unknown[] = [];

  onQuery(pattern: string, rows: unknown[]): this {
    this.handlers.set(pattern, rows);
    return this;
  }

  setDefault(rows: unknown[]): this {
    this.defaultRows = rows;
    return this;
  }

  query(strings: TemplateStringsArray, ...values: unknown[]): unknown[] {
    const tag = strings.join("?");
    this.queries.push({ tag, args: values });
    for (const [pattern, rows] of this.handlers) {
      if (tag.includes(pattern)) return rows;
    }
    return this.defaultRows;
  }

  reset(): void {
    this.queries = [];
    this.handlers.clear();
    this.defaultRows = [];
  }
}

export function makeFakeDb(): FakeDb {
  return new FakeDb();
}

// ---------------------------------------------------------------------------
// Fake account client
// ---------------------------------------------------------------------------

export interface FakeAccountClient extends AccountClient {
  _createAgentCalls: Array<Parameters<AccountClient["createAgent"]>[0]>;
  _disableSpecialistCalls: Array<Parameters<AccountClient["disableSpecialist"]>[0]>;
  _createAgentResult:
    | { specialist: { id: string; apiKey: string } }
    | { error: string };
  _disableSpecialistResult:
    | { specialist: { id: string }; already: boolean }
    | { error: string };
}

export function makeFakeAccountClient(): FakeAccountClient {
  const client: FakeAccountClient = {
    _createAgentCalls: [],
    _disableSpecialistCalls: [],
    _createAgentResult: {
      specialist: { id: TEST_WORKER_SPECIALIST_ID, apiKey: "eqk-worker-key" },
    },
    _disableSpecialistResult: {
      specialist: { id: TEST_WORKER_SPECIALIST_ID },
      already: false,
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
// Canonical test data factories
// ---------------------------------------------------------------------------

const NOW = new Date("2026-06-07T12:00:00Z");

export function makePublisher(overrides: Partial<Publisher> = {}): Publisher {
  return {
    id: "openai",
    display_name: "OpenAI",
    website_url: "https://openai.com",
    is_active: true,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

export function makeCapabilityProfile(
  overrides: Partial<CapabilityProfile> = {},
): CapabilityProfile {
  return {
    id: "tools",
    display_name: "Tools",
    offers_tools_contract: true,
    offers_reasoning_contract: false,
    offers_search_contract: false,
    ...overrides,
  };
}

export function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    id: "gpt-4o-2024-11-20",
    model_family_id: "gpt_4o",
    publisher_id: "openai",
    display_name: "GPT-4o (2024-11-20)",
    canonical_snapshot_name: "gpt-4o-2024-11-20",
    is_current: true,
    architecture_group_id: "ADG-04",
    supports_tools: true,
    supports_reasoning: false,
    supports_web_search: false,
    context_window_tokens: 128000,
    max_output_tokens: 16384,
    input_cost_per_token: 0.0000025,
    output_cost_per_token: 0.00001,
    reference_blended_price: 4.375,
    median_latency_ms: 800,
    median_ttfb_ms: 400,
    reference_intelligence_score: 48,
    reference_tokens_per_second: 120,
    total_params_b: null,
    active_params_b: null,
    tokenizer_family_id: "bpe_o200k",
    alignment_method_id: "rlhf",
    primary_usecase_id: "generalist",
    quality_tier_id: "frontier",
    primary_modality_id: "vision_input",
    license_id: "proprietary",
    tags: "usecase.generalist quality.frontier modality.multimodal",
    reference_score_status: "measured",
    released_at: "2024-11-20",
    deprecated_at: null,
    scheduled_retirement_at: null,
    onboarded_at: NOW,
    tpm: 800000,
    rpm: 10000,
    metadata: {},
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

export function makeVariant(overrides: Partial<Variant> = {}): Variant {
  return {
    id: "direct_openai::openai::openai::gpt-4o-2024-11-20+tools",
    model_id: "direct_openai::openai::openai::gpt-4o-2024-11-20",
    access_technology_id: "direct_openai",
    serving_provider_id: "openai",
    publisher_id: "openai",
    model_family_id: "gpt_4o",
    model_alias_id: "gpt-4o",
    snapshot_id: "gpt-4o-2024-11-20",
    capability_profile_id: "tools",
    tools_mode_id: "native",
    reasoning_mode_id: "none",
    search_mode_id: "none",
    deployment_id: null,
    is_active: true,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

export function makeAlias(overrides: Partial<ModelAlias> = {}): ModelAlias {
  return {
    id: "gpt-4o",
    model_family_id: "gpt_4o",
    publisher_id: "openai",
    display_name: "GPT-4o",
    is_moving_alias: true,
    current_snapshot_id: "gpt-4o-2024-11-20",
    is_real_alias: true,
    is_active: true,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

export function makeWorker(overrides: Partial<Worker> = {}): Worker {
  return {
    id: TEST_WORKER_ID,
    specialist_id: TEST_WORKER_SPECIALIST_ID,
    name: "OpenRouter Universal",
    provider: "openrouter",
    model_patterns: ["claude-*", "gpt-*"],
    capacity: 5,
    status: "active",
    last_heartbeat_at: null,
    config: {},
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// fetchApp — drive a request through Hono's in-process fetch
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Test app factory — creates a Hono app with fake auth middleware.
// Tests mount routes on top of this foundation.
// ---------------------------------------------------------------------------

export function createTestAuthMiddleware(eloquentApiKey: string) {
  return async function authMiddleware(c: any, next: any) {
    const auth = c.req.header("Authorization");
    if (!auth || !auth.startsWith("Bearer ")) {
      return c.json({ error: "Missing or invalid Authorization header" }, 401);
    }
    const token = auth.slice(7);
    if (token === eloquentApiKey) {
      c.set("specialistId", null);
      c.set("isOwner", true);
      c.set("isMaster", true);
    } else if (token === VALID_BEARER) {
      c.set("specialistId", TEST_OWNER_ID);
      c.set("isOwner", true);
      c.set("isMaster", false);
    } else if (token === AGENT_BEARER) {
      c.set("specialistId", TEST_AGENT_SPECIALIST_ID);
      c.set("isOwner", false);
      c.set("isMaster", false);
    } else {
      return c.json({ error: "Invalid bearer token" }, 401);
    }
    await next();
  };
}
