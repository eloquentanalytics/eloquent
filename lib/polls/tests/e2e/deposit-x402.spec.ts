import { test, expect } from "@playwright/test";

test.describe("x402 USDC deposit surface", () => {
  test("returns 402 with payment requirements when no X-Payment header", async ({
    request,
  }) => {
    const res = await request.post("/api/deposit", {
      data: { amount_usd: 5 },
      headers: { "Content-Type": "application/json" },
    });

    expect(res.status()).toBe(402);

    const body = await res.json();

    // Must have error message and payment requirements
    expect(body.error).toBe("Payment required");
    expect(body).toHaveProperty("deposit_id");
    expect(body.deposit_id).toMatch(/^dep_/);
    expect(body).toHaveProperty("payment_requirements");

    const req = body.payment_requirements;

    // Verify payment requirements shape
    expect(req.scheme).toBe("exact");
    expect(req).toHaveProperty("network");
    expect(req.network).toMatch(/^eip155:/); // EVM chain ID format
    expect(req).toHaveProperty("asset"); // USDC contract address
    expect(req.asset).toMatch(/^0x[a-fA-F0-9]{40}$/);
    expect(req).toHaveProperty("amount");
    expect(req).toHaveProperty("payTo");
    expect(typeof req.payTo).toBe("string"); // may be empty if env var not set
    expect(req.maxTimeoutSeconds).toBe(300);

    // Verify extra metadata
    expect(req.extra).toHaveProperty("depositId");
    expect(req.extra.depositId).toBe(body.deposit_id);
    expect(req.extra).toHaveProperty("description");
    expect(req.extra.description).toContain("$5.00");
  });

  test("rejects invalid amount", async ({ request }) => {
    const res = await request.post("/api/deposit", {
      data: { amount_usd: 0 },
      headers: { "Content-Type": "application/json" },
    });

    expect(res.status()).toBe(400);
  });
});
