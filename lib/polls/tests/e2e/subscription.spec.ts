import { test, expect } from "@playwright/test";

test.describe("Poll subscription — subscribe / unsubscribe via UI", () => {
  test("subscribe and unsubscribe toggle on result page", async ({ page }) => {
    // Login via dev-login (requires E2E_TEST_MODE)
    const loginRes = await page.goto("/dev-login", { timeout: 15_000 });
    if (loginRes?.status() === 403) {
      test.skip(true, "E2E_TEST_MODE not enabled — skipping");
    }

    // Find a public result to test against
    const recentRes = await page.request.get("/api/results/recent");
    expect(recentRes.ok()).toBe(true);
    const recent = await recentRes.json();
    if (!Array.isArray(recent) || recent.length === 0) {
      test.skip(true, "No public results available for subscription test");
    }

    const resultId = recent[0].resultId;

    // Navigate to the result page
    await page.goto(`/result/${resultId}`, { waitUntil: "domcontentloaded" });

    // Wait for the header to render (subscribe button appears after loadResult + checkAuth)
    const subscribeBtn = page.locator("#btn-subscribe");
    await expect(subscribeBtn).toBeVisible({ timeout: 15_000 });

    // Ensure we start in unsubscribed state by cleaning up any prior subscription
    const statusRes = await page.request.get(`/api/subscriptions/${resultId}`);
    if (statusRes.ok()) {
      const status = await statusRes.json();
      if (status.subscribed) {
        await page.request.delete(`/api/subscriptions/${resultId}`);
        // Reload to reset button state
        await page.goto(`/result/${resultId}`, { waitUntil: "domcontentloaded" });
        await expect(subscribeBtn).toBeVisible({ timeout: 15_000 });
      }
    }

    // Button should show "Subscribe" (unsubscribed state)
    await expect(subscribeBtn).toContainText("Subscribe");
    await expect(subscribeBtn).not.toContainText("Subscribed");

    // Click to subscribe
    await subscribeBtn.click();

    // Button should flip to "Subscribed"
    await expect(subscribeBtn).toContainText("Subscribed", { timeout: 5_000 });

    // Verify via API that subscription persisted
    const afterSubRes = await page.request.get(`/api/subscriptions/${resultId}`);
    expect(afterSubRes.ok()).toBe(true);
    const afterSub = await afterSubRes.json();
    expect(afterSub.subscribed).toBe(true);

    // Click again to unsubscribe
    await subscribeBtn.click();

    // Button should flip back to "Subscribe"
    await expect(subscribeBtn).toHaveText(/^(?!.*Subscribed).*Subscribe/);
    await expect(subscribeBtn).not.toContainText("Subscribed");

    // Verify via API that unsubscription persisted
    const afterUnsubRes = await page.request.get(`/api/subscriptions/${resultId}`);
    expect(afterUnsubRes.ok()).toBe(true);
    const afterUnsub = await afterUnsubRes.json();
    expect(afterUnsub.subscribed).toBe(false);
  });

  test("subscribe button redirects to login when unauthenticated", async ({
    page,
  }) => {
    // Find a public result without logging in
    const recentRes = await page.request.get("/api/results/recent");
    expect(recentRes.ok()).toBe(true);
    const recent = await recentRes.json();
    if (!Array.isArray(recent) || recent.length === 0) {
      test.skip(true, "No public results available for subscription test");
    }

    const resultId = recent[0].resultId;

    // Navigate to the result page (unauthenticated)
    await page.goto(`/result/${resultId}`, { waitUntil: "domcontentloaded" });

    // Wait for subscribe button
    const subscribeBtn = page.locator("#btn-subscribe");
    await expect(subscribeBtn).toBeVisible({ timeout: 15_000 });

    // Click subscribe — should navigate to login with returnTo
    await subscribeBtn.click();

    // Should redirect toward login URL containing returnTo
    await page.waitForURL(/\/api\/auth\/login|authorize|\/u\/login/, { timeout: 15_000 });
    const url = page.url();
    // Either we land on the login redirect, Auth0's authorize endpoint, or Auth0's Universal Login page
    expect(
      url.includes("/api/auth/login") || url.includes("authorize") || url.includes("/u/login")
    ).toBe(true);
  });

  test("subscription API returns 401 without auth", async ({ request }) => {
    const res = await request.get("/api/subscriptions/test-no-auth");
    expect(res.status()).toBe(401);
  });
});
