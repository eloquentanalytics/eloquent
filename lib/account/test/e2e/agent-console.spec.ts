/**
 * agent-console.spec.ts — pre-login via /dev-login, then verify the agent
 * console at `/` renders for an authenticated session.
 *
 * The console is gated by the same web-gate middleware as /app/ (SPEC §13.5).
 * Without a session cookie the gate 302s to /api/auth/login; with one, the
 * surfaces mount serves the agent dist (lib/account/web/agent/index.html).
 */

import { test, expect } from "@playwright/test";

test.describe("agent console (/)", () => {
  test.beforeEach(async ({ page }) => {
    const res = await page.goto(
      "/dev-login?email=a%40e.co&auth0_user_id=auth0%7Ctest-a",
    );
    expect(res?.status()).toBe(200);
  });

  test("renders the agent console with the API-key disclosure", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator("h1")).toHaveText("Eloquent Account — Agent Console");
    // The API-key disclosure is the canonical entry-point for automation
    // clients; if it disappears, agent integrators silently lose a docs path.
    const apiKeyDetails = page.locator("details", {
      hasText: "Use an API key (programmatic / automation)",
    });
    await expect(apiKeyDetails).toBeVisible();
    // Capabilities table must list at least the read endpoints — sanity
    // check that we got the agent shell and not /app/'s.
    await expect(page.locator("#capabilities")).toBeVisible();
  });
});
