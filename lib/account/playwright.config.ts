/**
 * Playwright config for the account service e2e suite.
 *
 * Boots the dev server with `E2E_TEST_MODE=true` so the `/dev-login` and
 * `/api/auth/test-login` routes are mounted (see src/routes/auth.ts), then
 * runs the specs under tests/e2e against `http://localhost:${PORT}` (default
 * 3300 — distinct from the polls dev port so both can run side-by-side).
 *
 * The webServer block reuses an already-running server if one is detected
 * on the target port (so a developer can `npm run dev` in another terminal
 * and just `npm run test:e2e` to iterate). In CI it always boots fresh.
 *
 * Modeled on lib/polls/playwright.config.ts. Differences:
 *   - polls runs against a staging URL by default; we boot a local server
 *     because the account service does not yet have a staging deployment.
 *   - polls relies on a hand-rolled session cookie; account uses iron-sealed
 *     cookies, so /dev-login goes through the production sealSession() path.
 */

import { defineConfig } from "@playwright/test";

const PORT = Number.parseInt(process.env.PORT ?? "3300", 10);
const BASE_URL = process.env.BASE_URL ?? `http://localhost:${PORT}`;
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://smsbot:smsbot@localhost:5432/dial";

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: BASE_URL,
    headless: true,
    // Some specs assert on raw 302 Location headers; that requires
    // disabling Playwright's automatic redirect following at the
    // request-fixture level on a per-call basis (see specs).
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
      timeout: 60_000,
    },
  ],
  webServer: {
    // `npm run dev` uses `tsx watch` which restarts on file writes. Playwright
    // writes test artifacts under lib/account/ during the run, which triggers
    // restarts mid-suite — and a restart between dev-login and the next page
    // navigation invalidates the in-flight session cookie's encryption nonce.
    // For e2e we want a non-watch boot, so call tsx directly.
    command: "npx tsx src/index.ts",
    url: `${BASE_URL}/health`,
    timeout: 60_000,
    reuseExistingServer: !process.env.CI,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      // Mirror the env the task spec uses on the command line. Anything the
      // shell already set wins (so DATABASE_URL=... npm run test:e2e is
      // honoured), and we fall back to local-dev defaults.
      DATABASE_URL,
      E2E_TEST_MODE: "true",
      PORT: String(PORT),
      STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY ?? "sk_test_x",
      STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET ?? "whsec_x",
      AUTH0_DOMAIN: process.env.AUTH0_DOMAIN ?? "auth.eloquentanalytics.com",
      AUTH0_CLIENT_ID: process.env.AUTH0_CLIENT_ID ?? "test",
      AUTH0_CLIENT_SECRET: process.env.AUTH0_CLIENT_SECRET ?? "test",
      AUTH0_SECRET:
        process.env.AUTH0_SECRET ?? "test-32-bytes-padding-padding-padding-pad",
      APP_BASE_URL: process.env.APP_BASE_URL ?? BASE_URL,
    },
  },
});
