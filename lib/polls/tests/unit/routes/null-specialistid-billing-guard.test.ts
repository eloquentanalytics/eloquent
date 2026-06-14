/**
 * null-specialistid-billing-guard.test.ts
 *
 * SPEC §1.2/§1.3/§1.6 guard (D11 bugfix): billing-bearing routes MUST
 * reject requests whose authenticated session carries a null specialistId
 * with 403 Forbidden BEFORE any billing call is made.
 *
 * Affected routes:
 *   - POST /api/poll/:resultId/continue  (routes/poll.ts)
 *   - POST /api/generate-options         (routes/generate-options.ts)
 *
 * POST /api/poll is NOT affected: its optionalAuth + null-specialistId path
 * already routes to handleFreePoll (the !userId guard on line 32).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock eloquentsurfaces and eloquentsurfaces/auth
// ---------------------------------------------------------------------------
vi.mock("eloquentsurfaces", () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn().mockReturnThis(),
  }),
}));

vi.mock("eloquentsurfaces/auth", () => ({
  getAuth: (c: any) => c.get("eqAuth"),
  createAuthMiddleware: vi.fn(),
  createOidcAuth: vi.fn(),
  createKeyValidator: vi.fn(),
  AccountClient: class {},
  AccountClientError: class extends Error {},
}));

// ---------------------------------------------------------------------------
// Mock auth middleware — null-specialistId session (the bug scenario)
// ---------------------------------------------------------------------------
vi.mock("../../../src/middleware/auth.js", () => ({
  requireAuth: async (c: any, next: any) => {
    // Authenticated session whose specialistId is null (dev-login anonymous).
    // requireAuth passes (authenticated) but specialistId is absent.
    c.set("eqAuth", {
      specialistId: null,
      email: "",
      isMaster: false,
      isOwner: false,
      method: "session",
    });
    await next();
  },
  optionalAuth: async (c: any, next: any) => {
    await next();
  },
}));

// ---------------------------------------------------------------------------
// Mock rate limiter (pass through)
// ---------------------------------------------------------------------------
vi.mock("../../../src/middleware/rate-limit.js", () => ({
  pollRateLimit: async (_c: any, next: any) => {
    await next();
  },
}));

// ---------------------------------------------------------------------------
// Mock logger
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/logger.js", () => {
  const noop = () => {};
  const log = { info: noop, warn: noop, error: noop, debug: noop, child: () => log };
  return { log };
});

// ---------------------------------------------------------------------------
// Mock db (avoids real Postgres)
// ---------------------------------------------------------------------------
vi.mock("../../../src/db.js", () => ({
  db: {
    insert: vi.fn(() => ({ values: vi.fn(() => ({ returning: vi.fn().mockResolvedValue([{ id: "fake-id" }]) })) })),
    update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn().mockResolvedValue(undefined) })) })),
    select: vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(() => ({ limit: vi.fn().mockResolvedValue([]) })) })) })),
  },
  epInputs: {},
  epResults: {},
  users: {},
}));

// ---------------------------------------------------------------------------
// Mock accountClient (billing spy — must NOT be called)
// ---------------------------------------------------------------------------
const mockEnsureCustomer = vi.fn();
const mockGetBalance = vi.fn();
const mockMeterBilling = vi.fn();
const mockCreditBilling = vi.fn();

vi.mock("../../../src/lib/auth-instances.js", () => ({
  accountClient: {
    ensureCustomer: (...args: unknown[]) => mockEnsureCustomer(...args),
    getBalance: (...args: unknown[]) => mockGetBalance(...args),
    meterBilling: (...args: unknown[]) => mockMeterBilling(...args),
    creditBilling: (...args: unknown[]) => mockCreditBilling(...args),
    touchLastUsed: vi.fn(),
    createSpecialist: vi.fn(),
    getSpecialistById: vi.fn(),
  },
  // requireAuth/optionalAuth are exported from auth-instances in the real code
  // but mocked via middleware/auth.js above; provide stubs here in case
  // any import path tries to import them from auth-instances directly.
  pollsAuth: { validator: { validate: vi.fn() } },
  requireAuth: async (c: any, next: any) => { await next(); },
  optionalAuth: async (c: any, next: any) => { await next(); },
}));

// ---------------------------------------------------------------------------
// Mock config (disable E2E_TEST_MODE so billing paths are exercised)
// ---------------------------------------------------------------------------
vi.mock("../../../src/config.js", () => ({
  config: {
    E2E_TEST_MODE: false,
    PORT: 3000,
    DATABASE_URL: "postgres://test",
    ACCOUNT_BASE_URL: "http://account.test",
    ACCOUNT_API_KEY: "test-key",
  },
}));

// ---------------------------------------------------------------------------
// Mock poll-service (for the continue route dependency)
// ---------------------------------------------------------------------------
const mockExecutePoll = vi.fn();
vi.mock("../../../src/lib/poll-service.js", () => ({
  executePoll: (...args: unknown[]) => mockExecutePoll(...args),
  InsufficientBalanceError: class InsufficientBalanceError extends Error {
    constructor() { super("Insufficient balance"); this.name = "InsufficientBalanceError"; }
  },
  acquireUserLock: vi.fn(() => ({ release: vi.fn(), ready: Promise.resolve() })),
  releaseUserLock: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Mock continue-poll-service
// ---------------------------------------------------------------------------
const mockContinuePoll = vi.fn();
vi.mock("../../../src/lib/continue-poll-service.js", () => ({
  continuePoll: (...args: unknown[]) => mockContinuePoll(...args),
  PollNotFoundError: class PollNotFoundError extends Error {
    constructor(msg: string) { super(msg); this.name = "PollNotFoundError"; }
  },
  PollNotOwnedError: class PollNotOwnedError extends Error {
    constructor() { super("You do not own this poll"); this.name = "PollNotOwnedError"; }
  },
  NoNewModelsError: class NoNewModelsError extends Error {
    constructor() { super("All specified models have already voted on this poll"); this.name = "NoNewModelsError"; }
  },
  RetryFailedModelError: class RetryFailedModelError extends Error {
    constructor(msg: string) { super(msg); this.name = "RetryFailedModelError"; }
  },
}));

// ---------------------------------------------------------------------------
// Mock poll-validation + helpers + surfaces (poll.ts dependencies)
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/poll-validation.js", () => ({
  parsePollInput: vi.fn(() => ({ ok: true, question: "Q?", options: ["A", "B"] })),
  parseParsedPollQuestionOptions: vi.fn(),
}));
vi.mock("../../../src/lib/quick-poll-helpers.js", () => ({
  quickPollSummaryLine: vi.fn(() => "summary"),
  tryQOnlyOptions: vi.fn(() => null),
}));
vi.mock("../../../src/surfaces/free_unauthenticated_quick_poll.js", () => ({
  handleFreePoll: vi.fn(),
}));
vi.mock("../../../src/lib/dial/presets.js", () => ({
  resolvePollPreset: vi.fn(() => null),
}));

// ---------------------------------------------------------------------------
// Mock generate-options lib (generate-options route dependency)
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/generate-options.js", () => ({
  generateOptionsForQuestion: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Import routes AFTER all mocks are established
// ---------------------------------------------------------------------------
import { poll } from "../../../src/routes/poll.js";
import { generateOptions } from "../../../src/routes/generate-options.js";

// ---------------------------------------------------------------------------
// Reset mocks before each test
// ---------------------------------------------------------------------------
beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function req(path: string, method = "POST", body?: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json", Cookie: "ep_session=null-session" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

// ===========================================================================
// POST /api/poll/:resultId/continue — null specialistId → 403
// ===========================================================================
describe("POST /api/poll/:resultId/continue — null-specialistId session", () => {
  it("returns 403 Forbidden when specialistId is null", async () => {
    const res = await poll.request(req("/api/poll/EP-2026-01-01-abc/continue", "POST", {
      model_ids: ["gpt-4o"],
    }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body).toMatchObject({ error: expect.any(String) });
  });

  it("does NOT call accountClient billing methods when specialistId is null", async () => {
    await poll.request(req("/api/poll/EP-2026-01-01-abc/continue", "POST", {
      model_ids: ["gpt-4o"],
    }));
    expect(mockEnsureCustomer).not.toHaveBeenCalled();
    expect(mockGetBalance).not.toHaveBeenCalled();
    expect(mockMeterBilling).not.toHaveBeenCalled();
    expect(mockContinuePoll).not.toHaveBeenCalled();
  });

  it("does NOT call continuePoll when specialistId is null", async () => {
    await poll.request(req("/api/poll/EP-2026-01-01-abc/continue", "POST", {
      preset: "fast",
    }));
    expect(mockContinuePoll).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// POST /api/generate-options — null specialistId → 403
// ===========================================================================
describe("POST /api/generate-options — null-specialistId session", () => {
  it("returns 403 Forbidden when specialistId is null", async () => {
    const res = await generateOptions.request(
      req("/api/generate-options", "POST", { question: "Which framework should we use?" })
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body).toMatchObject({ error: expect.any(String) });
  });

  it("does NOT call accountClient.ensureCustomer when specialistId is null", async () => {
    await generateOptions.request(
      req("/api/generate-options", "POST", { question: "Which framework should we use?" })
    );
    expect(mockEnsureCustomer).not.toHaveBeenCalled();
  });

  it("does NOT call accountClient.getBalance when specialistId is null", async () => {
    await generateOptions.request(
      req("/api/generate-options", "POST", { question: "Which framework should we use?" })
    );
    expect(mockGetBalance).not.toHaveBeenCalled();
  });

  it("does NOT call accountClient.meterBilling when specialistId is null", async () => {
    await generateOptions.request(
      req("/api/generate-options", "POST", { question: "Which framework should we use?" })
    );
    expect(mockMeterBilling).not.toHaveBeenCalled();
  });
});
