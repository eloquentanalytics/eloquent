// Mock modules BEFORE imports (vi.mock is hoisted)
vi.mock("../../src/db.js", () => ({
  db: {
    insert: () => ({ values: () => Promise.resolve() }),
  },
  processedDeposits: {},
}));

vi.mock("../../src/lib/x402.js", () => ({
  createPaymentRequirements: vi.fn(),
  decodePaymentHeader: vi.fn(),
  verifyPayment: vi.fn(),
}));

vi.mock("../../src/lib/wallet-user.js", () => ({
  ensureWalletUser: vi.fn(),
}));

vi.mock("../../src/lib/stripe.js", () => ({
  stripe: { webhooks: { constructEvent: vi.fn() } },
  ensureStripeCustomer: vi.fn(),
  createCreditGrant: vi.fn(),
  getEffectiveBalance: vi.fn(),
  sendMeterEvent: vi.fn(),
}));

vi.mock("nanoid", () => ({
  nanoid: vi.fn(() => "test1234567890ab"),
}));

import { describe, it, expect, vi, beforeEach } from "vitest";
import { deposit } from "../../src/routes/deposit.js";
import {
  createPaymentRequirements,
  decodePaymentHeader,
  verifyPayment,
} from "../../src/lib/x402.js";
import { ensureWalletUser } from "../../src/lib/wallet-user.js";
import { ensureStripeCustomer, createCreditGrant } from "../../src/lib/stripe.js";

const mockCreatePaymentRequirements = vi.mocked(createPaymentRequirements);
const mockDecodePaymentHeader = vi.mocked(decodePaymentHeader);
const mockVerifyPayment = vi.mocked(verifyPayment);
const mockEnsureWalletUser = vi.mocked(ensureWalletUser);
const mockEnsureStripeCustomer = vi.mocked(ensureStripeCustomer);
const mockCreateCreditGrant = vi.mocked(createCreditGrant);

const MOCK_REQUIREMENTS = {
  scheme: "exact" as const,
  network: "eip155:8453" as const,
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  amount: "10000000",
  payTo: "0xPayToAddress",
  maxTimeoutSeconds: 300,
  extra: { depositId: "dep_test1234567890ab", description: "Eloquent Poll deposit: $10.00" },
};

const MOCK_PAYMENT_PAYLOAD = { signature: "0xmocksig", payload: "mock-payload-data" };

const MOCK_VERIFICATION = {
  payer: "0xABC1234567890DEF1234567890DEF1234567890A",
  txHash: "0xdef4567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
};

const MOCK_NEW_WALLET_USER = {
  userId: "550e8400-e29b-41d4-a716-446655440000",
  email: "0xabc1234567890def1234567890def1234567890a@wallet.eloquentpoll.com",
  isNewUser: true as const,
  apiKey: "ep_k_testkey123456",
};

const MOCK_EXISTING_WALLET_USER = {
  userId: "550e8400-e29b-41d4-a716-446655440000",
  email: "0xabc1234567890def1234567890def1234567890a@wallet.eloquentpoll.com",
  isNewUser: false as const,
};

