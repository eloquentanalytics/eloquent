import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock settle function we'll control per-test
const mockSettle = vi.fn();

// Mock config module before importing the module under test
vi.mock("../../src/config.js", () => ({
  config: {
    X402_NETWORK: "base",
    X402_PAY_TO_ADDRESS: "0xRecipient",
    X402_FACILITATOR_URL: "https://facilitator.test",
    CDP_API_KEY_ID: "",
    CDP_API_KEY_SECRET: "",
    APP_BASE_URL: "http://localhost:3000",
  },
}));

// Mock @x402/core/http
vi.mock("@x402/core/http", () => ({
  decodePaymentSignatureHeader: vi.fn(),
}));

// Mock @x402/core/server — HTTPFacilitatorClient delegates to mockSettle
vi.mock("@x402/core/server", () => ({
  HTTPFacilitatorClient: vi.fn().mockImplementation(() => ({
    settle: mockSettle,
  })),
}));

// Mock cdp-auth — not needed for unit tests
vi.mock("../../src/lib/cdp-auth.js", () => ({
  createCdpJwt: vi.fn().mockResolvedValue("mock-jwt"),
}));

import { createPaymentRequirements, decodePaymentHeader, verifyPayment } from "../../src/lib/x402.js";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentRequirements, PaymentPayload } from "@x402/core/types";
import { config } from "../../src/config.js";

const mockDecode = vi.mocked(decodePaymentSignatureHeader);
const mockConfig = config as Record<string, unknown>;

describe("createPaymentRequirements", () => {
  it("produces correct structure for Base network", () => {
    const result = createPaymentRequirements(10, "dep-123");

    expect(result).toEqual({
      scheme: "exact",
      network: "eip155:8453",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      amount: "10000000",
      payTo: "0xRecipient",
      maxTimeoutSeconds: 300,
      extra: {
        depositId: "dep-123",
        description: "Eloquent Poll deposit: $10.00",
      },
    });
  });

  it("converts $10 USD to 10000000 smallest units", () => {
    const result = createPaymentRequirements(10, "dep-1");
    expect(result.amount).toBe("10000000");
  });

  it("converts $0.50 USD to 500000 smallest units", () => {
    const result = createPaymentRequirements(0.5, "dep-2");
    expect(result.amount).toBe("500000");
  });

  it("sets scheme to 'exact'", () => {
    const result = createPaymentRequirements(1, "dep-3");
    expect(result.scheme).toBe("exact");
  });

  it("sets correct USDC address for Base", () => {
    const result = createPaymentRequirements(1, "dep-4");
    expect(result.asset).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
  });

  it("includes depositId and description in extra", () => {
    const result = createPaymentRequirements(25.99, "dep-abc");
    expect(result.extra).toEqual({
      depositId: "dep-abc",
      description: "Eloquent Poll deposit: $25.99",
    });
  });

  it("sets maxTimeoutSeconds to 300", () => {
    const result = createPaymentRequirements(1, "dep-5");
    expect(result.maxTimeoutSeconds).toBe(300);
  });

  it("sets payTo from config", () => {
    const result = createPaymentRequirements(1, "dep-6");
    expect(result.payTo).toBe("0xRecipient");
  });

  it("sets network to eip155:8453 for Base", () => {
    const result = createPaymentRequirements(1, "dep-7");
    expect(result.network).toBe("eip155:8453");
  });
});

describe("decodePaymentHeader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns decoded payload when valid", () => {
    const mockPayload = {
      x402Version: 1,
      scheme: "exact",
      network: "eip155:8453",
      payload: { signature: "0xabc", authorization: "test-auth" },
    };
    mockDecode.mockReturnValue(mockPayload as unknown as ReturnType<typeof decodePaymentSignatureHeader>);

    const result = decodePaymentHeader("valid-header");

    expect(mockDecode).toHaveBeenCalledWith("valid-header");
    expect(result).toEqual(mockPayload);
  });

  it("returns null when decode throws", () => {
    mockDecode.mockImplementation(() => {
      throw new Error("Invalid header");
    });

    const result = decodePaymentHeader("invalid-header");

    expect(result).toBeNull();
  });
});

describe("verifyPayment", () => {
  const mockPaymentPayload = {
    x402Version: 1,
    scheme: "exact",
    network: "eip155:8453",
    payload: { signature: "0xsig", authorization: "auth" },
  } as unknown as PaymentPayload;

  const mockRequirements: PaymentRequirements = {
    scheme: "exact",
    network: "eip155:8453",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    amount: "10000000",
    payTo: "0xRecipient",
    maxTimeoutSeconds: 300,
    extra: { depositId: "dep-1", description: "Eloquent Poll deposit: $10.00" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns { payer, txHash } on successful settle", async () => {
    mockSettle.mockResolvedValue({
      success: true,
      payer: "0xPayer",
      transaction: "0xTxHash",
      network: "eip155:8453",
    });

    const result = await verifyPayment(mockPaymentPayload, mockRequirements);

    expect(result).toEqual({ payer: "0xPayer", txHash: "0xTxHash" });
    expect(mockSettle).toHaveBeenCalledWith(mockPaymentPayload, mockRequirements);
  });

  it("returns null when settle throws (e.g. non-200)", async () => {
    mockSettle.mockRejectedValue(new Error("Facilitator settle failed (500)"));

    const result = await verifyPayment(mockPaymentPayload, mockRequirements);

    expect(result).toBeNull();
  });

  it("returns null when settle returns { success: false }", async () => {
    mockSettle.mockResolvedValue({ success: false });

    const result = await verifyPayment(mockPaymentPayload, mockRequirements);

    expect(result).toBeNull();
  });

  it("returns null when settle response is missing payer", async () => {
    mockSettle.mockResolvedValue({
      success: true,
      transaction: "0xTxHash",
      network: "eip155:8453",
    });

    const result = await verifyPayment(mockPaymentPayload, mockRequirements);

    expect(result).toBeNull();
  });

  it("returns null when settle response is missing transaction", async () => {
    mockSettle.mockResolvedValue({
      success: true,
      payer: "0xPayer",
      network: "eip155:8453",
    });

    const result = await verifyPayment(mockPaymentPayload, mockRequirements);

    expect(result).toBeNull();
  });
});
