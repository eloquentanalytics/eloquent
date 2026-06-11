import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock config module (config reads env vars at load time, before our
// top-level assignments run, so we must mock it directly)
// ---------------------------------------------------------------------------
vi.mock("../../../src/config.js", () => ({
  config: {
    ADMIN_SECRET: "test-admin-secret",
    CRON_SECRET: "test-cron-secret",
    STRIPE_SECRET_KEY: "sk_test_fake",
    STRIPE_WEBHOOK_SECRET: "whsec_test_fake",
    STRIPE_METER_ID: "",
    STRIPE_PRICE_ID: "",
  },
}));

// ---------------------------------------------------------------------------
// Mock database (same chaining pattern as api-keys.test.ts)
// ---------------------------------------------------------------------------
const mockReturning = vi.fn();
const mockValues = vi.fn(() => ({ returning: mockReturning }));
const mockInsertFn = vi.fn(() => ({ values: mockValues }));

const mockLimit = vi.fn();
const mockWhere = vi.fn(() => ({ limit: mockLimit }));
const mockFrom = vi.fn(() => ({ where: mockWhere }));
const mockSelectFn = vi.fn(() => ({ from: mockFrom }));

const mockUpdateWhere = vi.fn();
const mockUpdateSet = vi.fn(() => ({ where: mockUpdateWhere }));
const mockUpdateFn = vi.fn(() => ({ set: mockUpdateSet }));

vi.mock("../../../src/db.js", () => ({
  db: {
    insert: (...args: unknown[]) => mockInsertFn(...args),
    select: (...args: unknown[]) => mockSelectFn(...args),
    update: (...args: unknown[]) => mockUpdateFn(...args),
  },
  users: {
    id: "id",
    auth0UserId: "auth0UserId",
    email: "email",
    stripeCustomerId: "stripeCustomerId",
    stripeSubscriptionId: "stripeSubscriptionId",
    walletAddress: "walletAddress",
  },
  epResults: {
    id: "id",
    resultId: "resultId",
    userId: "userId",
    totalCostUsd: "totalCostUsd",
    meterEventIdentifier: "meterEventIdentifier",
    createdAt: "createdAt",
  },
  apiKeys: {
    id: "id",
    userId: "userId",
    keyHash: "keyHash",
    keyPrefix: "keyPrefix",
    label: "label",
    lastUsedAt: "lastUsedAt",
    revokedAt: "revokedAt",
    createdAt: "createdAt",
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((_col: unknown, val: unknown) => ({ op: "eq", val })),
  and: vi.fn((...args: unknown[]) => ({ op: "and", args })),
  isNull: vi.fn((col: unknown) => ({ op: "isNull", col })),
  gt: vi.fn((col: unknown, val: unknown) => ({ op: "gt", col, val })),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
}));

// ---------------------------------------------------------------------------
// Mock stripe and api-keys modules
// ---------------------------------------------------------------------------
const mockCreateApiKey = vi.fn();
vi.mock("../../../src/lib/api-keys.js", () => ({
  createApiKey: (...args: unknown[]) => mockCreateApiKey(...args),
}));

const mockEnsureStripeCustomer = vi.fn();
const mockCreateCreditGrant = vi.fn();
vi.mock("../../../src/lib/stripe.js", () => ({
  sendMeterEvent: vi.fn(),
  ensureStripeCustomer: (...args: unknown[]) => mockEnsureStripeCustomer(...args),
  createCreditGrant: (...args: unknown[]) => mockCreateCreditGrant(...args),
}));

vi.mock("../../../src/lib/siwe.js", () => ({
  cleanExpiredNonces: vi.fn().mockResolvedValue(0),
}));

// internal.ts now reaches account through the shared eloquentsurfaces/auth
// AccountClient (SPEC §2) imported from auth-instances.js. Stub the singleton
// so importing internal.ts does not construct the real client/validator/OIDC
// (which would need full auth env). NOTE: this suite predates internal.ts'
// account-delegation refactor — the provision/topup "new user" cases assert a
// retired local-DB implementation and remain red (deferred to 0002).
const mockProvisionSpecialist = vi.fn();
const mockEnsureCustomer = vi.fn();
const mockCreditBilling = vi.fn();
const mockMeterBilling = vi.fn();
vi.mock("../../../src/lib/auth-instances.js", () => ({
  accountClient: {
    provisionSpecialist: (...args: unknown[]) => mockProvisionSpecialist(...args),
    ensureCustomer: (...args: unknown[]) => mockEnsureCustomer(...args),
    creditBilling: (...args: unknown[]) => mockCreditBilling(...args),
    meterBilling: (...args: unknown[]) => mockMeterBilling(...args),
  },
  pollsAuth: { oidc: { sealSession: vi.fn().mockResolvedValue("sealed") } },
}));

// Import after mocks
import { internal } from "../../../src/routes/internal.js";

// ---------------------------------------------------------------------------
// Helper to make requests against the Hono app
// ---------------------------------------------------------------------------
function makeRequest(
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {}
) {
  const { method = "POST", headers = {}, body } = options;
  const url = `http://localhost${path}`;
  const init: RequestInit = {
    method,
    headers: { "Content-Type": "application/json", ...headers },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  return internal.request(url, init);
}

// ---------------------------------------------------------------------------
// Reset mocks
// ---------------------------------------------------------------------------
beforeEach(() => {
  vi.clearAllMocks();

  // Re-wire DB chain defaults
  mockValues.mockReturnValue({ returning: mockReturning });
  mockInsertFn.mockReturnValue({ values: mockValues });
  mockWhere.mockReturnValue({ limit: mockLimit });
  mockFrom.mockReturnValue({ where: mockWhere });
  mockSelectFn.mockReturnValue({ from: mockFrom });
  mockUpdateSet.mockReturnValue({ where: mockUpdateWhere });
  mockUpdateFn.mockReturnValue({ set: mockUpdateSet });
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe("POST /api/internal/provision", () => {
  describe("authentication", () => {
    it("returns 401 without Authorization header", async () => {
      const res = await makeRequest("/api/internal/provision", {
        body: { label: "test", email: "a@b.com" },
      });
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe("Unauthorized");
    });

    it("returns 401 with wrong secret", async () => {
      const res = await makeRequest("/api/internal/provision", {
        headers: { Authorization: "Bearer wrong-secret" },
        body: { label: "test", email: "a@b.com" },
      });
      expect(res.status).toBe(401);
    });

    it("returns 401 with empty Bearer token", async () => {
      const res = await makeRequest("/api/internal/provision", {
        headers: { Authorization: "Bearer " },
        body: { label: "test", email: "a@b.com" },
      });
      expect(res.status).toBe(401);
    });
  });

  describe("validation", () => {
    const authHeaders = { Authorization: "Bearer test-admin-secret" };

    it("returns 400 when label is missing", async () => {
      const res = await makeRequest("/api/internal/provision", {
        headers: authHeaders,
        body: { email: "a@b.com" },
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toMatch(/label/);
    });

    it("returns 400 when email is missing", async () => {
      const res = await makeRequest("/api/internal/provision", {
        headers: authHeaders,
        body: { label: "test" },
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toMatch(/email/);
    });

    it("returns 400 when credit_cents is negative", async () => {
      const res = await makeRequest("/api/internal/provision", {
        headers: authHeaders,
        body: { label: "test", email: "a@b.com", credit_cents: -100 },
      });
      expect(res.status).toBe(400);
    });
  });

  describe("new user creation", () => {
    const authHeaders = { Authorization: "Bearer test-admin-secret" };

    it("creates a new user and returns API key", async () => {
      // User lookup returns empty (no existing user)
      mockLimit.mockResolvedValueOnce([]);

      // User insert returns new user
      mockReturning.mockResolvedValueOnce([{ id: "user-new-123" }]);

      // API key creation
      mockCreateApiKey.mockResolvedValueOnce({
        plaintextKey: "ep_k_test1234567890abcdefghijklmnop",
        id: "key-1",
        keyPrefix: "ep_k_test1",
        label: "my-bot",
        createdAt: new Date(),
      });

      const res = await makeRequest("/api/internal/provision", {
        headers: authHeaders,
        body: { label: "my-bot", email: "bot@co.com" },
      });

      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.user_id).toBe("user-new-123");
      expect(json.label).toBe("my-bot");
      expect(json.is_new_user).toBe(true);
      expect(json.api_key).toMatch(/^ep_k_/);
      expect(json.credit_granted_cents).toBe(0);
    });

    it("creates user with synthetic auth0UserId provisioned|{label}", async () => {
      mockLimit.mockResolvedValueOnce([]);
      mockReturning.mockResolvedValueOnce([{ id: "user-abc" }]);
      mockCreateApiKey.mockResolvedValueOnce({
        plaintextKey: "ep_k_x",
        id: "k1",
        keyPrefix: "ep_k_x",
        label: "lab",
        createdAt: new Date(),
      });

      await makeRequest("/api/internal/provision", {
        headers: authHeaders,
        body: { label: "lab", email: "a@b.com" },
      });

      const insertValues = mockValues.mock.calls[0][0] as Record<string, unknown>;
      expect(insertValues.auth0UserId).toBe("provisioned|lab");
      expect(insertValues.email).toBe("a@b.com");
    });
  });

  describe("existing user", () => {
    const authHeaders = { Authorization: "Bearer test-admin-secret" };

    it("returns existing user with new API key (is_new_user=false)", async () => {
      // User lookup returns existing
      mockLimit.mockResolvedValueOnce([{ id: "user-existing-456" }]);

      mockCreateApiKey.mockResolvedValueOnce({
        plaintextKey: "ep_k_existing1234567890abcdefghij",
        id: "key-2",
        keyPrefix: "ep_k_exist",
        label: "my-bot",
        createdAt: new Date(),
      });

      const res = await makeRequest("/api/internal/provision", {
        headers: authHeaders,
        body: { label: "my-bot", email: "bot@co.com" },
      });

      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.user_id).toBe("user-existing-456");
      expect(json.is_new_user).toBe(false);
      expect(json.api_key).toMatch(/^ep_k_/);
      // No insert should have been called
      expect(mockInsertFn).not.toHaveBeenCalled();
    });
  });

  describe("credit granting", () => {
    const authHeaders = { Authorization: "Bearer test-admin-secret" };

    it("grants credit when credit_cents > 0", async () => {
      mockLimit.mockResolvedValueOnce([]);
      mockReturning.mockResolvedValueOnce([{ id: "user-credit" }]);
      mockCreateApiKey.mockResolvedValueOnce({
        plaintextKey: "ep_k_credit1234567890abcdefghijk",
        id: "key-3",
        keyPrefix: "ep_k_credi",
        label: "funded-bot",
        createdAt: new Date(),
      });
      mockEnsureStripeCustomer.mockResolvedValueOnce("cus_test123");
      mockCreateCreditGrant.mockResolvedValueOnce(undefined);

      const res = await makeRequest("/api/internal/provision", {
        headers: authHeaders,
        body: { label: "funded-bot", email: "bot@co.com", credit_cents: 2500 },
      });

      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.credit_granted_cents).toBe(2500);
      expect(mockEnsureStripeCustomer).toHaveBeenCalledWith("user-credit", "bot@co.com");
      expect(mockCreateCreditGrant).toHaveBeenCalledWith(
        "cus_test123",
        2500,
        expect.stringMatching(/^provision-user-credit-\d+$/),
        "paid"
      );
    });

    it("skips Stripe when credit_cents is 0", async () => {
      mockLimit.mockResolvedValueOnce([]);
      mockReturning.mockResolvedValueOnce([{ id: "user-nocredit" }]);
      mockCreateApiKey.mockResolvedValueOnce({
        plaintextKey: "ep_k_nocredit1234567890abcdefghi",
        id: "key-4",
        keyPrefix: "ep_k_nocre",
        label: "free-bot",
        createdAt: new Date(),
      });

      const res = await makeRequest("/api/internal/provision", {
        headers: authHeaders,
        body: { label: "free-bot", email: "bot@co.com", credit_cents: 0 },
      });

      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.credit_granted_cents).toBe(0);
      expect(mockEnsureStripeCustomer).not.toHaveBeenCalled();
      expect(mockCreateCreditGrant).not.toHaveBeenCalled();
    });

    it("skips Stripe when credit_cents is omitted", async () => {
      mockLimit.mockResolvedValueOnce([]);
      mockReturning.mockResolvedValueOnce([{ id: "user-default" }]);
      mockCreateApiKey.mockResolvedValueOnce({
        plaintextKey: "ep_k_default1234567890abcdefghij",
        id: "key-5",
        keyPrefix: "ep_k_defau",
        label: "basic-bot",
        createdAt: new Date(),
      });

      const res = await makeRequest("/api/internal/provision", {
        headers: authHeaders,
        body: { label: "basic-bot", email: "bot@co.com" },
      });

      expect(res.status).toBe(201);
      expect(mockEnsureStripeCustomer).not.toHaveBeenCalled();
      expect(mockCreateCreditGrant).not.toHaveBeenCalled();
    });
  });
});