function postDeposit(body: unknown, headers: Record<string, string> = {}) {
  return deposit.request("/api/deposit", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("POST /api/deposit", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default mock return values for the happy path
    mockCreatePaymentRequirements.mockReturnValue(MOCK_REQUIREMENTS);
    mockDecodePaymentHeader.mockReturnValue(MOCK_PAYMENT_PAYLOAD as never);
    mockVerifyPayment.mockResolvedValue(MOCK_VERIFICATION);
    mockEnsureWalletUser.mockResolvedValue(MOCK_NEW_WALLET_USER);
    mockEnsureStripeCustomer.mockResolvedValue("cus_test_deposit");
    mockCreateCreditGrant.mockResolvedValue(undefined);
  });

  // ─── Validation ──────────────────────────────────────────────

  describe("validation", () => {
    it("rejects missing amount_usd with 400", async () => {
      const res = await postDeposit({});
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("amount_usd required (1-1000)");
    });

    it("rejects amount_usd < 1 with 400", async () => {
      const res = await postDeposit({ amount_usd: 0.5 });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("amount_usd required (1-1000)");
    });

    it("rejects amount_usd > 1000 with 400", async () => {
      const res = await postDeposit({ amount_usd: 1001 });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("amount_usd required (1-1000)");
    });

    it("rejects non-number amount_usd with 400", async () => {
      const res = await postDeposit({ amount_usd: "ten" });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("amount_usd required (1-1000)");
    });

    it("rejects malformed JSON body with 400", async () => {
      const res = await deposit.request("/api/deposit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "not-json",
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("amount_usd required (1-1000)");
    });
  });

  // ─── 402 Payment Required (no X-Payment header) ─────────────

  describe("402 Payment Required flow", () => {
    it("returns 402 with payment_requirements and deposit_id when no X-Payment header", async () => {
      const res = await postDeposit({ amount_usd: 10 });
      expect(res.status).toBe(402);

      const body = await res.json();
      expect(body.error).toBe("Payment required");
      expect(body.payment_requirements).toEqual(MOCK_REQUIREMENTS);
      expect(body.deposit_id).toBe("dep_test1234567890ab");
    });

    it("calls createPaymentRequirements with correct args", async () => {
      await postDeposit({ amount_usd: 25 });
      expect(mockCreatePaymentRequirements).toHaveBeenCalledWith(25, "dep_test1234567890ab");
    });

    it("does NOT call verifyPayment when no X-Payment header", async () => {
      await postDeposit({ amount_usd: 10 });
      expect(mockVerifyPayment).not.toHaveBeenCalled();
    });

    it("does NOT call ensureWalletUser or stripe functions when no X-Payment header", async () => {
      await postDeposit({ amount_usd: 10 });
      expect(mockEnsureWalletUser).not.toHaveBeenCalled();
      expect(mockEnsureStripeCustomer).not.toHaveBeenCalled();
      expect(mockCreateCreditGrant).not.toHaveBeenCalled();
    });
  });

  // ─── Invalid X-Payment header ───────────────────────────────

  describe("invalid X-Payment header", () => {
    it("returns 400 when decodePaymentHeader returns null", async () => {
      mockDecodePaymentHeader.mockReturnValue(null);

      const res = await postDeposit({ amount_usd: 10 }, { "X-Payment": "garbage-header" });
      expect(res.status).toBe(400);

      const body = await res.json();
      expect(body.error).toBe("Invalid X-Payment header");
    });

    it("does NOT call verifyPayment when header decode fails", async () => {
      mockDecodePaymentHeader.mockReturnValue(null);

      await postDeposit({ amount_usd: 10 }, { "X-Payment": "garbage-header" });
      expect(mockVerifyPayment).not.toHaveBeenCalled();
    });
  });

  // ─── Payment verification failed ────────────────────────────

  describe("payment verification failed", () => {
    it("returns 402 when verifyPayment returns null", async () => {
      mockVerifyPayment.mockResolvedValue(null);

      const res = await postDeposit({ amount_usd: 10 }, { "X-Payment": "mock-payment-header" });
      expect(res.status).toBe(402);

      const body = await res.json();
      expect(body.error).toBe("Payment verification failed");
    });

    it("does NOT call ensureWalletUser when verification fails", async () => {
      mockVerifyPayment.mockResolvedValue(null);

      await postDeposit({ amount_usd: 10 }, { "X-Payment": "mock-payment-header" });
      expect(mockEnsureWalletUser).not.toHaveBeenCalled();
      expect(mockEnsureStripeCustomer).not.toHaveBeenCalled();
      expect(mockCreateCreditGrant).not.toHaveBeenCalled();
    });
  });

  // ─── Successful deposit (new user) ──────────────────────────

  describe("successful deposit — new user", () => {
    it("returns 200 with full deposit details and api_key", async () => {
      const res = await postDeposit({ amount_usd: 10 }, { "X-Payment": "mock-payment-header" });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body).toEqual({
        deposit_id: "dep_test1234567890ab",
        amount_usd: 10,
        amount_cents: 1000,
        tx_hash: MOCK_VERIFICATION.txHash,
        payer: MOCK_VERIFICATION.payer,
        user_id: MOCK_NEW_WALLET_USER.userId,
        is_new_user: true,
        api_key: MOCK_NEW_WALLET_USER.apiKey,
        api_key_warning: "Store this key securely. It will not be shown again.",
      });
    });

    it("calls decodePaymentHeader with the X-Payment header value", async () => {
      await postDeposit({ amount_usd: 10 }, { "X-Payment": "my-x402-token" });
      expect(mockDecodePaymentHeader).toHaveBeenCalledWith("my-x402-token");
    });

    it("calls verifyPayment with decoded payload and requirements", async () => {
      await postDeposit({ amount_usd: 10 }, { "X-Payment": "mock-payment-header" });
      expect(mockVerifyPayment).toHaveBeenCalledWith(MOCK_PAYMENT_PAYLOAD, MOCK_REQUIREMENTS);
    });

    it("calls ensureWalletUser with the payer address", async () => {
      await postDeposit({ amount_usd: 10 }, { "X-Payment": "mock-payment-header" });
      expect(mockEnsureWalletUser).toHaveBeenCalledWith(MOCK_VERIFICATION.payer);
    });

    it("calls ensureStripeCustomer with userId and email", async () => {
      await postDeposit({ amount_usd: 10 }, { "X-Payment": "mock-payment-header" });
      expect(mockEnsureStripeCustomer).toHaveBeenCalledWith(
        MOCK_NEW_WALLET_USER.userId,
        MOCK_NEW_WALLET_USER.email,
      );
    });

    it("calls createCreditGrant with correct amount_cents", async () => {
      await postDeposit({ amount_usd: 10 }, { "X-Payment": "mock-payment-header" });
      expect(mockCreateCreditGrant).toHaveBeenCalledWith("cus_test_deposit", 1000, MOCK_VERIFICATION.txHash);
    });

    it("correctly converts fractional USD to cents", async () => {
      await postDeposit({ amount_usd: 9.99 }, { "X-Payment": "mock-payment-header" });
      expect(mockCreateCreditGrant).toHaveBeenCalledWith("cus_test_deposit", 999, MOCK_VERIFICATION.txHash);
    });
  });

  // ─── Existing user deposit (no api_key) ─────────────────────

  describe("successful deposit — existing user", () => {
    beforeEach(() => {
      mockEnsureWalletUser.mockResolvedValue(MOCK_EXISTING_WALLET_USER);
    });

    it("returns 200 without api_key for existing users", async () => {
      const res = await postDeposit({ amount_usd: 50 }, { "X-Payment": "mock-payment-header" });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.is_new_user).toBe(false);
      expect(body).not.toHaveProperty("api_key");
      expect(body).not.toHaveProperty("api_key_warning");
    });

    it("still includes all other deposit fields for existing users", async () => {
      const res = await postDeposit({ amount_usd: 50 }, { "X-Payment": "mock-payment-header" });
      const body = await res.json();

      expect(body).toEqual({
        deposit_id: "dep_test1234567890ab",
        amount_usd: 50,
        amount_cents: 5000,
        tx_hash: MOCK_VERIFICATION.txHash,
        payer: MOCK_VERIFICATION.payer,
        user_id: MOCK_EXISTING_WALLET_USER.userId,
        is_new_user: false,
      });
    });
  });

  // ─── Idempotency — txHash passed to createCreditGrant ───────

  describe("idempotency", () => {
    it("passes txHash from verifyPayment as checkoutSessionId to createCreditGrant", async () => {
      const customTxHash = "0x1111111111111111111111111111111111111111111111111111111111111111";
      mockVerifyPayment.mockResolvedValue({
        payer: MOCK_VERIFICATION.payer,
        txHash: customTxHash,
      });

      await postDeposit({ amount_usd: 10 }, { "X-Payment": "mock-payment-header" });

      expect(mockCreateCreditGrant).toHaveBeenCalledWith(
        "cus_test_deposit",
        1000,
        customTxHash,
      );
    });

    it("includes txHash in the response body", async () => {
      const customTxHash = "0x2222222222222222222222222222222222222222222222222222222222222222";
      mockVerifyPayment.mockResolvedValue({
        payer: MOCK_VERIFICATION.payer,
        txHash: customTxHash,
      });

      const res = await postDeposit({ amount_usd: 10 }, { "X-Payment": "mock-payment-header" });
      const body = await res.json();
      expect(body.tx_hash).toBe(customTxHash);
    });
  });

  // ─── Edge cases ─────────────────────────────────────────────

  describe("edge cases", () => {
    it("accepts amount_usd at lower boundary (1)", async () => {
      const res = await postDeposit({ amount_usd: 1 }, { "X-Payment": "mock-payment-header" });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.amount_usd).toBe(1);
      expect(body.amount_cents).toBe(100);
    });

    it("accepts amount_usd at upper boundary (1000)", async () => {
      const res = await postDeposit({ amount_usd: 1000 }, { "X-Payment": "mock-payment-header" });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.amount_usd).toBe(1000);
      expect(body.amount_cents).toBe(100000);
    });

    it("generates deposit_id with mocked nanoid", async () => {
      const res = await postDeposit({ amount_usd: 10 });
      const body = await res.json();
      expect(body.deposit_id).toBe("dep_test1234567890ab");
    });
  });
});
