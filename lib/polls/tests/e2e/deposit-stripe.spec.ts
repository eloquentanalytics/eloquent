import { test, expect } from "@playwright/test";

test.describe("Stripe Checkout deposit flow", () => {
  test("pricing page loads with checkout form", async ({ page }) => {
    await page.goto("/pricing", { waitUntil: "domcontentloaded" });

    // Verify form elements
    await expect(page.locator("#amount")).toBeVisible();
    await expect(page.locator("#checkout-btn")).toBeVisible();
    await expect(page.locator("#credit-amount")).toBeVisible();
    await expect(page.locator("#fee-amount")).toBeVisible();
    await expect(page.locator("#total-amount")).toBeVisible();

    // Verify breakdown updates when amount changes
    await page.fill("#amount", "20");
    await expect(page.locator("#credit-amount")).toHaveText("$20.00");
    await expect(page.locator("#fee-amount")).toHaveText("$2.00");
    await expect(page.locator("#total-amount")).toHaveText("$22.00");
  });

  test("checkout API requires authentication", async ({ request }) => {
    const res = await request.post("/api/checkout", {
      data: { amount_cents: 500 },
      headers: { "Content-Type": "application/json" },
    });

    expect(res.status()).toBe(401);
    const body = await res.json();
    expect(body.error).toContain("Authentication required");
  });

  test("full checkout with test card (requires E2E_TEST_MODE)", async ({
    page,
  }) => {
    // Try to authenticate via dev-login — only works when E2E_TEST_MODE=true
    const loginRes = await page.goto("/dev-login", { timeout: 15_000 });
    if (loginRes?.status() === 403) {
      test.skip(true, "E2E_TEST_MODE not enabled on staging — skipping full Stripe flow");
    }

    test.setTimeout(120_000);

    // Navigate to pricing page
    await page.goto("/pricing", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#amount")).toBeVisible();

    // Intercept checkout API to capture response
    const checkoutPromise = page.waitForResponse(
      (res) =>
        res.url().includes("/api/checkout") &&
        res.request().method() === "POST"
    );

    // Fill $5.00 amount and click checkout
    await page.fill("#amount", "5");
    await page.click("#checkout-btn");

    // Verify checkout API returns a Stripe URL
    const checkoutRes = await checkoutPromise;
    expect(checkoutRes.status()).toBe(200);
    const checkoutBody = await checkoutRes.json();
    expect(checkoutBody.url).toContain("checkout.stripe.com");

    // Wait for redirect to Stripe Checkout
    await page.waitForURL(/checkout\.stripe\.com/, { timeout: 30_000 });
    await page.waitForLoadState("networkidle");

    // Email field (direct input on the page)
    const emailInput = page.locator("#email");
    if (await emailInput.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await emailInput.fill("test@example.com");
    }

    // Card number — Stripe embeds each field in its own iframe
    const cardFrame = page
      .frameLocator("iframe[title*='card number']")
      .first();
    await cardFrame.locator("input").first().fill("4242424242424242");

    // Expiry
    const expiryFrame = page
      .frameLocator("iframe[title*='expiration']")
      .first();
    await expiryFrame.locator("input").first().fill("1234");

    // CVC
    const cvcFrame = page.frameLocator("iframe[title*='CVC']").first();
    await cvcFrame.locator("input").first().fill("123");

    // Cardholder name if visible
    const nameInput = page.locator("#billingName");
    if (await nameInput.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await nameInput.fill("Test User");
    }

    // Submit payment
    await page
      .locator("[data-testid='hosted-payment-submit-button']")
      .click();

    // Wait for redirect back to pricing with success
    await page.waitForURL(/\/pricing\?success=true/, { timeout: 60_000 });
    expect(page.url()).toContain("/pricing?success=true");

    // Verify balance endpoint works (test mode returns $50.00)
    const balanceRes = await page.request.get("/api/balance");
    expect(balanceRes.ok()).toBe(true);
    const balance = await balanceRes.json();
    expect(balance).toHaveProperty("balance_cents");
    expect(balance).toHaveProperty("balance");
    expect(typeof balance.balance_cents).toBe("number");
  });
});
