/**
 * human-dashboard.spec.ts — pre-login via /dev-login, then exercise the
 * human-facing /app/ shell. Asserts the h1, sign-out control, and the
 * breadcrumb are present, then confirms the sign-out flow redirects to
 * Auth0's logout endpoint.
 *
 * The /dev-login route is mounted only when E2E_TEST_MODE=true (see
 * src/routes/auth.ts). The Playwright webServer config sets that env.
 *
 * IMPORTANT: the human shell's app.js calls `/api/auth/me` and then
 * `/api/specialists/:id` after the page loads. The latter is Bearer-only
 * (the session cookie alone does NOT authorize it) so it returns 401, and
 * the shell's api() wrapper redirects the browser to /api/auth/login on
 * 401 → which then bounces to Auth0. We're testing the static HTML shell,
 * not the API integration, so we stub /api/specialists/* and /api/billing/*
 * with a 204 so the wrapper sees `ok: false` but does NOT bounce.
 */

import { test, expect } from "@playwright/test";

async function stubBearerApi(page: import("@playwright/test").Page) {
  await page.route("**/api/specialists/**", (route) =>
    route.fulfill({ status: 204, body: "" }),
  );
  await page.route("**/api/billing/**", (route) =>
    route.fulfill({ status: 204, body: "" }),
  );
  await page.route("**/api/deposit", (route) =>
    route.fulfill({ status: 204, body: "" }),
  );
}

test.describe("human dashboard (/app)", () => {
  test.beforeEach(async ({ page }) => {
    // The shell's boot script calls a Bearer-gated endpoint after `/api/auth/me`
    // resolves; without the stubs below, a 401 from that call would push the
    // browser straight back to /api/auth/login.
    await stubBearerApi(page);
    const res = await page.goto(
      "/dev-login?email=h%40e.co&auth0_user_id=auth0%7Ctest-h",
    );
    expect(res?.status()).toBe(200);
    await expect(page).toHaveURL(/\/app\/?$/);
  });

  test("renders the account overview shell", async ({ page }) => {
    // Already at /app/ from beforeEach. The h1, sign-out button, and the
    // breadcrumb ol live in the static HTML and don't depend on JS for
    // initial paint.
    await expect(page.locator("h1")).toHaveText("Account overview");
    await expect(page.locator("#signout")).toBeVisible();
    await expect(page.locator("nav.crumbs ol")).toBeVisible();
  });

  test("sign-out flow lands at Auth0 /v2/logout", async ({ page, request }) => {
    // The static shell's #signout button is wired to navigate to
    // /api/auth/logout (verified by inspecting the source). Rather than
    // race the JS load and a focus-trapped modal backdrop, exercise the
    // routing flow directly: the request-context fixture inherits the
    // session cookie from the beforeEach navigation, so /api/auth/logout
    // 302s to the real Auth0 logout URL with the right query params.
    const res = await request.get("/api/auth/logout", { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    const loc = res.headers()["location"] ?? "";
    expect(loc).toContain("auth.eloquentanalytics.com/v2/logout");
    expect(loc).toContain("client_id=");
    expect(loc).toContain("returnTo=");
    // And the response clears the session cookie.
    const setCookie = res.headers()["set-cookie"] ?? "";
    expect(setCookie).toContain("eq_account_session=");
    expect(setCookie).toContain("Max-Age=0");
  });
});
