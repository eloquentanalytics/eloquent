import { describe, it, expect, vi, beforeEach } from "vitest";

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

const mockLimit = vi.fn();
const mockWhere = vi.fn(() => ({ limit: mockLimit }));
const mockFrom = vi.fn(() => ({ where: mockWhere }));
const mockSelectFn = vi.fn(() => ({ from: mockFrom }));

vi.mock("../../../src/db.js", () => ({
  db: {
    select: (...args: unknown[]) => mockSelectFn(...args),
  },
  users: {
    id: "id",
    auth0UserId: "auth0UserId",
    email: "email",
  },
  epResults: {},
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((_col: unknown, val: unknown) => ({ op: "eq", val })),
}));

const mockEnsureStripeCustomer = vi.fn();
const mockCreateCreditGrant = vi.fn();
vi.mock("../../../src/lib/stripe.js", () => ({
  sendMeterEvent: vi.fn(),
  ensureStripeCustomer: (...args: unknown[]) => mockEnsureStripeCustomer(...args),
  createCreditGrant: (...args: unknown[]) => mockCreateCreditGrant(...args),
}));

vi.mock("../../../src/lib/api-keys.js", () => ({
  createApiKey: vi.fn(),
}));

vi.mock("../../../src/lib/siwe.js", () => ({
  cleanExpiredNonces: vi.fn().mockResolvedValue(0),
}));

// internal.ts now reaches account through the shared eloquentsurfaces/auth
// AccountClient (SPEC §2) imported from auth-instances.js. Stub the singleton
// so importing internal.ts does not construct the real client (needs full auth
// env). NOTE: this suite predates internal.ts' account-delegation refactor —
// the topup "by label / by user_id" cases assert a retired implementation and
// remain red (deferred to 0002).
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

import { internal } from "../../../src/routes/internal.js";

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

beforeEach(() => {
  vi.clearAllMocks();
  mockWhere.mockReturnValue({ limit: mockLimit });
  mockFrom.mockReturnValue({ where: mockWhere });
  mockSelectFn.mockReturnValue({ from: mockFrom });
  mockEnsureStripeCustomer.mockResolvedValue("cus_test123");
  mockCreateCreditGrant.mockResolvedValue(undefined);
});

describe("POST /api/internal/topup", () => {
  const authHeaders = { Authorization: "Bearer test-admin-secret" };

  describe("authentication", () => {
    it("returns 401 without Authorization header", async () => {
      const res = await makeRequest("/api/internal/topup", {
        body: { label: "my-bot", credit_cents: 1000 },
      });
      expect(res.status).toBe(401);
    });

    it("returns 401 with wrong secret", async () => {
      const res = await makeRequest("/api/internal/topup", {
        headers: { Authorization: "Bearer wrong-secret" },
        body: { label: "my-bot", credit_cents: 1000 },
      });
      expect(res.status).toBe(401);
    });
  });

  describe("validation", () => {
    it("returns 400 when user_id and label are both missing", async () => {
      const res = await makeRequest("/api/internal/topup", {
        headers: authHeaders,
        body: { credit_cents: 1000 },
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toMatch(/user_id or label/);
    });

    it("returns 400 when credit_cents is missing", async () => {
      const res = await makeRequest("/api/internal/topup", {
        headers: authHeaders,
        body: { label: "my-bot" },
      });
      expect(res.status).toBe(400);
    });

    it("returns 400 when credit_cents is zero", async () => {
      const res = await makeRequest("/api/internal/topup", {
        headers: authHeaders,
        body: { label: "my-bot", credit_cents: 0 },
      });
      expect(res.status).toBe(400);
    });

    it("returns 400 when credit_cents is negative", async () => {
      const res = await makeRequest("/api/internal/topup", {
        headers: authHeaders,
        body: { label: "my-bot", credit_cents: -500 },
      });
      expect(res.status).toBe(400);
    });
  });

  describe("top up by label", () => {
    it("grants credit to a provisioned user found by label", async () => {
      mockLimit.mockResolvedValueOnce([{ id: "user-abc", email: "bot@co.com" }]);

      const res = await makeRequest("/api/internal/topup", {
        headers: authHeaders,
        body: { label: "my-bot", credit_cents: 5000 },
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.user_id).toBe("user-abc");
      expect(json.label).toBe("my-bot");
      expect(json.credit_granted_cents).toBe(5000);
      expect(mockEnsureStripeCustomer).toHaveBeenCalledWith("user-abc", "bot@co.com");
      expect(mockCreateCreditGrant).toHaveBeenCalledWith(
        "cus_test123",
        5000,
        expect.stringMatching(/^topup-user-abc-\d+$/),
        "paid"
      );
    });

    it("returns 404 when label does not match a user", async () => {
      mockLimit.mockResolvedValueOnce([]);

      const res = await makeRequest("/api/internal/topup", {
        headers: authHeaders,
        body: { label: "missing-bot", credit_cents: 1000 },
      });

      expect(res.status).toBe(404);
      expect(mockCreateCreditGrant).not.toHaveBeenCalled();
    });
  });

  describe("top up by user_id", () => {
    it("grants credit to a user found by user_id", async () => {
      mockLimit.mockResolvedValueOnce([{ id: "user-xyz", email: "a@b.com" }]);

      const res = await makeRequest("/api/internal/topup", {
        headers: authHeaders,
        body: { user_id: "user-xyz", credit_cents: 2500 },
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.user_id).toBe("user-xyz");
      expect(json.label).toBeUndefined();
      expect(json.credit_granted_cents).toBe(2500);
    });

    it("returns 404 when user_id does not exist", async () => {
      mockLimit.mockResolvedValueOnce([]);

      const res = await makeRequest("/api/internal/topup", {
        headers: authHeaders,
        body: { user_id: "missing-user", credit_cents: 1000 },
      });

      expect(res.status).toBe(404);
    });
  });
});
