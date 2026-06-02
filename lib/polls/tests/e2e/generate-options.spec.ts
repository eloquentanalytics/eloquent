import { test, expect } from "@playwright/test";

test.describe("Generate with AI — option generation", () => {
  test("button populates options from AI", async ({ page }) => {
    // Login via dev-login (E2E_TEST_MODE)
    const loginRes = await page.goto("/dev-login", { timeout: 15_000 });
    if (loginRes?.status() === 403) {
      test.skip(true, "E2E_TEST_MODE not enabled — skipping");
    }

    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });

    // Wait for dashboard JS to finish initializing
    // Balance loads, then history loads, then event listeners are attached
    await expect(page.locator("#balance")).not.toHaveText("--", { timeout: 10_000 });
    // Wait for history to finish (spinner replaced with content)
    await page.waitForFunction(
      () => !document.querySelector("#history-list .animate-spin"),
      { timeout: 10_000 },
    );

    // Generate button should be disabled initially
    const generateBtn = page.locator("#generate-options-btn");
    await expect(generateBtn).toBeDisabled();

    // Type a question (>= 10 chars)
    await page.fill("#prompt", "What is the best programming language for web development?");

    // Generate button should now be enabled
    await expect(generateBtn).toBeEnabled();

    // Click generate
    await generateBtn.click();

    // Wait for options to appear (E2E fallback returns 4 options with "(generated)" text)
    await expect(page.locator(".option-input").first()).toHaveValue(/generated/);

    // Verify 4 option inputs exist
    const optionInputs = page.locator(".option-input");
    await expect(optionInputs).toHaveCount(4);

    // Verify all have values
    for (let i = 0; i < 4; i++) {
      await expect(optionInputs.nth(i)).not.toHaveValue("");
    }

    // Submit button should be enabled (question >= 10 chars + 4 non-empty options)
    await expect(page.locator("#submit-btn")).toBeEnabled();

    // Button text should be restored
    await expect(page.locator("#generate-options-text")).toHaveText("Generate with AI");
  });

  test("API requires authentication", async ({ request }) => {
    const res = await request.post("/api/generate-options", {
      data: { question: "What is the best programming language?" },
      headers: { "Content-Type": "application/json" },
    });

    expect(res.status()).toBe(401);
    const body = await res.json();
    expect(body.error).toContain("Authentication required");
  });

  test("API validates question length", async ({ page, request }) => {
    // Login first to get session
    const loginRes = await page.goto("/dev-login", { timeout: 15_000 });
    if (loginRes?.status() === 403) {
      test.skip(true, "E2E_TEST_MODE not enabled — skipping");
    }

    // Use page.request (which carries cookies) to send authenticated request
    const res = await page.request.post("/api/generate-options", {
      data: { question: "short" },
      headers: { "Content-Type": "application/json" },
    });

    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("at least 10 characters");
  });
});
